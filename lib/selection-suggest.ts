import type { SelectedDiffLine } from './chat-selection';
import type { ModelId, Provider } from './types';
import type { Effort } from './effort';

/** Where a code selection sits, for Suggest a change… (#405): its file, rows, code as selected, and its diff's scope. */
export interface SelectionPlace {
  path?: string;
  lines: SelectedDiffLine[];
  code: string;
  /** The `data-suggest-scope` of the diff the selection starts in, when it has one (an explanation's file block). */
  scope?: string;
}

/** The model a drafted suggestion is asked of: the chat surface's choice. */
export interface SuggestionChat {
  provider: Provider;
  model: ModelId;
  effort?: Effort;
  contextTokens?: number;
}

/**
 * A diff that takes chat-drafted suggestions from a selection bar it does not own: an explanation's file blocks share
 * the slide's one bar (components/SlideView.tsx). Each block registers under its `data-suggest-scope`.
 */
export interface SuggestTarget {
  problem: (place: SelectionPlace) => string | undefined;
  suggest: (place: SelectionPlace, instruction: string) => void;
}
const targets = new Map<string, SuggestTarget>();
export function registerSuggestTarget(scope: string, target: SuggestTarget) {
  targets.set(scope, target);
  return () => {
    if (targets.get(scope) === target) targets.delete(scope);
  };
}
export const suggestTarget = (scope: string | undefined) => (scope ? targets.get(scope) : undefined);
