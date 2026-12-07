import type { ActivityService } from './activity-service';
import type { DiagramPlan, ReviewGuide, Slide } from '../lib/types';
import type { DiagramIntent, ExplanationDiagram } from '../lib/explanation-diagrams';
import {
  explanationSteps,
  initialExplanationProgress,
  reduceExplanationProgress,
  type ExplanationEvent,
  type ExplanationProgress,
} from '../lib/explanation-progress';

type DraftBase = Omit<ReviewGuide, 'slides' | 'draft'>;
interface Build {
  progress: ExplanationProgress;
  base?: DraftBase;
  topics: { id: string; title: string }[];
  slides: Map<string, Slide>;
  /** Diagrams by place ("overview" or a slide id): the planned intents, and the ones drawn or dropped so far. */
  diagrams: Map<string, { intents: DiagramIntent[]; ready: ExplanationDiagram[]; finished: Set<string> }>;
}

/**
 * Tracks each running explanation: its structured progress, mirrored into the activity task as
 * steps, and the topics finished so far, so they can be read before the rest are written.
 * Everything lives in the main process for the life of the generation, so a reopened tab or
 * window reads the same rows. Generations do not survive a restart, so neither does this.
 */
export function createExplanationBuilds(activities: Pick<ActivityService, 'steps'>) {
  const builds = new Map<string, Build>();
  const build = (reviewId: string) => {
    let entry = builds.get(reviewId);
    if (!entry)
      builds.set(reviewId, (entry = { progress: initialExplanationProgress(), topics: [], slides: new Map(), diagrams: new Map() }));
    return entry;
  };
  return {
    event(reviewId: string, event: ExplanationEvent) {
      const entry = build(reviewId);
      const next = reduceExplanationProgress(entry.progress, event);
      if (next === entry.progress) return;
      entry.progress = next;
      if (event.type === 'plan') entry.topics = event.topics;
      activities.steps(`review:${reviewId}`, explanationSteps(next));
    },
    /** Saved once the plan exists; the overview text is the planner's draft until the end. */
    draftBase(reviewId: string, base: DraftBase) {
      build(reviewId).base = base;
    },
    /** A finished topic, copied so later pipeline stages cannot change what a reader sees. */
    topicWritten(reviewId: string, slide: Slide) {
      build(reviewId).slides.set(slide.id, structuredClone(slide));
    },
    /** The diagrams a place will draw: the reader holds a placeholder for each until it is drawn or dropped. */
    diagramsPlanned(reviewId: string, placeId: string, intents: DiagramIntent[]) {
      if (intents.length) build(reviewId).diagrams.set(placeId, { intents, ready: [], finished: new Set() });
    },
    /** A diagram finished: shown when drawn, its slot removed when dropped or skipped. */
    diagramFinished(reviewId: string, placeId: string, intentId: string, diagram?: ExplanationDiagram) {
      const place = build(reviewId).diagrams.get(placeId);
      if (!place) return;
      place.finished.add(intentId);
      if (diagram) place.ready.push(structuredClone(diagram));
    },
    /** Finished topics in plan order, with placeholders for the rest. */
    draft(reviewId: string): ReviewGuide | undefined {
      const entry = builds.get(reviewId);
      if (!entry?.base || !entry.topics.length || entry.progress.finished) return undefined;
      const status = new Map(entry.progress.topics.map((topic) => [topic.id, topic]));
      // A place's drawn diagrams, and a placeholder for each still drawing.
      const diagrams = (placeId: string): { diagrams?: ExplanationDiagram[]; plan?: DiagramPlan } => {
        const place = entry.diagrams.get(placeId);
        if (!place) return {};
        const drawing = place.intents.filter((intent) => !place.finished.has(intent.id));
        return {
          diagrams: structuredClone(place.ready),
          ...(drawing.length ? { plan: { intents: structuredClone(drawing), drawing: drawing.map((intent) => intent.id) } } : {}),
        };
      };
      const slides = entry.topics.map((topic, index): Slide => {
        const written = entry.slides.get(topic.id);
        if (written) {
          const place = diagrams(topic.id);
          return {
            ...structuredClone(written),
            ...(place.diagrams ? { diagrams: place.diagrams } : {}),
            ...(place.plan ? { diagramPlan: place.plan } : {}),
          };
        }
        const progress = status.get(topic.id);
        return {
          id: topic.id,
          slideNumber: index + 1,
          title: topic.title,
          slideType: 'feature',
          narrative: '',
          reviewFocus: null,
          diffHunks: [],
          contextSnippets: [],
          affectedFiles: [],
          dependsOn: [],
          draftStatus: progress?.status === 'failed' ? 'failed' : progress?.status === 'running' ? 'writing' : 'queued',
          ...(progress?.error ? { draftError: progress.error } : {}),
        };
      });
      const overview = diagrams('overview');
      return {
        ...structuredClone(entry.base),
        ...(overview.diagrams ? { overviewDiagrams: overview.diagrams } : {}),
        ...(overview.plan ? { overviewDiagramPlan: overview.plan } : {}),
        reviewId,
        slides,
        draft: { completed: entry.slides.size, total: entry.topics.length },
      };
    },
    clear(reviewId: string) {
      builds.delete(reviewId);
    },
  };
}
export type ExplanationBuilds = ReturnType<typeof createExplanationBuilds>;
