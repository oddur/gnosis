import { effectiveFileKinds, fileExtension, pathFileKinds, type FileKinds, type FileKindOverride } from './file-kinds';
import type { ChangedFile } from './types';
import {
  PROVIDER_IDS,
  PROVIDERS,
  RETIRED_CLAUDE_MODELS,
  RETIRED_CODEX_MODELS,
  normalizeModelSelection,
  type ModelId,
  type Provider,
} from './models';
import { EFFORT_LEVELS, normalizeEffort, type Effort } from './effort';
import { isShapeChoice, type ShapeChoice } from './explanation-shape';

export const EXPLANATION_STYLES = [
  { value: 'concise', label: 'Concise', description: 'Main changes, their purpose, and essential code.' },
  { value: 'in-depth', label: 'In Depth', description: 'Also cover interactions, edge cases, and tradeoffs.' },
  { value: 'educational', label: 'Educational', description: 'Explain the concepts and reasoning behind the change.' },
  { value: 'custom', label: 'Custom', description: 'Guide the explanation with your own instructions.' },
] as const;
export type ExplanationStyle = (typeof EXPLANATION_STYLES)[number]['value'];
/** Reduce noise: which hunks the explanation leaves out because a reviewer doesn't need them explained. */
export const NOISE_LEVELS = [
  { value: 'off', label: 'Off', description: 'Explain every hunk.' },
  {
    value: 'conservative',
    label: 'Conservative',
    description: 'Leave out imports, formatting, comments and other clear noise.',
  },
  {
    value: 'aggressive',
    label: 'Aggressive',
    description: 'Also leave out small related edits that aren’t part of the main change.',
  },
] as const;
export type NoiseLevel = (typeof NOISE_LEVELS)[number]['value'];
export const DEFAULT_NOISE_LEVEL: NoiseLevel = 'conservative';
export interface ExplanationPreferences {
  style: ExplanationStyle;
  customInstructions: string;
  excludeGenerated: boolean;
  excludeTests: boolean;
  hiddenExtensions: string[];
  /** Reduce noise (lib/explanation-noise.ts). Part of the options, so a change makes a new explanation. */
  reduceNoise: NoiseLevel;
  /**
   * Focused sections (#562): sections show only the slices of large hunks they explain. A per-repository setting, off
   * by default; generation reads the repository's value, and a later change makes the explanation out of date.
   */
  focusedSections: boolean;
  /**
   * Cross-check the text (lib/narrative-review.ts): after the explanation is shown, one extra model call per section
   * checks its claims against its code. Off unless true.
   */
  crossCheck?: boolean;
  /**
   * Diagrams (lib/explanation-diagrams.ts): Automatic (absent), On request (Draw buttons for the planned diagrams), or
   * Off. Remembered per repository with the other preferences.
   */
  diagrams?: 'on-request' | 'off';
  /**
   * The explanation's provider, model and reasoning effort, from any provider's models. Unset follows the review model
   * in Settings. Generation fills them in, so Regenerate keeps the model the explanation was written with.
   */
  provider?: Provider;
  model?: ModelId;
  effort?: Effort;
}
export interface ExplanationOptions extends ExplanationPreferences {
  /** Source paths (namespaced by PR in a stack). Explicit choices override filter rules. */
  fileOverrides: Partial<Record<string, boolean>>;
  /**
   * Shape (lib/explanation-shape.ts): General or one shape, for this explanation alone. Absent means Detect. Not a
   * preference: `normalizeExplanationPreferences` drops it, so a repository never remembers it.
   */
  shape?: ShapeChoice;
}
export interface ExplanationFile {
  path: string;
  displayPath: string;
  group: string;
  kinds: FileKinds;
  additions: number;
  deletions: number;
  /** Local work: why this file is left out for privacy (lib/local-explanation.ts). Only an explicit choice includes it. */
  privacy?: string;
  /** Local work: a file Gnosis could not pin when it listed the changes. Always left out, with `privacy` as the reason. */
  unreadable?: boolean;
}
type PreviewSource = import('./pr-changes').InspectionRevision & { prefix: string };
export type ExplanationPreviewRequest = import('./pr-changes').InspectionRevision & {
  path: string;
  localWork?: import('./types').GenerateReviewRequest['localWork'];
};

/** Stack members can change the same path. Resolve by the namespaced path, never by display name. */
export function explanationPreviewRequest(
  setup: ExplanationSetup,
  file: ExplanationFile,
  localWork?: ExplanationPreviewRequest['localWork'],
): ExplanationPreviewRequest | undefined {
  if (file.privacy || file.unreadable || (localWork && !setup.localState)) return;
  const source = setup.previewSources?.find(({ prefix }) => prefix + file.displayPath === file.path);
  if (!source) return;
  const { url, baseSha, headSha } = source;
  return {
    url, baseSha, headSha, path: file.displayPath,
    ...(localWork ? { localWork: { ...localWork, state: setup.localState } } : {}),
  };
}

export interface ExplanationSetup {
  /** Revisions only. Patches are read on demand. */
  previewSources?: PreviewSource[];
  title: string;
  repository: string;
  files: ExplanationFile[];
  options: ExplanationOptions;
  restored: boolean;
  /** Set when the setup came from saved data. A later `ExplanationSetupUpdate` with this ID replaces it. */
  updateId?: string;
  /** Local work: the worktree state these files were listed at. Generation refuses a worktree that moved since. */
  localState?: string;
  /**
   * For an existing explanation: the shape it was written with (lib/explanation-shape.ts). A Shape choice that differs
   * makes it out of date, and Generate reads Regenerate.
   */
  writtenShape?: import('./explanation-shape').WrittenShape;
  /**
   * For an existing explanation: its own settings (lib/explanation-regenerate.ts). `options` may follow the repository
   * where the explanation did; "Regenerate with different settings…" opens on these instead.
   */
  written?: ExplanationOptions;
  /** The settings the existing explanation never saved: they take the current defaults, and the setup says so. */
  defaulted?: import('./explanation-regenerate').SettingField[];
}
/** GitHub's answer for a setup that came from saved data: a newer setup, or why the scope can't be explained. */
export interface ExplanationSetupUpdate {
  updateId: string;
  setup?: ExplanationSetup;
  error?: string;
}
export const DEFAULT_EXPLANATION_PREFERENCES: ExplanationPreferences = {
  style: 'concise',
  customInstructions: '',
  excludeGenerated: true,
  excludeTests: false,
  hiddenExtensions: [],
  reduceNoise: DEFAULT_NOISE_LEVEL,
  focusedSections: false,
};
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function normalizeExplanationPreferences(value: unknown): ExplanationPreferences {
  const v = object(value) ? value : {};
  return {
    style: EXPLANATION_STYLES.some((s) => s.value === v.style) ? (v.style as ExplanationStyle) : 'concise',
    customInstructions: typeof v.customInstructions === 'string' ? v.customInstructions.slice(0, 20_000) : '',
    excludeGenerated: typeof v.excludeGenerated === 'boolean' ? v.excludeGenerated : true,
    excludeTests: v.excludeTests === true,
    hiddenExtensions: [
      ...new Set(
        (Array.isArray(v.hiddenExtensions) ? v.hiddenExtensions : [])
          .filter((e): e is string => typeof e === 'string' && e.length <= 256 && (e === '' || /^\.[^/\\.]+$/.test(e)))
          .map((e) => e.toLowerCase())
      ),
    ].slice(0, 1000),
    reduceNoise: normalizeNoiseLevel(v.reduceNoise),
    focusedSections: v.focusedSections === true,
    ...(v.crossCheck === true ? { crossCheck: true } : {}),
    ...(v.diagrams === 'on-request' || v.diagrams === 'off' ? { diagrams: v.diagrams } : {}),
    ...modelChoice(v),
  };
}
/** A provider's model, current or retired; a retired one is offered under its successor. */
const offers = (provider: Provider, model: unknown) =>
  typeof model === 'string' &&
  (PROVIDERS[provider].models.some((m) => m.id === model) ||
    Object.hasOwn(provider === 'claude' ? RETIRED_CLAUDE_MODELS : RETIRED_CODEX_MODELS, model));
/** The provider that offers a model, current or retired; none for an unknown model. */
const modelProvider = (model: unknown): Provider | undefined => PROVIDER_IDS.find((provider) => offers(provider, model));
type ModelChoice = Pick<ExplanationPreferences, 'provider' | 'model' | 'effort'>;
/**
 * The explanation's provider, model and effort, as one choice. A retired model becomes its successor with the same
 * provider; without a provider, the model's own. An unknown provider or model, or a model the provider doesn't offer,
 * drops all three together (never a provider without its model, or an effort meant for another model).
 */
export function modelChoice(value: { provider?: unknown; model?: unknown; effort?: unknown }): ModelChoice {
  const provider = value.provider === undefined ? modelProvider(value.model) : value.provider;
  if ((provider !== 'claude' && provider !== 'codex') || !offers(provider, value.model)) return {};
  const selection = normalizeModelSelection(provider, value.model);
  return {
    ...selection,
    ...(EFFORT_LEVELS.includes(value.effort as Effort) ? { effort: value.effort as Effort } : {}),
  };
}
/** The model an explanation was written with, for its metadata line; a retired model shows as its successor. */
export function explanationModelLabel(options: { provider?: unknown; model?: unknown } | undefined): string | undefined {
  const { provider, model } = modelChoice(options ?? {});
  return provider && (PROVIDERS[provider].models as readonly { id: string; label: string }[]).find((m) => m.id === model)?.label;
}
/** Settings' review model: the fallback for an explanation without its own choice. */
export interface ReviewModel {
  provider: Provider;
  model: ModelId;
  effort?: Effort;
  thinking?: boolean;
}
/**
 * The provider, model and effort an explanation is written with: its own choice (`modelChoice`), else the repository's
 * default, else the review model in Settings. Fail closed: an unknown model, or one from another provider, never
 * reaches a CLI, and the provider is never switched without the model and effort. The effort is normalized for the model.
 */
export function explanationModel(
  options: ModelChoice,
  review: ReviewModel,
  repository?: ModelChoice
): { provider: Provider; model: ModelId; effort: Effort } {
  const own = modelChoice(options),
    fallback = modelChoice(repository ?? {});
  const chosen = own.model ? own : fallback.model ? fallback : undefined;
  const provider = chosen?.provider ?? review.provider,
    model = chosen?.model ?? review.model;
  return {
    provider,
    model,
    effort: normalizeEffort(provider, model, chosen ? (chosen.effort ?? review.effort) : review.effort, review.thinking ?? true),
  };
}
/** Options without an explanation model choice: they follow the repository's default, then Settings. */
export function withoutModelChoice<T extends ModelChoice>(options: T): T {
  const rest = { ...options };
  delete rest.provider;
  delete rest.model;
  delete rest.effort;
  return rest;
}
export function normalizeNoiseLevel(value: unknown): NoiseLevel {
  return NOISE_LEVELS.some((level) => level.value === value) ? (value as NoiseLevel) : DEFAULT_NOISE_LEVEL;
}
export function normalizeExplanationOptions(value: unknown): ExplanationOptions {
  const v = object(value) ? value : {};
  return {
    ...normalizeExplanationPreferences(v),
    fileOverrides: Object.fromEntries(
      Object.entries(object(v.fileOverrides) ? v.fileOverrides : {}).filter(
        ([p, included]) => p.length > 0 && p.length <= 4096 && typeof included === 'boolean'
      )
    ) as Record<string, boolean>,
    ...(isShapeChoice(v.shape) ? { shape: v.shape } : {}),
  };
}
/**
 * Only the file's own checkbox may include a privacy-flagged file. A folder, even with one matching file, is bulk.
 * Unreadable files stay excluded. Excluding a folder excludes every file inside it.
 */
export function toggleFileOverrides(items: readonly ExplanationFile[], options: ExplanationOptions, single = items.length === 1): ExplanationOptions['fileOverrides'] {
  const guarded = (file: ExplanationFile) => !!file.unreadable || (!single && !!file.privacy);
  const include = items.some((file) => !guarded(file) && !!explanationExclusion(file, options));
  const overrides = { ...options.fileOverrides };
  for (const file of items) if (!include || !guarded(file)) overrides[file.path] = include;
  return overrides;
}
export const UNREADABLE_REASON = 'Can’t read safely: it changed while Gnosis listed it. Refresh to try again';
export function explanationExclusion(file: ExplanationFile, options: ExplanationOptions): string | undefined {
  if (file.unreadable) return file.privacy ?? UNREADABLE_REASON;
  const explicit = Object.hasOwn(options.fileOverrides, file.path) ? options.fileOverrides[file.path] : undefined;
  if (explicit !== undefined) return explicit ? undefined : 'Excluded by you';
  if (file.privacy) return file.privacy;
  if (options.hiddenExtensions.includes(fileExtension(file.displayPath)))
    return `Hidden extension: ${fileExtension(file.displayPath) || 'no extension'}`;
  if (options.excludeGenerated && file.kinds.generated.value) return file.kinds.generated.reason;
  if (options.excludeTests && file.kinds.test.value) return file.kinds.test.reason;
  return undefined;
}
export function explanationFile(
  file: ChangedFile,
  displayPath: string,
  group: string,
  known?: FileKinds,
  override?: FileKindOverride
): ExplanationFile {
  return {
    path: file.filename,
    displayPath,
    group,
    additions: file.additions,
    deletions: file.deletions,
    kinds: effectiveFileKinds(known ?? pathFileKinds(displayPath), override),
  };
}
const styleInstructions: Record<ExplanationStyle, string> = {
  concise:
    'Focus on the main behavioral changes, why they matter, and the essential code. Keep only the topics needed to understand this change. Omit background lessons and incidental implementation detail.',
  'in-depth':
    'Explain the change thoroughly, including meaningful interactions, boundary conditions, failure paths, and tradeoffs. Use distinct topics for distinct mechanisms. Add detail only where it improves understanding; do not repeat the same facts across topics.',
  educational:
    'Help an engineer who is unfamiliar with this area understand how the change works. Explain necessary concepts and the reasoning behind the implementation, using relevant examples when useful. Keep background material tied to the actual code; avoid a generic tutorial.',
  custom: 'Adapt topic selection and depth to the custom instructions below.',
};
export function explanationInstructions(options: ExplanationPreferences, globalInstructions = ''): string {
  return [
    `Explanation style: ${EXPLANATION_STYLES.find((s) => s.value === options.style)?.label ?? 'Concise'}. ${styleInstructions[options.style]}`,
    'For every style: use clear, concise prose and structured Markdown. Write short, connected paragraphs, and use a list only for parallel items. Explain the change at the right level; avoid filler. Use diagrams only when they clarify a mechanism or relationship.',
    options.style === 'custom' ? `Custom explanation instructions:\n${options.customInstructions.trim()}` : '',
    globalInstructions.trim() ? `User and repository conventions (also apply):\n${globalInstructions.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Local defaults are scoped to the repository directory, independent of branch. */
export function normalizeLocalExplanationPreferences(value: unknown): Record<string, ExplanationPreferences> {
  return Object.fromEntries(
    Object.entries(object(value) ? value : {})
      .filter(([key, entry]) => key.startsWith('local:/') && object(entry))
      .map(([key, entry]) => [key, normalizeExplanationPreferences(entry)])
  );
}
