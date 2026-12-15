import { BookOpen } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import type { InlineExplanation } from '../lib/types';
import { SymbolCode, inlineCodeText } from './SymbolLink';

/** Inline code naming a changed symbol is a link, as in the rest of review text (components/SymbolLink.tsx). */
const components: Components = {
  code: ({ className, children }) => (
    <SymbolCode text={inlineCodeText(children, className)} className={className}>
      {children}
    </SymbolCode>
  ),
};

export function InlineCodeExplanation({ explanation }: { explanation: InlineExplanation }) {
  return (
    <aside className="inline-code-explanation" aria-label="Code explanation">
      <BookOpen size={15} aria-hidden="true" />
      <div>
        <ReactMarkdown allowedElements={['p', 'code', 'strong', 'em']} unwrapDisallowed skipHtml components={components}>
          {explanation.text}
        </ReactMarkdown>
      </div>
    </aside>
  );
}
