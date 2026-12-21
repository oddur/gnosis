import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CODE_THEMES } from '../lib/constants';
import { applyCodeTheme, codeThemeShell } from '../lib/highlight';
import type { DiffHunk, ReviewGuide } from '../lib/types';

function hunk(index: number, renderedHtml = ''): DiffHunk {
  return {
    filePath: `src/file-${index}.ts`,
    hunkHeader: '@@ -1,2 +1,2 @@',
    content: `-const a${index} = 1;\n+const a${index} = 2;\n context();`,
    language: 'typescript',
    renderedHtml,
  };
}

/** A large synthetic review: 40 topics of 50 hunks. */
function largeReview(renderedHtml = ''): ReviewGuide {
  const slides = Array.from({ length: 40 }, (_, s) => ({ diffHunks: Array.from({ length: 50 }, (_, h) => hunk(s * 50 + h, renderedHtml)) }));
  return { slides } as unknown as ReviewGuide;
}

const preOf = (html: string) => /<pre\b[^>]*>/.exec(html)?.[0] ?? '';
const attr = (pre: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(pre)?.[1];

void test('loading a review renders the code theme once, not once per hunk', async () => {
  const review = largeReview('<pre class="shiki github-dark" style="background-color:#24292e"><code>old full render</code></pre>');
  const calls: string[] = [];
  await applyCodeTheme(review, 'github-light', (theme) => {
    calls.push(theme);
    return Promise.resolve(`<pre class="shiki ${theme}"><code></code></pre>`);
  });
  assert.deepEqual(calls, ['github-light']);
  for (const slide of review.slides)
    for (const h of slide.diffHunks) assert.equal(h.renderedHtml, '<pre class="shiki github-light"><code></code></pre>');
});

void test('a theme that cannot be rendered leaves the hunks as they were', async () => {
  const review = largeReview('<pre class="shiki aurora-x"><code></code></pre>');
  const warn = console.warn;
  console.warn = () => {};
  try {
    await applyCodeTheme(review, 'aurora-x', () => Promise.reject(new Error('no wasm')));
  } finally {
    console.warn = warn;
  }
  for (const slide of review.slides) for (const h of slide.diffHunks) assert.equal(h.renderedHtml, '<pre class="shiki aurora-x"><code></code></pre>');
});

for (const { id: theme } of CODE_THEMES) {
  void test(`${theme}: the shell's <pre> names the theme readers take`, async () => {
    const shell = await codeThemeShell(theme);
    assert.equal(await codeThemeShell(theme), shell, 'one render per theme');
    const pre = preOf(shell);
    // What reviewDiffTheme reads (components/shared-diff-utils.tsx extractShikiStyles): the theme id in the class.
    assert.ok(attr(pre, 'class')?.split(' ').includes(theme));
    assert.ok(attr(pre, 'style')?.includes('background-color'), 'the theme background is there');
  });
}

void test('main imports no per-hunk highlighter', () => {
  const main = readFileSync('src/main.ts', 'utf8');
  assert.doesNotMatch(main, /import[^;]*\b(renderDiffHunk|reRenderAllHunks)\b[^;]*from '\.\.\/lib\/highlight'/);
});
