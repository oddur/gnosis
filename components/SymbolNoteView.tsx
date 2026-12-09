import ReactMarkdown, { type Components } from 'react-markdown';
import type { SymbolNote } from '../lib/symbol-notes';
import { SymbolCode, inlineCodeText } from './SymbolLink';

/** A name in backticks that a changed symbol has is a link, as in the rest of review text (components/SymbolLink.tsx). */
const components: Components = {
  code: ({ className, children }) => (
    <SymbolCode text={inlineCodeText(children, className)} className={className}>
      {children}
    </SymbolCode>
  ),
};

/** Inline Markdown only: code names in backticks, emphasis. */
function Inline({ text }: { text: string }) {
  return (
    <ReactMarkdown allowedElements={['code', 'strong', 'em']} unwrapDisallowed skipHtml components={components}>
      {text}
    </ReactMarkdown>
  );
}

/**
 * A symbol's note (lib/symbol-notes.ts), right above the symbol in Explanation diffs and Changes alike (ChangesDiff
 * places it): what it does and, for an edited symbol, what changed. Only the text, on the same quiet blue as other
 * explanation notes; the Inline explanations toggle hides every note at once.
 */
export function SymbolNoteView({ note }: { note: SymbolNote }) {
  if (!note.does) return null;
  return (
    <aside
      className="diff-symbol-note"
      aria-label={`Note on ${note.name}`}
      data-symbol-note={note.key}
      data-symbol-note-at={`${note.side === 'before' ? 'old' : 'new'}:${note.start}`}
    >
      <div className="diff-symbol-note-body">
        <p>
          <Inline text={note.does} />
        </p>
        {note.changed && (
          <p>
            <span className="diff-symbol-note-label">{note.change === 'deleted' ? 'Removed:' : 'Changed:'}</span>{' '}
            <Inline text={note.changed} />
          </p>
        )}
      </div>
    </aside>
  );
}
