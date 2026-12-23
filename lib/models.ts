// Single source of truth for the Claude and Codex model rosters. The picker UIs
// (HomePage, SettingsDialog), the provider (`--model` passed to the
// CLI), the model unions, and the stored-preference migration
// all derive from the tables here — a roster change is one edit in
// this file. No React imports: this module is shared by the renderer
// and the Electron main process.

export const CLAUDE_MODELS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', quick: false },
  { id: 'claude-opus-5-6', label: 'Opus 5.6', quick: false },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', quick: false },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', quick: false },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', quick: false },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', quick: true },
] as const;

export type ClaudeModel = (typeof CLAUDE_MODELS)[number]['id'];

/** Default for manual reviews and the general model preference. */
export const DEFAULT_CLAUDE_MODEL: ClaudeModel = 'claude-opus-5-5';
/** Default for background/proactive reviews and slide chat — fast and cheap. */
export const DEFAULT_FAST_CLAUDE_MODEL: ClaudeModel = 'claude-sonnet-5-5';

export function isClaudeModel(id: string): id is ClaudeModel {
  return CLAUDE_MODELS.some((m) => m.id === id);
}

/**
 * Models we used to offer. One entry per retirement: `label` keeps old
 * review-history rows readable, `successor` drives the stored-preference
 * migration in loadPreferences. Stored ids that appear in neither table
 * fall back to the defaults there, so a missed entry degrades to the
 * default model instead of passing a retired id to the CLI.
 */
export const RETIRED_CLAUDE_MODELS: Record<string, { label: string; successor: ClaudeModel }> = {
  'claude-fable-5': { label: 'Claude Fable 5', successor: 'claude-fable-5-2' },
  'claude-fable-5-1': { label: 'Fable 5.1', successor: 'claude-fable-5-2' },
  'claude-opus-5': { label: 'Claude Opus 5', successor: 'claude-opus-5-5' },
  'claude-sonnet-5': { label: 'Claude Sonnet 5', successor: 'claude-sonnet-5-5' },
  'claude-haiku-4-5-20251001': { label: 'Claude Haiku 4.5', successor: 'claude-haiku-5-5' },
  'claude-opus-4-6': { label: 'Claude Opus 4.6', successor: 'claude-opus-5-5' },
  'claude-opus-4-7': { label: 'Claude Opus 4.7', successor: 'claude-opus-5-5' },
  'claude-sonnet-4-6': { label: 'Claude Sonnet 4.6', successor: 'claude-sonnet-5-5' },
};

export const CODEX_MODELS = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', quick: false },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', quick: false },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', quick: false },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', quick: false },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', quick: true },
] as const;

export type CodexModel = (typeof CODEX_MODELS)[number]['id'];

/** Codex models we used to offer, as RETIRED_CLAUDE_MODELS: labels for history, successors for saved preferences. */
export const RETIRED_CODEX_MODELS: Record<string, { label: string; successor: CodexModel }> = {
  'gpt-6.1-sol': { label: 'GPT-6.1 Sol', successor: 'gpt-6.2-sol' },
  'gpt-6-astra': { label: 'GPT-6 Astra', successor: 'gpt-6.2-astra' },
};
export type Provider = 'claude' | 'codex';
export type ModelId = ClaudeModel | CodexModel;

export const PROVIDER_IDS: Provider[] = ['claude', 'codex'];
export const PROVIDERS = {
  claude: { label: 'Claude', models: CLAUDE_MODELS },
  codex: { label: 'Codex', models: CODEX_MODELS },
} as const;

/**
 * Display label for a model id: the current roster first, then the retired tables, so old choices and history
 * rows read as "GPT-6 Astra" instead of the raw id. Unknown ids come back unchanged.
 */
export function modelLabel(provider: Provider, model: string): string {
  const current = (PROVIDERS[provider].models as readonly { id: string; label: string }[]).find((m) => m.id === model);
  if (current) return current.label;
  const retired: Record<string, { label: string }> = provider === 'claude' ? RETIRED_CLAUDE_MODELS : RETIRED_CODEX_MODELS;
  return Object.hasOwn(retired, model) ? retired[model].label : model;
}

export const DEFAULT_CODEX_MODEL: CodexModel = 'gpt-6.2-sol';
export const DEFAULT_BRIEFING_CODEX_MODEL: CodexModel = 'gpt-6.1-terra';

/** Keep provider and model together, including when loading older preferences. */
export function normalizeModelSelection(
  provider: unknown,
  model: unknown,
  proactive = false
): { provider: Provider; model: ModelId } {
  const selected = provider === 'codex' ? 'codex' : 'claude';
  const match = PROVIDERS[selected].models.find((m) => m.id === model);
  if (match) return { provider: selected, model: match.id };
  const retired: Record<string, { successor: ModelId }> = selected === 'claude' ? RETIRED_CLAUDE_MODELS : RETIRED_CODEX_MODELS;
  if (typeof model === 'string' && Object.prototype.hasOwnProperty.call(retired, model)) {
    return { provider: selected, model: retired[model].successor };
  }
  return {
    provider: selected,
    model: selected === 'codex' ? DEFAULT_CODEX_MODEL : proactive ? DEFAULT_FAST_CLAUDE_MODEL : DEFAULT_CLAUDE_MODEL,
  };
}
