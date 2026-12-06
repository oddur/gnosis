import {
  EXPLANATION_STYLES,
  normalizeExplanationPreferences,
  type ExplanationPreferences,
  type ExplanationStyle,
} from './explanation-options';

/**
 * The explanation style an explanation followed (#480): as with Reduce noise (#479, lib/explanation-noise.ts
 * `noiseLevelChanged`), an explanation saves the repository's style when generation started. When the repository's
 * style changes later, an explanation that used the repository's style is out of date and offers Regenerate. One whose
 * style was chosen for it alone keeps it and is never out of date. A Custom style counts its instructions too.
 */
export interface StyleDefault {
  style: ExplanationStyle;
  /** The repository's Custom instructions, for the Custom style only. */
  customInstructions?: string;
  /** The repository it was read from (main's `explanationRepository`), so the renderer reads the same setting. */
  repository: string;
}

type Style = Pick<ExplanationPreferences, 'style' | 'customInstructions'>;

/** A style as saved: its Custom instructions only for Custom. */
export function styleDefault(preferences: Style, repository: string): StyleDefault {
  return {
    style: preferences.style,
    ...(preferences.style === 'custom' ? { customInstructions: preferences.customInstructions.trim() } : {}),
    repository,
  };
}

/** Whether two styles write the same: the same style, and for Custom the same instructions. */
export function sameStyle(a: Pick<Style, 'style'> & { customInstructions?: string }, b: Pick<Style, 'style'> & { customInstructions?: string }): boolean {
  if (a.style !== b.style) return false;
  return a.style !== 'custom' || (a.customInstructions ?? '').trim() === (b.customInstructions ?? '').trim();
}

/** A saved explanation's `styleDefault`, read from disk; anything else is dropped. */
export function normalizeStyleDefault(value: unknown): StyleDefault | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const style = EXPLANATION_STYLES.find((s) => s.value === v.style)?.value;
  if (!style || typeof v.repository !== 'string') return undefined;
  return {
    style,
    ...(style === 'custom' && typeof v.customInstructions === 'string' ? { customInstructions: v.customInstructions.slice(0, 20_000) } : {}),
    repository: v.repository,
  };
}

/** The repository's saved style, read as the main process reads its defaults. */
export function savedExplanationStyle(
  preferences: {
    repositorySettings?: Record<string, { explanation?: Partial<ExplanationPreferences> } | undefined>;
    localExplanationPreferences?: Record<string, Partial<ExplanationPreferences> | undefined>;
  },
  repository: string
): Style {
  const saved = normalizeExplanationPreferences(
    repository.startsWith('local:')
      ? preferences.localExplanationPreferences?.[repository]
      : preferences.repositorySettings?.[repository]?.explanation
  );
  return { style: saved.style, customInstructions: saved.customInstructions };
}

/**
 * Whether the repository's style changed since this explanation was written with the style it had then. An explanation
 * whose style was chosen for it alone (`used` differs from `saved`), or one saved before styles were recorded, is not.
 */
export function explanationStyleChanged(used: Style | undefined, saved: StyleDefault | undefined, current: Style | undefined): boolean {
  return !!used && !!saved && !!current && sameStyle(used, saved) && !sameStyle(current, used);
}

/** The banner's words: what the repository uses now and what this explanation used. */
export function styleChangeText(used: Style, current: Style): string {
  const label = (style: ExplanationStyle) => EXPLANATION_STYLES.find((s) => s.value === style)?.label ?? style;
  if (used.style === 'custom' && current.style === 'custom')
    return 'The Custom explanation instructions changed for this repository since this explanation was written.';
  return `Explanation style is now ${label(current.style)} for this repository. This explanation used ${label(used.style)}.`;
}
