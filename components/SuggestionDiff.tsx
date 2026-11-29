import { createContext, useContext, type ReactNode } from 'react';
import { suggestionDiff } from '../lib/suggestions';

/**
 * A GitHub thread's comment gives its suggestions actions (#405: Apply, Add to batch), by the block's index in the
 * comment. Drafts and previews have none.
 */
export const SuggestionActionsContext = createContext<((block: number) => ReactNode) | undefined>(undefined);

/** Shown in place of a diff when the lines a suggestion replaces are not known for certain (#405, fail closed). */
export const SUGGESTION_UNKNOWN = 'Can’t show the change: the original lines aren’t available';

/**
 * A suggestion in a comment (#405): the lines it replaces, removed, and its lines, added, as a small diff. Lines it
 * keeps between changes read as context. Without `target`, the lines it would replace are not known, so it shows its
 * text in today's box and says why there is no diff: a diff against lines that may not be its target is never drawn.
 */
export function SuggestionDiff({
  lines,
  target,
  fallback,
  block,
}: {
  /** The block's index among the comment's suggestion blocks (lib/suggestions.ts `parseSuggestions`), when certain. */
  block?: number;
  /** The suggestion's lines. Empty: it deletes the lines it is on. */
  lines: readonly string[];
  /** The lines it replaces, when known for certain. */
  target?: readonly string[];
  /** The block as the Markdown renders it, for the box without a diff. */
  fallback: ReactNode;
}) {
  const empty = lines.length === 0;
  const actions = useContext(SuggestionActionsContext);
  if (!target)
    return (
      <div className="comment-suggestion" data-suggestion="unavailable">
        <span>Suggested change</span>
        {fallback}
        <p className="comment-suggestion-note">
          {empty ? `Deletes these lines. ${SUGGESTION_UNKNOWN}` : SUGGESTION_UNKNOWN}
        </p>
      </div>
    );
  const rows = suggestionDiff(target, lines);
  const unchanged = rows.every((row) => row.kind === 'context');
  return (
    <div className="comment-suggestion" data-suggestion="diff">
      <span>
        Suggested change
        {empty ? <span className="comment-suggestion-detail"> · Deletes these lines</span> : unchanged ? <span className="comment-suggestion-detail"> · Same as the current lines</span> : null}
      </span>
      <pre className="comment-suggestion-diff">
        {rows.map((row, index) => {
          const text = row.text || ' ';
          if (row.kind === 'removed')
            return (
              <del key={index} data-row="removed">
                <span aria-hidden="true">-</span>
                {text}
              </del>
            );
          if (row.kind === 'added')
            return (
              <ins key={index} data-row="added">
                <span aria-hidden="true">+</span>
                {text}
              </ins>
            );
          return (
            <span key={index} data-row="context">
              <span aria-hidden="true"> </span>
              {text}
            </span>
          );
        })}
      </pre>
      {actions && block !== undefined && actions(block)}
    </div>
  );
}
