import {
  capDiagramContext,
  DIAGRAM_GRACE_MS,
  DRAW_CONTEXT_BUDGET,
  drawDiagrams,
  type DiagramOutcome,
  type DiagramPipelineDeps,
  type DiagramPlace,
} from '../lib/diagram-pipeline';
import { orderDiagrams, type DiagramIntent, type DiagramsMode, type ExplanationDiagram } from '../lib/explanation-diagrams';
import { explainerIdeaBeside } from '../lib/explainer';
import type { DiagramPlan, Slide } from '../lib/types';
import type { ExplanationBuilds } from './explanation-builds';
import type { SavedDiagram } from './review-checkpoint';

export interface DiagramRunResult {
  /** Drawn diagrams by place ("overview" or a slide id). */
  ready: Map<string, ExplanationDiagram[]>;
  /** Intents drawn and dropped, by place. */
  dropped: Map<string, string[]>;
  /** Intents not drawn (a usage pause), by place: they keep a Draw button. */
  skipped: Map<string, DiagramIntent[]>;
  /** One line per dropped diagram, for Activity. */
  notes: string[];
}

const push = <T>(map: Map<string, T[]>, key: string, value: T) => map.set(key, [...(map.get(key) ?? []), value]);

/**
 * The diagrams of one explanation build (docs/diagrams.md), started as soon as the plan exists and run beside the
 * section writers. Finished diagrams are kept in the checkpoint, so a retry does not draw them again, and stream into
 * the build's draft, so the reader swaps each placeholder for its diagram. Cancellation rejects; nothing else does.
 */
export function startExplanationDiagrams(options: {
  reviewId: string;
  places: (DiagramPlace & { title: string })[];
  deps: Omit<DiagramPipelineDeps, 'onStart' | 'onResult'>;
  builds: Pick<ExplanationBuilds, 'event' | 'diagramsPlanned' | 'diagramFinished'>;
  checkpoint?: { diagram(key: string): SavedDiagram | undefined; setDiagram(key: string, value: SavedDiagram): Promise<void> };
  /** The checkpoint key of one diagram: its intent, its context and the model. */
  keyFor: (place: DiagramPlace, intent: DiagramIntent) => string;
}): Promise<DiagramRunResult> {
  const { reviewId, builds } = options;
  const result: DiagramRunResult = { ready: new Map(), dropped: new Map(), skipped: new Map(), notes: [] };
  const noted = new Map<string, string>();
  /** A later result for the same diagram (the overview's high-level rescue) replaces its reported drop. */
  const forget = (placeId: string, intent: DiagramIntent) => {
    const key = `${placeId}\u0000${intent.id}`;
    const note = noted.get(key);
    if (note === undefined) return;
    noted.delete(key);
    // Only this diagram's line: another diagram may have the same title and reason.
    const at = note ? result.notes.indexOf(note) : -1;
    if (at >= 0) result.notes.splice(at, 1);
    const dropped = result.dropped.get(placeId)?.filter((id) => id !== intent.id) ?? [];
    if (dropped.length) result.dropped.set(placeId, dropped);
    else result.dropped.delete(placeId);
    const skipped = result.skipped.get(placeId)?.filter((i) => i.id !== intent.id) ?? [];
    if (skipped.length) result.skipped.set(placeId, skipped);
    else result.skipped.delete(placeId);
  };
  const note = (placeId: string, intent: DiagramIntent, line: string) => {
    noted.set(`${placeId}\u0000${intent.id}`, line);
    if (line) result.notes.push(line);
  };
  const finish = (placeId: string, intent: DiagramIntent, outcome: Pick<DiagramOutcome, 'status' | 'diagram' | 'reason'>) => {
    forget(placeId, intent);
    if (outcome.status === 'ready' && outcome.diagram) {
      push(result.ready, placeId, outcome.diagram);
      builds.diagramFinished(reviewId, placeId, intent.id, outcome.diagram);
      builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'done' });
      return;
    }
    builds.diagramFinished(reviewId, placeId, intent.id);
    if (outcome.status === 'skipped') {
      push(result.skipped, placeId, intent);
      // Not drawn (a usage pause, the grace, an unavailable review): it keeps a Draw button, and Activity says why.
      note(placeId, intent, outcome.reason ? `Diagram “${intent.title}” was not drawn: ${outcome.reason}` : '');
      builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'skipped', note: outcome.reason ?? 'Not drawn.' });
      return;
    }
    push(result.dropped, placeId, intent.id);
    const reason = outcome.reason ?? 'It did not pass its checks.';
    note(placeId, intent, `Diagram “${intent.title}” was dropped: ${reason}`);
    console.log(`[diagrams] ${reviewId}: dropped ${intent.id}: ${reason}`);
    builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'dropped', note: reason });
  };
  // Saved outcomes from an earlier attempt are applied as they are; the rest are drawn.
  const places: DiagramPlace[] = [];
  const keys = new Map<string, string>();
  for (const place of options.places) {
    if (!place.intents.length) continue;
    builds.diagramsPlanned(reviewId, place.placeId, place.intents);
    for (const intent of place.intents) builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'queued' });
    const pending: DiagramIntent[] = [];
    for (const intent of place.intents) {
      const key = options.keyFor(place, intent);
      keys.set(`${place.placeId}\u0000${intent.id}`, key);
      const saved = options.checkpoint?.diagram(key);
      if (saved) finish(place.placeId, intent, saved);
      else pending.push(intent);
    }
    if (pending.length) places.push({ ...place, intents: pending });
  }
  if (!places.length) return Promise.resolve(result);
  return drawDiagrams(places, {
    ...options.deps,
    // A diagram kept from an earlier attempt is shown, so the overview needs no high-level rescue.
    ...(result.ready.size ? { shownBefore: true } : {}),
    onStart: (placeId, intent) => builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'drawing' }),
    onResult: (outcome) => {
      finish(outcome.placeId, outcome.intent, outcome);
      const key = keys.get(`${outcome.placeId}\u0000${outcome.intent.id}`);
      // A held drop (the overview map, before its rescue) is saved only once it settles, so a retry can still rescue it.
      if (key && outcome.status !== 'skipped' && !outcome.held)
        void options.checkpoint
          ?.setDiagram(key, { status: outcome.status, ...(outcome.diagram ? { diagram: outcome.diagram } : {}), ...(outcome.reason ? { reason: outcome.reason } : {}) })
          .catch((error: unknown) => console.warn('[diagrams] Could not save a diagram to the checkpoint:', error));
    },
  }).then(() => result);
}

/**
 * The grace after the section writers: once it runs out, `stop` aborts and the diagrams still drawing resolve as not
 * drawn. Returns the function that clears the timer. The timer functions are injectable for tests.
 */
export function startDiagramGrace(
  stop: AbortController,
  ms = DIAGRAM_GRACE_MS,
  timers: { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (id: unknown) => void } = {
    setTimeout: (fn, delay) => setTimeout(fn, delay),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  }
): () => void {
  const timer = timers.setTimeout(() => stop.abort(), ms);
  return () => timers.clearTimeout(timer);
}

/**
 * A run's outcomes on the explanation: each section keeps its drawn diagrams, and a plan with the code for what can
 * still be drawn (On request; or not drawn at a usage pause or the grace). Every written section saves a list, even
 * an empty one, so it never falls back to an older field; sections not in `written` (single-shot ones) keep theirs.
 */
export function placeDiagramResults(options: {
  slides: Slide[];
  places: readonly (DiagramPlace & { title?: string })[];
  run?: DiagramRunResult;
  mode: DiagramsMode;
  written: readonly Slide[];
  /** A place's section id when the sections were numbered again after their diagrams were planned (an update). */
  placeIds?: ReadonlyMap<string, string>;
}): { overviewDiagrams?: ExplanationDiagram[]; overviewDiagramPlan?: DiagramPlan } {
  const result: { overviewDiagrams?: ExplanationDiagram[]; overviewDiagramPlan?: DiagramPlan } = {};
  for (const place of options.places) {
    const ready = options.run?.ready.get(place.placeId) ?? [];
    const drawable = options.mode === 'on-request' ? place.intents : (options.run?.skipped.get(place.placeId) ?? []);
    const dropped = options.run?.dropped.get(place.placeId) ?? [];
    const planned: DiagramPlan | undefined = drawable.length
      ? { intents: place.intents, context: capDiagramContext(place.context, DRAW_CONTEXT_BUDGET), ...(dropped.length ? { dropped } : {}) }
      : undefined;
    if (place.placeId === 'overview') {
      if (ready.length) result.overviewDiagrams = orderDiagrams(ready);
      if (planned) result.overviewDiagramPlan = planned;
      continue;
    }
    const slideId = options.placeIds?.get(place.placeId) ?? place.placeId;
    const slide = options.slides.find((s) => s.id === slideId);
    if (!slide) continue;
    if (ready.length) slide.diagrams = orderDiagrams(ready);
    // A shown decision diagram replaces the section's Explore simulation (lib/explainer.ts).
    if (ready.length) slide.explainerIdea = explainerIdeaBeside(slide.explainerIdea, ready.map((diagram) => diagram.kind));
    if (planned) slide.diagramPlan = planned;
  }
  for (const slide of options.written) slide.diagrams ??= [];
  return result;
}
