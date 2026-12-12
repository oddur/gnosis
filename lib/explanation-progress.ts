import type { ActivityStep, ActivityStepStatus } from './activity';

/**
 * Explanation generation reports phases as text (`reportReviewPhase`) plus a few structured
 * events: the plan's topic list, each topic's status, the context size, and the outcome. This
 * reduces them into the stages a person sees as Task Rows. It is pure, so the main process,
 * the renderer fallback and the tests share it.
 */
/** `brief` is not in the step orders: its row comes from the `brief` event, and it runs between overview and render. */
export type ExplanationStage = 'context' | 'plan' | 'topics' | 'generate' | 'check' | 'overview' | 'brief' | 'render';
export type TopicStatus = 'queued' | 'writing' | 'done' | 'failed';
export type ExplanationEvent =
  | { type: 'phase'; phase: string; completed?: number; total?: number }
  | { type: 'context'; files: number; imports: number }
  | { type: 'plan'; topics: { id: string; title: string }[] }
  | { type: 'topic'; id: string; status: TopicStatus; title?: string; error?: string }
  /** A diagram (lib/diagram-pipeline.ts): queued when planned, then drawing, done, or dropped with its reason. */
  | { type: 'diagram'; id: string; title: string; status: 'queued' | 'drawing' | 'done' | 'dropped' | 'skipped'; note?: string }
  | { type: 'finish'; status: 'completed' | 'failed' | 'cancelled'; error?: string }
  /** The grounding check's note for the check step (lib/explanation-grounding-pass.ts `groundingActivityNote`). */
  | { type: 'grounding'; note: string }
  /** The research step (lib/research-pipeline.ts): running, done, or skipped, with its note. */
  | { type: 'research'; status: 'running' | 'done' | 'skipped'; note: string }
  /** The Brief (lib/explanation-brief-pass.ts): writing, written, or unavailable with its reason. */
  | { type: 'brief'; status: 'running' | 'done' | 'unavailable'; note?: string }
  /** An update after a push (lib/explanation-reuse.ts): "Kept 5 of 8 sections · rewrote 3", or why it wrote all. */
  | { type: 'reuse'; note: string };

export interface TopicProgress {
  id: string;
  title: string;
  status: ActivityStepStatus;
  error?: string;
}
export interface ExplanationProgress {
  mode?: 'planned' | 'single';
  stage?: ExplanationStage;
  done: ExplanationStage[];
  failed?: { stage: ExplanationStage; error: string };
  cancelled?: boolean;
  finished?: boolean;
  files?: number;
  imports?: number;
  /** Live detail for the running context stage, such as file loading or a rate-limit wait. */
  note?: string;
  topics: TopicProgress[];
  /**
   * Diagrams being drawn beside the topics. A dropped one is a warning and a not drawn one is cancelled, each with its
   * reason as a note; a drawn one is done.
   */
  diagrams?: (TopicProgress & { note?: string })[];
  /** The grounding check's note, shown on the check step. */
  grounding?: string;
  /** The research row, when research ran or was skipped: "Research · N topics · M lookups". */
  research?: { status: 'running' | 'done' | 'skipped'; note: string };
  /** The Brief row, when one was wanted: "Write Brief", after the overview. Unavailable is a warning with its reason. */
  brief?: { status: 'running' | 'done' | 'unavailable'; note?: string };
  /** An update's one line: what it kept and rewrote, or why it wrote every section. */
  reuse?: string;
  /** Topic counts reported without a plan event (single-line progress only). */
  counted?: { completed: number; total: number };
}

const PLANNED: ExplanationStage[] = ['context', 'plan', 'topics', 'check', 'overview', 'render'];
const SINGLE: ExplanationStage[] = ['context', 'generate', 'check', 'overview', 'render'];
export const initialExplanationProgress = (): ExplanationProgress => ({ done: [], topics: [] });

export function phaseStage(phase: string): ExplanationStage | undefined {
  if (/^(Fetching PR data|Loading files|Waiting for GitHub|Resolving imports|Building context|Preparing review)/.test(phase))
    return 'context';
  if (phase === 'Planning review structure') return 'plan';
  if (phase === 'Writing topics' || phase === 'Writing sections') return 'topics';
  if (phase === 'Generating review' || phase === 'Thinking') return 'generate';
  if (phase === 'Checking explanation text') return 'check';
  if (phase === 'Writing overview') return 'overview';
  if (phase === 'Writing Brief') return 'brief';
  if (phase === 'Rendering') return 'render';
  return undefined;
}

const topicStatus: Record<TopicStatus, ActivityStepStatus> = {
  queued: 'queued',
  writing: 'running',
  done: 'done',
  failed: 'failed',
};

export function reduceExplanationProgress(state: ExplanationProgress, event: ExplanationEvent): ExplanationProgress {
  if (state.finished) return state;
  switch (event.type) {
    case 'phase': {
      const stage = phaseStage(event.phase);
      // Runtime notes, such as tool mode or a dirty working tree, keep the current stage.
      if (!stage) return state;
      const mode = stage === 'generate' ? 'single' : stage === 'plan' || stage === 'topics' ? 'planned' : state.mode;
      const order = mode === 'single' ? SINGLE : PLANNED;
      // The Brief runs after the overview: everything before Render is done.
      const before = order.slice(0, Math.max(0, order.indexOf(stage === 'brief' ? 'render' : stage)));
      const done = [...new Set([...state.done, ...before])];
      const loading = /^(Loading files|Waiting for GitHub)/.test(event.phase);
      const files = loading && event.total !== undefined ? event.total : state.files;
      const counted =
        stage === 'topics' && event.total !== undefined
          ? { completed: event.completed ?? 0, total: event.total }
          : state.counted;
      return {
        ...state,
        mode,
        stage,
        done,
        files,
        counted,
        note:
          stage !== 'context'
            ? undefined
            : event.phase.startsWith('Waiting for GitHub')
              ? event.phase
              : loading && event.total
                ? `${event.completed ?? 0} of ${event.total} files`
                : undefined,
      };
    }
    case 'context':
      return { ...state, files: event.files, imports: event.imports };
    case 'plan':
      return {
        ...state,
        mode: 'planned',
        done: [...new Set([...state.done, 'context' as const, 'plan' as const])],
        topics: event.topics.map((topic) => ({ id: topic.id, title: topic.title, status: 'queued' })),
      };
    case 'topic': {
      const status = topicStatus[event.status];
      const exists = state.topics.some((topic) => topic.id === event.id);
      const next: TopicProgress = {
        id: event.id,
        title: event.title ?? state.topics.find((topic) => topic.id === event.id)?.title ?? event.id,
        status,
        ...(status === 'failed' ? { error: event.error || 'The topic could not be written.' } : {}),
      };
      return {
        ...state,
        topics: exists ? state.topics.map((topic) => (topic.id === event.id ? next : topic)) : [...state.topics, next],
      };
    }
    case 'diagram': {
      const status: ActivityStepStatus =
        event.status === 'queued'
          ? 'queued'
          : event.status === 'drawing'
            ? 'running'
            : event.status === 'skipped'
              ? 'cancelled'
              : event.status === 'dropped'
                ? 'warning'
                : 'done';
      const next = { id: event.id, title: event.title, status, ...(event.note ? { note: event.note } : {}) };
      const diagrams = state.diagrams ?? [];
      return {
        ...state,
        diagrams: diagrams.some((d) => d.id === event.id) ? diagrams.map((d) => (d.id === event.id ? next : d)) : [...diagrams, next],
      };
    }
    case 'grounding':
      return { ...state, grounding: event.note };
    case 'research':
      return { ...state, research: { status: event.status, note: event.note } };
    case 'brief':
      return { ...state, brief: { status: event.status, ...(event.note ? { note: event.note } : {}) } };
    case 'reuse':
      return { ...state, reuse: event.note };
    case 'finish': {
      if (event.status === 'completed') {
        const order = state.mode === 'single' ? SINGLE : PLANNED;
        return { ...state, finished: true, done: order, stage: undefined, note: undefined };
      }
      const stage = state.stage ?? 'context';
      const topics = state.topics.map((topic) =>
        topic.status === 'running' || topic.status === 'queued'
          // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- needed: the type check fails without it (false positive)
          ? { ...topic, status: (event.status === 'cancelled' ? 'cancelled' : 'queued') as ActivityStepStatus }
          : topic
      );
      return event.status === 'cancelled'
        ? { ...state, finished: true, cancelled: true, topics, note: undefined }
        : {
            ...state,
            finished: true,
            topics,
            note: undefined,
            failed: { stage, error: event.error?.trim() || 'Generation stopped without an error message.' },
          };
    }
  }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The rows for an explanation build, in pipeline order. */
export function explanationSteps(state: ExplanationProgress): ActivityStep[] {
  const order = state.mode === 'single' ? SINGLE : PLANNED;
  const status = (stage: ExplanationStage): ActivityStepStatus =>
    state.failed?.stage === stage
      ? 'failed'
      : state.done.includes(stage)
        ? 'done'
        : state.stage === stage
          ? state.cancelled
            ? 'cancelled'
            : state.finished
              ? 'queued'
              : 'running'
          : 'queued';
  const topicsDone = state.topics.filter((topic) => topic.status === 'done').length;
  const topicsFailed = state.topics.filter((topic) => topic.status === 'failed').length;
  const steps = order.map((stage) => {
    const s = status(stage);
    const error = state.failed?.stage === stage ? state.failed.error : undefined;
    const step = (title: string, meta?: string, subtasks?: ActivityStep[]): ActivityStep => ({
      id: stage,
      title,
      status: s,
      ...(meta ? { meta } : {}),
      ...(error ? { error } : {}),
      ...(subtasks ? { subtasks } : {}),
    });
    switch (stage) {
      case 'context':
        return step(
          'Read PR and context',
          s === 'running' && state.note
            ? state.note
            : [state.files !== undefined && plural(state.files, 'file'), state.imports !== undefined && plural(state.imports, 'import')]
                .filter(Boolean)
                .join(' · ')
        );
      case 'plan':
        return step(state.topics.length && s === 'done' ? `Planned ${plural(state.topics.length, 'topic')}` : 'Plan topics');
      case 'topics': {
        const total = state.topics.length || state.counted?.total || 0;
        const completed = state.topics.length ? topicsDone : (state.counted?.completed ?? 0);
        const meta = total
          ? [`${completed} of ${total}`, topicsFailed && `${topicsFailed} failed`].filter(Boolean).join(' · ')
          : undefined;
        return step(
          'Write topics',
          meta,
          state.topics.length
            ? state.topics.map((topic) => ({
                id: topic.id,
                title: topic.title,
                status: topic.status,
                slideId: topic.id,
                ...(topic.status === 'running' ? { meta: 'writing' } : {}),
                ...(topic.error ? { error: topic.error } : {}),
              }))
            : undefined
        );
      }
      case 'generate':
        return step('Write explanation');
      case 'check':
        return step('Check explanation text', state.grounding);
      case 'overview':
        return step('Write overview');
      case 'brief':
        return step('Write Brief');
      case 'render':
        return step('Render code');
    }
  });
  // An update decides what it keeps before it plans: its one line follows "Read PR and context".
  if (state.reuse) {
    const at = steps.findIndex((step) => step.id === 'context');
    steps.splice(at + 1, 0, { id: 'reuse', title: state.reuse, status: 'done' });
  }
  // Research runs between planning and writing, so its row follows "Plan topics".
  if (state.research) {
    const running = state.research.status === 'running';
    const row: ActivityStep = {
      id: 'research',
      title: 'Research',
      status: running ? (state.cancelled ? 'cancelled' : state.finished ? 'queued' : 'running') : state.research.status === 'skipped' ? 'cancelled' : 'done',
      meta: state.research.note,
    };
    const at = steps.findIndex((step) => step.id === 'plan');
    steps.splice(at < 0 ? steps.length : at + 1, 0, row);
  }
  // The Brief is written after the overview, so its row follows "Write overview".
  if (state.brief) {
    const running = state.brief.status === 'running';
    const row: ActivityStep = {
      id: 'brief',
      title: 'Write Brief',
      status: running
        ? state.cancelled
          ? 'cancelled'
          : state.finished
            ? 'queued'
            : 'running'
        : state.brief.status === 'unavailable'
          ? 'warning'
          : 'done',
      ...(state.brief.status === 'unavailable'
        ? { meta: 'Brief unavailable', ...(state.brief.note ? { note: state.brief.note } : {}) }
        : state.brief.note
          ? { meta: state.brief.note }
          : {}),
    };
    const at = steps.findIndex((step) => step.id === 'overview');
    steps.splice(at < 0 ? steps.length : at + 1, 0, row);
  }
  const diagrams = state.diagrams ?? [];
  if (!diagrams.length) return steps;
  // Diagrams are drawn beside the topics, so their row follows "Write topics".
  const drawn = diagrams.filter((d) => d.status === 'done').length;
  const dropped = diagrams.filter((d) => d.status === 'warning').length;
  const skipped = diagrams.filter((d) => d.status === 'cancelled' && d.note).length;
  const pending = diagrams.some((d) => d.status === 'running' || d.status === 'queued');
  const row: ActivityStep = {
    id: 'diagrams',
    title: 'Draw diagrams',
    // A drop is never a success: the row shows a warning once the rest are finished.
    status: pending ? (state.cancelled ? 'cancelled' : state.finished ? 'queued' : 'running') : dropped ? 'warning' : 'done',
    meta: [`${drawn} of ${diagrams.length}`, dropped && `${dropped} dropped`, skipped && `${skipped} not drawn`]
      .filter(Boolean)
      .join(' · '),
    subtasks: diagrams.map((d) => ({
      id: d.id,
      title: d.title,
      status: d.status,
      ...(d.status === 'running'
        ? { meta: 'drawing' }
        : d.status === 'warning'
          ? { meta: 'dropped' }
          : d.status === 'cancelled' && d.note
            ? { meta: 'not drawn' }
            : {}),
      ...(d.note && (d.status === 'warning' || d.status === 'cancelled') ? { note: d.note } : {}),
    })),
  };
  const at = steps.findIndex((step) => step.id === 'topics');
  return at < 0 ? [...steps, row] : [...steps.slice(0, at + 1), row, ...steps.slice(at + 1)];
}

/** Rows for a task from before structured steps, or from a reader that only has one line. */
export function explanationStepsFromDetail(detail: string, progress?: { completed: number; total: number }) {
  return explanationSteps(
    reduceExplanationProgress(initialExplanationProgress(), {
      type: 'phase',
      phase: detail,
      completed: progress?.completed,
      total: progress?.total,
    })
  );
}

/** Elapsed time as "42s" or "1m 42s". */
export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}
