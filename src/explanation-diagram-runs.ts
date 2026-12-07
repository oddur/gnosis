import { drawDiagrams, type DiagramOutcome, type DiagramPipelineDeps, type DiagramPlace } from '../lib/diagram-pipeline';
import type { DiagramIntent, ExplanationDiagram } from '../lib/explanation-diagrams';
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
  const finish = (placeId: string, intent: DiagramIntent, outcome: Pick<DiagramOutcome, 'status' | 'diagram' | 'reason'>) => {
    if (outcome.status === 'ready' && outcome.diagram) {
      push(result.ready, placeId, outcome.diagram);
      builds.diagramFinished(reviewId, placeId, intent.id, outcome.diagram);
      builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'done' });
      return;
    }
    builds.diagramFinished(reviewId, placeId, intent.id);
    if (outcome.status === 'skipped') {
      push(result.skipped, placeId, intent);
      builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'skipped', note: 'not drawn' });
      return;
    }
    push(result.dropped, placeId, intent.id);
    const reason = outcome.reason ?? 'It did not pass its checks.';
    result.notes.push(`Diagram “${intent.title}” was dropped: ${reason}`);
    console.log(`[diagrams] ${reviewId}: dropped ${intent.id}: ${reason}`);
    builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'dropped', note: 'dropped' });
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
    onStart: (placeId, intent) => builds.event(reviewId, { type: 'diagram', id: intent.id, title: intent.title, status: 'drawing' }),
    onResult: (outcome) => {
      finish(outcome.placeId, outcome.intent, outcome);
      const key = keys.get(`${outcome.placeId}\u0000${outcome.intent.id}`);
      if (key && outcome.status !== 'skipped')
        void options.checkpoint
          ?.setDiagram(key, { status: outcome.status, ...(outcome.diagram ? { diagram: outcome.diagram } : {}), ...(outcome.reason ? { reason: outcome.reason } : {}) })
          .catch((error: unknown) => console.warn('[diagrams] Could not save a diagram to the checkpoint:', error));
    },
  }).then(() => result);
}
