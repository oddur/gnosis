import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Bot, ChevronDown, ChevronRight } from 'lucide-react';
import type { SymbolNote } from '../lib/symbol-notes';

/** Notes the reader collapsed this session, by content key: a slice that draws again keeps them collapsed. */
const collapsed = new Set<string>();

/** Inline Markdown only: code names in backticks, emphasis. */
function Inline({ text }: { text: string }) {
  return (
    <ReactMarkdown allowedElements={['code', 'strong', 'em']} unwrapDisallowed skipHtml>
      {text}
    </ReactMarkdown>
  );
}

/**
 * A symbol's note (lib/symbol-notes.ts), right above the symbol in Explanation diffs and Changes alike (ChangesDiff
 * places it): what it does and, for an edited symbol, what changed. AI written, so it carries the Bot icon, on the
 * same quiet blue as other explanation notes. The reader can collapse it to one line naming the symbol.
 */
export function SymbolNoteView({ note }: { note: SymbolNote }) {
  const [open, setOpen] = useState(() => !collapsed.has(note.key));
  const toggle = () => {
    if (open) collapsed.add(note.key);
    else collapsed.delete(note.key);
    setOpen(!open);
  };
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <aside
      className="diff-symbol-note"
      aria-label={`Note on ${note.name}`}
      data-symbol-note={note.key}
      data-symbol-note-at={`${note.side === 'before' ? 'old' : 'new'}:${note.start}`}
      data-open={open || undefined}
    >
      <button
        type="button"
        className="diff-symbol-note-toggle"
        aria-expanded={open}
        title={open ? 'Collapse this note' : 'Expand this note'}
        onClick={toggle}
      >
        <Bot size={13} strokeWidth={2} aria-hidden="true" />
        <code className="diff-symbol-note-name">{note.name.slice(note.name.lastIndexOf('.') + 1)}</code>
        <Chevron size={13} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && note.does && (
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
      )}
    </aside>
  );
}
