import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { InLinkText, SymbolCode, SymbolKindTitles, SymbolLinkContext, type SymbolLinkScope } from '../components/SymbolLink';
import { Markdown } from '../components/Markdown';
import { LUCIDE } from '../components/symbol-kind-glyphs';
import { treeSymbolKind } from '../lib/tree-symbols';
import type { DefinitionKind } from '../lib/syntax-scope';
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

void test("a link to a symbol of a known kind starts its code with the kind's glyph, the tree's own, and names the kind", () => {
  const kinds: Record<string, string> = { DeveloperPlayers: 'struct', flush: 'method', Store: 'class', Mode: 'enum', Reader: 'trait', Id: 'type', api: 'module', speed: 'property', load: 'function' };
  const scoped: SymbolLinkScope = {
    resolver: { signature: 'k', resolve: (text) => (text in kinds ? { ...target, name: text, kind: kinds[text] as SymbolLinkTarget['kind'] } : undefined) },
    open: () => {},
  };
  const draw = (text: string) => renderToStaticMarkup(<SymbolLinkContext.Provider value={scoped}><SymbolCode text={text}>{text}</SymbolCode></SymbolLinkContext.Provider>);
  const struct = draw('DeveloperPlayers');
  // The link's name and tooltip say the kind.
  assert.match(struct, /aria-label="[^"]*\bstruct DeveloperPlayers\b[^"]*" title="[^"]*\bstruct DeveloperPlayers\b/);
  // Inside the code, before the name, hidden from assistive tech and with no text: a copy is the name alone.
  assert.match(struct, /<code><span class="symbol-kind-icon" data-symbol-kind="struct" aria-hidden="true" style="[^"]*mask-image:url\(&quot;data:image\/svg\+xml,[^"]+&quot;\)[^"]*"><\/span>DeveloperPlayers<\/code>/);
  // The glyph is the tree's for that kind (lib/tree-symbols.ts `treeSymbolKind`, components/symbol-kind-glyphs.ts).
  for (const [name, kind] of Object.entries(kinds)) {
    const mask = /mask-image:url\(&quot;data:image\/svg\+xml,([^&]+)&quot;\)/.exec(draw(name))?.[1];
    assert.ok(mask && decodeURIComponent(mask).includes(LUCIDE[treeSymbolKind(kind as DefinitionKind)]), `${name}: the ${kind} glyph`);
  }
  assert.match(draw('flush'), /aria-label="[^"]*\bfunction flush\b/);
  assert.match(draw('Id'), /aria-label="[^"]*\btype Id\b/);
});

void test('fail closed: no glyph without a resolved symbol of a known kind', () => {
  const scoped = (kind: unknown): SymbolLinkScope => ({ resolver: { signature: 'k', resolve: (text) => (text === 'flush' ? ({ ...target, kind } as SymbolLinkTarget) : undefined) }, open: () => {} });
  const draw = (kind: unknown, node: React.ReactNode) => renderToStaticMarkup(<SymbolLinkContext.Provider value={scoped(kind)}>{node}</SymbolLinkContext.Provider>);
  // No kind, or one the app does not know: the link as before, its name without a kind.
  for (const kind of [undefined, 'constant', 'toString', 'constructor', 7]) {
    const html = draw(kind, <SymbolCode text="flush">flush</SymbolCode>);
    assert.doesNotMatch(html, /symbol-kind-icon/, String(kind));
    assert.match(html, /aria-label="[^"]*\bto flush\b/);
  }
  // An unresolved name and a plain span stay exactly as they were.
  assert.equal(draw('struct', <SymbolCode text="other">other</SymbolCode>), '<code>other</code>');
  assert.equal(draw('struct', <SymbolCode text={undefined}>{'a\nb'}</SymbolCode>), '<code>a\nb</code>');
  // Outside a link scope, nothing resolves and nothing shows.
  assert.equal(renderToStaticMarkup(<SymbolCode text="flush">flush</SymbolCode>), '<code>flush</code>');
  // In a Markdown link's text: code, with a glyph only when the link says its kind.
  assert.equal(draw('struct', <InLinkText><SymbolCode text="flush">flush</SymbolCode></InLinkText>), '<code>flush</code>');
  assert.match(draw(undefined, <InLinkText kind="enum"><SymbolCode text="Mode">Mode</SymbolCode></InLinkText>), /^<code><span class="symbol-kind-icon" data-symbol-kind="enum"/);
});

void test("an exported symbol link's title names its kind only on a page that reads link titles so", (t) => {
  // Markdown counts its renders on `window` (lib/render-count.ts): a bare one for this render.
  const scope = globalThis as { window?: object };
  const had = 'window' in scope;
  scope.window ??= {};
  t.after(() => {
    if (!had) delete scope.window;
  });
  // A kind title on a link that is not one of the page's symbol targets (a writer's own link) is not a kind either.
  const md =
    '[`DeveloperPlayers`](#s=1&line=R3&path=a.rs "symbol-kind:struct") and [`x`](#s=1 "symbol-kind:constant") and [`y`](https://x "a title") and [`z`](https://x "symbol-kind:struct") and `plain`';
  const isTarget = (href: string) => href.startsWith('#s=');
  const exported = renderToStaticMarkup(<SymbolKindTitles.Provider value={isTarget}><Markdown>{md}</Markdown></SymbolKindTitles.Provider>);
  assert.match(exported, /<a href="#s=1&amp;line=R3&amp;path=a.rs" rel="noopener noreferrer" title="struct DeveloperPlayers" [^>]*><code[^>]*><span class="symbol-kind-icon" data-symbol-kind="struct"[^>]*><\/span>DeveloperPlayers<\/code><\/a>/);
  // An unknown kind, any other title, and a plain span: no glyph, no title.
  assert.equal(exported.match(/symbol-kind-icon/g)?.length, 1);
  assert.doesNotMatch(exported, /title="a title"|title="symbol-kind/);
  // In the app, prose a writer chose: a title is never a kind.
  assert.doesNotMatch(renderToStaticMarkup(<Markdown>{md}</Markdown>), /symbol-kind-icon|title=/);
});
