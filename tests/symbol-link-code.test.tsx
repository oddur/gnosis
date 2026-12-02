import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { InLinkText, SymbolCode, SymbolLinkContext, type SymbolLinkScope } from '../components/SymbolLink';
import { InlineCodeExplanation } from '../components/InlineCodeExplanation';
import { SymbolNoteView } from '../components/SymbolNoteView';
import type { SymbolLinkTarget } from '../lib/symbol-links';
import fs from 'node:fs';
import path from 'node:path';

/** An inline code span as components/SymbolLink.tsx draws it: a link to its symbol, never inside a Markdown link. */

const target: SymbolLinkTarget = { key: 'src/store.ts', url: 'u', path: 'src/store.ts', headSha: 'h', id: 'function:flush', name: 'flush', side: 'after', start: 1, end: 3 };
const scope: SymbolLinkScope = { resolver: { signature: 's', resolve: (text) => (text === 'flush' ? target : undefined) }, open: () => {} };
const render = (node: React.ReactNode) => renderToStaticMarkup(<SymbolLinkContext.Provider value={scope}>{node}</SymbolLinkContext.Provider>);

void test('a span that resolves is a button named for its symbol; one that does not is plain code', () => {
  const linked = render(<SymbolCode text="flush">flush</SymbolCode>);
  assert.match(linked, /^<button type="button" class="symbol-link" aria-label="Go to flush in src\/store.ts"/);
  assert.equal(render(<SymbolCode text="other">other</SymbolCode>), '<code>other</code>');
});

void test("inline code in a Markdown link's text stays code: the click is the link's", () => {
  const html = render(
    <a href="https://example.com">
      <InLinkText>
        see <SymbolCode text="flush">flush</SymbolCode>
      </InLinkText>
    </a>
  );
  assert.equal(html, '<a href="https://example.com">see <code>flush</code></a>');
});

void test('an inline explanation in a diff links the names it writes in code, as review text does', () => {
  const html = render(<InlineCodeExplanation explanation={{ side: 'RIGHT', line: 3, text: 'Calls `flush` once, not `other`.' } as never} />);
  assert.match(html, /<button type="button" class="symbol-link" aria-label="Go to flush in src\/store.ts"/);
  assert.match(html, /<code>other<\/code>/);
});

void test('every Markdown renderer of review text renders inline code through SymbolCode', () => {
  // A renderer with its own `code` component, or none, would show changed names as plain code (#650: inline
  // explanations). Each file that renders Markdown itself must route inline code through SymbolCode.
  const roots = ['components', 'src'];
  const files = roots.flatMap((root) =>
    fs
      .readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx$/.test(name))
      // Windows lists `components\\Markdown.tsx`: compare in one form.
      .map((name) => path.join(root, name).split(path.sep).join('/'))
  );
  const renderers = files.filter((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return /import ReactMarkdown\b|from '@pierre\/words\/react'/.test(text);
  });
  assert.deepEqual(
    renderers.sort(),
    [
      'components/ChatMarkdown.tsx',
      'components/CommentMarkdown.tsx',
      'components/InlineCodeExplanation.tsx',
      'components/Markdown.tsx',
      'components/SymbolNoteView.tsx',
    ],
    'A new Markdown renderer: add it here once its inline code goes through SymbolCode'
  );
  for (const file of renderers) assert.match(fs.readFileSync(file, 'utf8'), /<SymbolCode\b/, `${file} renders inline code through SymbolCode`);
});

void test('a per-symbol note links the names it writes in code', () => {
  const note = { key: 'k', name: 'Store.load', side: 'after', start: 1, does: 'Calls `flush` first.', changed: 'Now skips `other`.', change: 'modified' };
  const html = render(<SymbolNoteView note={note as never} />);
  assert.match(html, /<button type="button" class="symbol-link" aria-label="Go to flush in src\/store.ts"/);
  assert.match(html, /<code>other<\/code>/);
});
