import {
  EXPLANATION_STYLES,
  NOISE_LEVELS,
  explanationExclusion,
  explanationModel,
  modelChoice,
  normalizeExplanationOptions,
  type ExplanationFile,
  type ExplanationOptions,
  type NoiseLevel,
  type ReviewModel,
} from './explanation-options';
import { PROVIDERS } from './models';
import { effortLabels } from './effort';
import { DIAGRAM_MODES } from './explanation-diagrams';
import { GENERAL_LABEL, SHAPE_LABELS, shapeChoiceChanges, type ShapeChoice, type WrittenShape } from './explanation-shape';
import { normalizeStyleDefault, sameStyle } from './explanation-style';

/**
 * Regenerate an explanation with different settings: the setup opens on the explanation's own settings, says what a
 * change does before anything runs, and writes a new version beside the old one.
 */

/** A setting the setup can pre-fill from a saved explanation, and name in its change summary. */
export type SettingField = 'style' | 'shape' | 'model' | 'diagrams' | 'noise' | 'focusedSections' | 'crossCheck' | 'files';
const ALL_FIELDS: SettingField[] = ['style', 'model', 'diagrams', 'noise', 'focusedSections', 'crossCheck', 'files'];
const FIELD_NAMES: Record<SettingField, string> = {
  style: 'style',
  shape: 'shape',
  model: 'model',
  diagrams: 'diagrams',
  noise: 'Reduce noise',
  focusedSections: 'focused sections',
  crossCheck: 'cross-check',
  files: 'files',
};

/** The settings every saved explanation holds, and the field each belongs to. */
const REQUIRED_KEYS: [Exclude<keyof ExplanationOptions, 'diagrams' | 'crossCheck' | 'shape' | 'provider' | 'model' | 'effort'>, SettingField][] = [
  ['style', 'style'],
  ['customInstructions', 'style'],
  ['excludeGenerated', 'files'],
  ['excludeTests', 'files'],
  ['hiddenExtensions', 'files'],
  ['fileOverrides', 'files'],
  ['reduceNoise', 'noise'],
  ['focusedSections', 'focusedSections'],
];

/** What the history keeps of how an explanation was generated (lib/types.ts, ReviewHistoryEntry). */
export interface SavedSettings {
  explanationOptions?: Partial<ExplanationOptions>;
  noiseDefault?: NoiseLevel;
  styleDefault?: unknown;
}

/**
 * The setup's options for an explanation that exists (src/main.ts). `written` is the explanation's own settings;
 * `options` follow the repository where the explanation did (its Reduce noise level and its style), so an out-of-date
 * explanation regenerates with the repository's new choice. `defaulted` names the settings the explanation never saved:
 * they take the repository's current defaults.
 */
export function savedExplanationSettings(
  saved: SavedSettings | undefined,
  defaults: ExplanationOptions
): { options: ExplanationOptions; restored: boolean; written?: ExplanationOptions; defaulted?: SettingField[] } {
  if (!saved) return { options: defaults, restored: false };
  const raw = saved.explanationOptions;
  if (!raw) return { options: defaults, restored: false, defaulted: ALL_FIELDS };
  const defaulted: SettingField[] = [];
  const written = normalizeExplanationOptions(raw);
  // Each setting the explanation never saved (one saved before the setting existed) takes the repository's default,
  // and is named. Diagrams, cross-check and shape are left out when they hold their first value (Automatic, off,
  // Detect), so their absence is a saved choice, not a missing one.
  for (const [key, field] of REQUIRED_KEYS) {
    if (key in raw) continue;
    Object.assign(written, { [key]: defaults[key] });
    if (!defaulted.includes(field)) defaulted.push(field);
  }
  // Provider, model and effort (#573): the explanation's own (a retired model as its successor). Without one (a
  // briefing, one saved before the choice, or an unknown model), the repository's default, then Settings.
  if (!written.model) {
    Object.assign(written, modelChoice(defaults));
    if (!defaulted.includes('model')) defaulted.push('model');
  }
  const options: ExplanationOptions = { ...written };
  // Reduce noise follows the repository's level when the explanation did, so Regenerate after a level change uses it.
  if (saved.noiseDefault && written.reduceNoise === saved.noiseDefault) options.reduceNoise = defaults.reduceNoise;
  // So does the style (#480): an explanation that used the repository's style regenerates with its new one; one whose
  // style was chosen for it alone keeps it.
  const savedStyle = normalizeStyleDefault(saved.styleDefault);
  if (savedStyle && sameStyle(written, savedStyle)) {
    options.style = defaults.style;
    options.customInstructions = defaults.customInstructions;
  }
  return { options, restored: true, written, ...(defaulted.length ? { defaulted } : {}) };
}

/** One setting a regenerate changes, from the explanation's value to the new one. */
export interface SettingChange {
  field: SettingField;
  text: string;
}

const shapeLabel = (shape: ShapeChoice | undefined) =>
  !shape ? 'Detect' : shape === 'general' ? GENERAL_LABEL : SHAPE_LABELS[shape];
const styleLabel = (style: string) => EXPLANATION_STYLES.find((value) => value.value === style)?.label ?? style;
const noiseLabel = (level: string) => NOISE_LEVELS.find((value) => value.value === level)?.label ?? level;
const diagramsLabel = (mode: ExplanationOptions['diagrams']) =>
  DIAGRAM_MODES.find((value) => value.value === (mode ?? 'automatic'))?.label ?? String(mode);
const onOff = (value: boolean | undefined) => (value ? 'on' : 'off');
const modelLabel = (provider: keyof typeof PROVIDERS, model: string) =>
  (PROVIDERS[provider].models as readonly { id: string; label: string }[]).find((m) => m.id === model)?.label ?? model;
const change = (field: SettingField, from: string, to: string): SettingChange => ({
  field,
  text: `${FIELD_NAMES[field]} ${from} → ${to}`,
});

/**
 * What a regenerate changes, against the explanation's settings (`before`). Shape compares with the shape the
 * explanation was written with, when known: Detect on a detected explanation is no change (lib/explanation-shape.ts).
 * Files compare by what is included, so a filter that leaves the same files is no change.
 */
export function regenerateChanges({
  before,
  after,
  writtenShape,
  files,
  reviewModel,
}: {
  before: ExplanationOptions;
  after: ExplanationOptions;
  writtenShape?: WrittenShape;
  files: readonly ExplanationFile[];
  reviewModel: ReviewModel;
}): SettingChange[] {
  const changes: SettingChange[] = [];
  const shapeChanged = writtenShape ? shapeChoiceChanges(writtenShape, after.shape) : before.shape !== after.shape;
  if (shapeChanged) changes.push(change('shape', writtenShape ? shapeLabel(writtenShape.shape) : shapeLabel(before.shape), shapeLabel(after.shape)));
  const was = explanationModel(before, reviewModel),
    now = explanationModel(after, reviewModel);
  if (was.provider !== now.provider || was.model !== now.model)
    changes.push(change('model', modelLabel(was.provider, was.model), modelLabel(now.provider, now.model)));
  else if (was.effort !== now.effort)
    changes.push({ field: 'model', text: `effort ${effortLabels[was.effort]} → ${effortLabels[now.effort]}` });
  if (before.style !== after.style) changes.push(change('style', styleLabel(before.style), styleLabel(after.style)));
  else if (after.style === 'custom' && before.customInstructions.trim() !== after.customInstructions.trim())
    changes.push({ field: 'style', text: 'instructions edited' });
  if ((before.diagrams ?? 'automatic') !== (after.diagrams ?? 'automatic'))
    changes.push(change('diagrams', diagramsLabel(before.diagrams), diagramsLabel(after.diagrams)));
  if (before.reduceNoise !== after.reduceNoise)
    changes.push(change('noise', noiseLabel(before.reduceNoise), noiseLabel(after.reduceNoise)));
  if (before.focusedSections !== after.focusedSections)
    changes.push(change('focusedSections', onOff(before.focusedSections), onOff(after.focusedSections)));
  if (!!before.crossCheck !== !!after.crossCheck) changes.push(change('crossCheck', onOff(before.crossCheck), onOff(after.crossCheck)));
  const included = (options: ExplanationOptions) => files.filter((file) => !explanationExclusion(file, options)).map((file) => file.path);
  const wasFiles = included(before),
    nowFiles = included(after);
  if (wasFiles.length !== nowFiles.length)
    changes.push(change('files', String(wasFiles.length), `${nowFiles.length} of ${files.length}`));
  else if (wasFiles.some((path, i) => path !== nowFiles[i])) changes.push({ field: 'files', text: 'file selection changed' });
  return changes;
}

/** The one line under a regenerate's options: what changes, or that the same settings write a fresh version. */
export function changeSummary(changes: readonly SettingChange[]): string {
  return changes.length ? `Changes: ${changes.map((c) => c.text).join(' · ')}` : 'Same settings: writes a fresh version';
}

/** The settings an explanation never saved, which the setup filled with the repository's current defaults. */
export function defaultedText(fields: readonly SettingField[] | undefined): string {
  if (!fields?.length) return '';
  if (ALL_FIELDS.every((field) => fields.includes(field)))
    return 'This explanation saved no settings, so these are the current defaults.';
  const names = fields.map((field) => FIELD_NAMES[field]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `Current default for ${list}: this explanation saved no value.`;
}

/** The setup's submit button. Opened for an existing explanation, it always reads Regenerate: the same settings are valid. */
export function setupSubmitLabel({
  busy,
  completed,
  regenerate,
  local,
  count,
}: {
  busy: boolean;
  completed: number;
  regenerate: boolean;
  local?: { update?: boolean };
  count: number;
}): string {
  if (busy) return 'Starting…';
  if (completed) return 'Retry remaining';
  if (regenerate) return 'Regenerate';
  if (local) return local.update ? 'Update explanation' : 'Explain';
  return count > 1 ? `Generate ${count} explanations` : 'Generate explanation';
}

/** The explanation's action (its ⋯ menu, the command palette and a shortcut) that opens the setup on its own settings. */
export const REGENERATE_LABEL = 'Regenerate with different settings…';
/** ⌘⇧G on macOS, Ctrl+Shift+G elsewhere, as the PR actions' shortcuts are (components/PrActions.tsx). */
export const REGENERATE_KEY = 'g';
export const regenerateShortcutLabel = (mac: boolean) => (mac ? '⌘⇧G' : 'Ctrl+Shift+G');
export const isRegenerateShortcut = (
  event: Pick<KeyboardEvent, 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey' | 'key'>,
  mac: boolean
) =>
  event.shiftKey &&
  !event.altKey &&
  (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  event.key.toLowerCase() === REGENERATE_KEY;

/**
 * An explanation's finished versions, newest first, numbered from the oldest (1), by when each was saved. Undefined
 * with one or none: there is nothing to switch between.
 */
export function explanationVersions(
  entries: readonly { id: string; savedAt: string; status?: string }[]
): { id: string; number: number; savedAt: string }[] | undefined {
  const finished = entries
    .filter((entry) => !entry.status || entry.status === 'completed')
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  return finished.length > 1
    ? finished.map((entry, i) => ({ id: entry.id, number: finished.length - i, savedAt: entry.savedAt }))
    : undefined;
}
