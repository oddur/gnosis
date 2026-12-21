import test from 'node:test';
import assert from 'node:assert/strict';
import type { Root, RootContent, Element } from 'hast';
import { buildMarkdownReview } from '../lib/markdown-review-engine';
import { isMarkdownFile, type MarkdownReviewRequest } from '../lib/markdown-review';
import { githubMarkdownUrl } from '../lib/github-markdown';
const source = { repo: 'owner/repo', ref: 'head', path: 'docs/guide.md' };
const request = (before: string | null, after: string | null): MarkdownReviewRequest => ({
  before,
  after,
  beforeSource: { ...source, ref: 'base' },
  afterSource: source,
});
const all = (node: Root | RootContent): RootContent[] =>
  node.type === 'element' || node.type === 'root'
    ? [...(node.type === 'root' ? [] : [node]), ...node.children.flatMap(all)]
    : [node];
const text = (node: Root | RootContent): string =>
  all(node)
    .filter((n) => n.type === 'text')
    .map((n) => n.value)
    .join('');
const tags = (node: Root, tag: string) =>
  all(node).filter((n): n is Element => n.type === 'element' && n.tagName === tag);
void test('word edits preserve readable paragraphs and clean final prose', async () => {
  const review = await buildMarkdownReview(
    request('# Retries\n\nRequests retry three times.', '# Retries\n\nRequests retry five times.')
  );
  assert.deepEqual(
    review.blocks.map((b) => b.change),
    ['unchanged', 'changed']
  );
  assert.equal(text(tags(review.blocks[1].tree, 'del')[0]), 'three');
  assert.equal(text(tags(review.blocks[1].tree, 'ins')[0]), 'five');
  assert.equal(text(review.clean), 'RetriesRequests retry five times.');
  assert.deepEqual(review.blocks[1].after, { side: 'after', start: 3, end: 3 });
});
void test('line wrapping is not presented as editorial change', async () => {
  const review = await buildMarkdownReview(
    request('Read these words\non two lines.', 'Read these words on two lines.')
  );
  assert.equal(review.sourceOnly, true);
  assert.equal(review.blocks[0].change, 'unchanged');
});
void test('changed list items and table cells preserve their document structure', async () => {
  const before = '- Keep this\n- Retry three times\n\n| Limit | Value |\n| --- | --- |\n| Retry | 3 |';
  const after = before.replace('three', 'five').replace('| 3 |', '| 5 |');
  const review = await buildMarkdownReview(request(before, after));
  assert.equal(tags(review.blocks[0].tree, 'ul').length, 1);
  assert.equal(tags(review.blocks[0].tree, 'li').length, 2);
  assert.equal(tags(review.blocks[1].tree, 'table').length, 1);
  assert.equal(tags(review.blocks[1].tree, 'del').map(text).join(''), '3');
});
void test('unchanged link text does not conceal a changed destination or reference definition', async () => {
  const review = await buildMarkdownReview(
    request('Read [the guide][ref].\n\n[ref]: old.md', 'Read [the guide][ref].\n\n[ref]: new.md')
  );
  assert.equal(review.blocks[0].change, 'changed');
  assert.match(text(review.blocks[0].tree), /link: old.md → new.md/);
  const links = tags(review.blocks[0].tree, 'a');
  assert.equal(links[0].properties.href, 'https://github.com/owner/repo/blob/base/docs/old.md');
  assert.equal(links[1].properties.href, 'https://github.com/owner/repo/blob/head/docs/new.md');
});
void test('formatting and heading-level changes stay visible', async () => {
  const review = await buildMarkdownReview(
    request('A **strong** point.\n\n## Title', 'A *strong* point.\n\n### Title')
  );
  assert.equal(review.sourceOnly, false);
  assert.equal(tags(review.blocks[0].tree, 'strong')[0].properties['data-md-change'], 'removed');
  assert.equal(tags(review.blocks[0].tree, 'em')[0].properties['data-md-change'], 'added');
  assert.deepEqual(
    review.blocks.slice(1).map((b) => b.change),
    ['removed', 'added']
  );
});
void test('unique moved blocks appear once at the new location', async () => {
  const review = await buildMarkdownReview(request('Alpha.\n\nBravo.\n\nCharlie.', 'Bravo.\n\nAlpha.\n\nCharlie.'));
  assert.equal(review.blocks.filter((b) => b.change === 'moved').length, 1);
  assert.equal(review.blocks.length, 3);
  assert.equal(review.blocks.map((b) => text(b.tree)).join('|'), 'Bravo.|Alpha.|Charlie.');
});
void test('added and deleted documents retain source identity', async () => {
  const added = await buildMarkdownReview(request(null, '# Hello\n\nNew document.'));
  assert.equal(
    added.blocks.every((b) => b.change === 'added' && !b.before && b.after),
    true
  );
  const deleted = await buildMarkdownReview(request('# Hello', null));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.blocks[0].change, 'removed');
  assert.equal(deleted.clean.children.length, 0);
});
void test('unsafe HTML never enters the renderer and image paths use the correct file directory and revision', async () => {
  const review = await buildMarkdownReview(
    request(
      '![Old](../old.png)',
      '<script>alert(1)</script>\n\n<img src="images/new.svg" onerror="alert(1)"><iframe src="https://evil.test"></iframe>\n\n[Bad](javascript:alert(1))'
    )
  );
  assert.equal(tags(review.clean, 'script').length, 0);
  assert.equal(tags(review.clean, 'iframe').length, 0);
  const img = tags(review.clean, 'img')[0];
  assert.equal(img.properties.src, 'https://raw.githubusercontent.com/owner/repo/head/docs/images/new.svg');
  assert.equal(img.properties.onError, undefined);
  assert.equal(tags(review.clean, 'a')[0].properties.href, undefined);
  const oldImg = review.blocks
    .flatMap((b) => tags(b.tree, 'img'))
    .find((n) => String(n.properties.src).includes('old.png'));
  assert.equal(oldImg?.properties.src, 'https://raw.githubusercontent.com/owner/repo/base/old.png');
});
void test('code indentation is substantive and diagram changes remain separate before/after blocks', async () => {
  const before = '```python\nif ready:\n  run()\n```';
  const review = await buildMarkdownReview(request(before, before.replace('  run()', 'run()')));
  assert.equal(review.sourceOnly, false);
  assert.deepEqual(
    review.blocks.map((b) => b.change),
    ['changed']
  );
  assert.equal(tags(review.blocks[0].tree, 'pre').length, 1);
  assert.ok(
    all(review.blocks[0].tree).some((n) => n.type === 'element' && n.properties['data-md-change'] === 'removed')
  );
  const diagrams = await buildMarkdownReview(request('```mermaid\nA --> B\n```', '```mermaid\nA --> C\n```'));
  assert.deepEqual(
    diagrams.blocks.map((b) => b.change),
    ['removed', 'added']
  );
});
void test('preview limits and file recognition leave source as an escape hatch', async () => {
  await assert.rejects(buildMarkdownReview(request(null, 'x'.repeat(500_001))), /too large/);
  assert.equal(isMarkdownFile('docs/README.MD'), true);
  assert.equal(isMarkdownFile('docs/page.mdx'), false);
  assert.equal(isMarkdownFile('script.js'), false);
});
void test('relative paths include encoded file directories; root paths remain repository-relative', () => {
  assert.equal(
    githubMarkdownUrl('./a.png', true, { ...source, path: 'docs/my folder/readme.md' }),
    'https://raw.githubusercontent.com/owner/repo/head/docs/my%20folder/a.png'
  );
  assert.equal(githubMarkdownUrl('/a.png', true, source), 'https://raw.githubusercontent.com/owner/repo/head/a.png');
});

void test('focused previews keep context, heading ancestry and comments; gaps expand without losing changes', async () => {
  const { markdownReviewContext, markdownBlockAt } = await import('../lib/markdown-review-context');
  const before =
    '# Guide\n\nIntroduction.\n\n## Setup\n\nFirst step.\n\nSecond step.\n\nThird step.\n\nFourth step.\n\nFifth step.\n\n## Retries\n\nWait briefly.\n\nTry three times.\n\nLog the result.\n\nArchive the log.\n\nKeep a backup.\n\nFinish.';
  const review = await buildMarkdownReview(request(before, before.replace('three', 'five')));
  const items = markdownReviewContext(review.blocks);
  const shown = items.flatMap((item) => (item.kind === 'block' ? [text(item.block.tree)] : []));
  assert.deepEqual(shown, ['Guide', 'Retries', 'Wait briefly.', 'Try threefive times.', 'Log the result.']);
  assert.equal(items.filter((item) => item.kind === 'gap').length, 2);
  const comment = review.blocks.find((block) => text(block.tree) === 'Third step.');
  assert.ok(comment);
  const withComments = markdownReviewContext(review.blocks, new Set([comment.id]));
  for (const value of ['Setup', 'Second step.', 'Third step.', 'Fourth step.']) {
    assert.ok(withComments.some((item) => item.kind === 'block' && text(item.block.tree) === value));
  }
  assert.equal(markdownBlockAt(review.blocks, comment.after)?.id, comment.id);
  const expanded = markdownReviewContext(review.blocks, new Set(), new Set(review.blocks.map((block) => block.id)));
  assert.equal(expanded.length, review.blocks.length);
  assert.ok(expanded.every((item) => item.kind === 'block'));
});

void test('focused previews preserve whole added, deleted and source-only documents', async () => {
  const { markdownReviewContext } = await import('../lib/markdown-review-context');
  const document = '# Guide\n\nOne.\n\nTwo.\n\nThree.\n\nFour.';
  for (const input of [request(null, document), request(document, null), request(document, document + '\n')]) {
    const review = await buildMarkdownReview(input);
    assert.ok(markdownReviewContext(review.blocks).every((item) => item.kind === 'block'));
  }
});

void test('explanation previews merge overlapping saved sections and retain original coordinates across gaps', async () => {
  const { buildExplanationMarkdown } = await import('../lib/explanation-markdown');
  const hunk = (header: string, content: string) => ({
    filePath: 'docs/guide.md',
    hunkHeader: header,
    content,
    language: 'markdown',
    renderedHtml: '',
  });
  const result = await buildExplanationMarkdown({
    kind: 'explanation',
    fileStatus: 'modified',
    beforeSource: source,
    afterSource: source,
    hunks: [
      hunk('@@ -20,3 +20,3 @@', ' ## Policy\n \n-Retry three times.\n+Retry five times.'),
      hunk('@@ -22,2 +22,2 @@', '-Retry three times.\n+Retry five times.\n Keep the ID.'),
      hunk('@@ -80,1 +82,1 @@', '-Old warning.\n+New warning.'),
    ],
  });
  assert.equal(result.excerpt, true);
  assert.equal(text(result.clean), 'PolicyRetry five times.\nKeep the ID.Between saved sectionsNew warning.');
  const changed = result.blocks.filter((block) => block.change === 'changed');
  assert.equal(changed.length, 2);
  assert.deepEqual(changed[0].before, { side: 'before', start: 22, end: 23 });
  assert.equal(tags(changed[0].tree, 'del')[0].properties['data-md-side'], 'before');
  assert.equal(tags(changed[0].tree, 'del')[0].properties['data-md-start'], 22);
  assert.equal(changed[1].before?.start, 80);
  assert.equal(changed[1].after?.start, 82);
  const { markdownReviewContext } = await import('../lib/markdown-review-context');
  assert.ok(markdownReviewContext(result.blocks).some((item) => item.kind === 'block' && item.block.sourceGap));
});

void test('explanation previews reject contradictory overlapping sections and malformed saved diffs', async () => {
  const { buildExplanationMarkdown } = await import('../lib/explanation-markdown');
  const hunk = {
    filePath: 'README.md',
    hunkHeader: '@@ -1 +1 @@',
    content: '-Before\n+After',
    language: 'markdown',
    renderedHtml: '',
  };
  const request = { kind: 'explanation' as const, beforeSource: source, afterSource: source, hunks: [hunk] };
  await assert.rejects(
    buildExplanationMarkdown({ ...request, hunks: [hunk, { ...hunk, content: '-Different\n+After' }] }),
    /disagree/
  );
  await assert.rejects(
    buildExplanationMarkdown({ ...request, hunks: [{ ...hunk, hunkHeader: 'no coordinates' }] }),
    /cannot be rendered/
  );
  assert.equal(githubMarkdownUrl('./private.md', false, { repo: '', ref: '', path: 'docs/a.md' }), '');
});

void test('code source locations distinguish indented blocks from fences, including nested lists', async () => {
  for (const [before, after, expected] of [
    ['    old\n', '    new\n', 1],
    ['```\nold\n```', '```\nnew\n```', 2],
    ['~~~text\nold\n~~~', '~~~text\nnew\n~~~', 2],
    ['- Example\n\n      old\n', '- Example\n\n      new\n', 3],
    ['- Example\n\n  ```\n  old\n  ```', '- Example\n\n  ```\n  new\n  ```', 4],
    ['    ```\n    old\n    ```', '    ```\n    new\n    ```', 2],
  ] as const) {
    const review = await buildMarkdownReview(request(before, after));
    const changed = review.blocks.flatMap((block) => all(block.tree)).filter(
      (node): node is Element => node.type === 'element' && !!node.properties['data-code-line'] && !!node.properties['data-md-change']
    );
    assert.equal(changed.length, 2);
    assert.deepEqual(changed.map((node) => [node.properties['data-md-side'], node.properties['data-md-start']]), [
      ['before', expected], ['after', expected],
    ]);
  }
});

void test('clearing Markdown previews drops cached data and rejects late results without disrupting a new account request', async () => {
  const { prepareMarkdownReview, peekMarkdownReview, clearMarkdownReviews } = await import('../lib/markdown-review-cache');
  const value = await buildMarkdownReview(request('Before', 'After'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const responses: ((result: typeof value) => void)[] = [];
  const respond = () => {
    const resolve = responses.shift();
    assert.ok(resolve);
    resolve(value);
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    electronAPI: { renderMarkdownReview: () => new Promise<typeof value>((resolve) => responses.push(resolve)) },
  } });
  try {
    const cached = prepareMarkdownReview('cached', request('Before', 'After'));
    respond();
    await cached;
    assert.equal(peekMarkdownReview('cached'), value);
    const old = prepareMarkdownReview('pending', request('Before', 'After'));
    const rejected = assert.rejects(old, /account changed/);
    clearMarkdownReviews();
    assert.equal(peekMarkdownReview('cached'), undefined);
    const next = prepareMarkdownReview('pending', request('Before', 'After'));
    respond();
    await rejected;
    assert.equal(peekMarkdownReview('pending'), undefined);
    assert.equal(prepareMarkdownReview('pending', request('Before', 'After')), next);
    respond();
    assert.equal(await next, value);
    assert.equal(peekMarkdownReview('pending'), value);
  } finally {
    clearMarkdownReviews();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

const wholeSides = (node: Root) =>
  all(node).flatMap((n) =>
    n.type === 'element' && typeof n.properties['data-md-whole'] === 'string'
      ? [`${n.tagName}:${n.properties['data-md-whole']}`]
      : []
  );
const within = (node: Element): Root => ({ type: 'root', children: [node] });
const rewrittenBefore =
  'The worker rejects every job with a stale lease token because the scheduler marks them expired, so the queue retries them (for example `nightly-export`) from the start.';
const rewrittenAfter =
  'The worker accepts jobs with lease tokens it can renew and forwards them to the scheduler, so the queue keeps the original order (for example `nightly-export`) and skips nothing.';

void test('a heavily rewritten list item shows the whole old item, then the whole new one', async () => {
  const before = `- Keep the request ID between attempts.\n- Stop after three attempts.\n- ${rewrittenBefore}\n- Drop the legacy flag.`;
  const after = `- Keep the request ID between attempts.\n- Stop after five attempts.\n- ${rewrittenAfter}`;
  const review = await buildMarkdownReview(request(before, after));
  const tree = review.blocks[0].tree;
  const items = tags(tree, 'li');
  assert.equal(tags(tree, 'ul').length, 1, 'one list');
  // Unchanged, lightly edited (word view), then the old items (rewritten and removed), then the new one.
  assert.deepEqual(
    items.map((li) => [
      li.properties['data-md-whole'] ?? li.properties['data-md-change'] ?? 'plain',
      tags(within(li), 'del').length > 0,
    ]),
    [
      ['plain', false],
      ['plain', true],
      ['before', false],
      ['before', false],
      ['after', false],
    ]
  );
  // Inline code renders inside both whole items, and neither interleaves words.
  for (const li of [items[2], items[4]]) {
    assert.equal(tags(within(li), 'code').length, 1);
    assert.equal(tags(within(li), 'ins').length + tags(within(li), 'del').length, 0);
    assert.equal(tags(within(li), 'span').filter((s) => String(s.properties.className) === 'md-whole-label').length, 1);
  }
  assert.equal(items[2].properties['data-md-change'], 'removed');
  assert.equal(items[2].properties['data-md-side'], 'before');
  assert.equal(items[3].properties['data-md-change'], 'removed');
  assert.equal(items[4].properties['data-md-change'], 'added');
});

void test('a rewritten list shows old items then new items; added items stay added', async () => {
  const rewritten = await buildMarkdownReview(
    request(
      '- Retry transient connection errors quickly.\n- Stop after three failed attempts.',
      '- Cancel pending work when callers disconnect.\n- Report exhausted budgets to the dashboard.'
    )
  );
  assert.deepEqual(wholeSides(rewritten.blocks[0].tree), ['li:before', 'li:before', 'li:after', 'li:after']);
  assert.deepEqual(
    tags(rewritten.blocks[0].tree, 'span').map((s) => String(s.properties.className)),
    ['md-whole-label', 'md-whole-label,md-whole-label-repeat', 'md-whole-label', 'md-whole-label,md-whole-label-repeat']
  );
  const added = await buildMarkdownReview(request('- One item.', '- One item.\n- A new item with several words.'));
  assert.deepEqual(wholeSides(added.blocks[0].tree), []);
  assert.deepEqual(
    tags(added.blocks[0].tree, 'li').map((li) => li.properties['data-md-change'] ?? 'plain'),
    ['plain', 'added']
  );
});

void test('paragraphs, headings and table rows switch by the threshold; the style choice overrides it', async () => {
  const light = await buildMarkdownReview(
    request('Requests retry three times before failing.', 'Requests retry five times before failing.')
  );
  assert.deepEqual(wholeSides(light.blocks[0].tree), []);
  assert.equal(tags(light.blocks[0].tree, 'del').length, 1);
  const heavy = await buildMarkdownReview(request(rewrittenBefore, rewrittenAfter));
  assert.deepEqual(wholeSides(heavy.blocks[0].tree), ['p:before', 'p:after']);
  assert.equal(heavy.blocks[0].change, 'changed');
  const heading = await buildMarkdownReview(request('## Retry policy', '## Backoff and cancellation rules'));
  assert.deepEqual(wholeSides(heading.blocks[0].tree), ['h2:before', 'h2:after']);
  const table = await buildMarkdownReview(
    request(
      '| A | B |\n| - | - |\n| Retry the request quickly | 3 |',
      '| A | B |\n| - | - |\n| Cancel all pending work now | 3 |'
    )
  );
  assert.deepEqual(wholeSides(table.blocks[0].tree), ['tr:before', 'tr:after']);
  // A row's label sits in its first cell, so the table stays valid.
  assert.ok(
    tags(table.blocks[0].tree, 'tr').every((tr) =>
      tr.children.every((c) => c.type === 'element' && /^t[hd]$/.test(c.tagName))
    )
  );
  const words = await buildMarkdownReview({ ...request(rewrittenBefore, rewrittenAfter), diffStyle: 'words' });
  assert.deepEqual(wholeSides(words.blocks[0].tree), []);
  const blocks = await buildMarkdownReview({
    ...request('Requests retry three times.', 'Requests retry five times.'),
    diffStyle: 'blocks',
  });
  assert.deepEqual(wholeSides(blocks.blocks[0].tree), ['p:before', 'p:after']);
});

void test('a rewritten list item keeps its nested list compared item by item', async () => {
  const review = await buildMarkdownReview(
    request(
      `- ${rewrittenBefore}\n  - Nested stays.\n  - Nested three.`,
      `- ${rewrittenAfter}\n  - Nested stays.\n  - Nested five.`
    )
  );
  const tree = review.blocks[0].tree;
  assert.deepEqual(wholeSides(tree), ['div:before', 'div:after']);
  const nested = tags(tree, 'ul')[1];
  assert.ok(nested);
  assert.equal(tags(within(nested), 'del').length, 1);
});

void test('explanation excerpts render heavy rewrites the same way as Changes', async () => {
  const { buildExplanationMarkdown } = await import('../lib/explanation-markdown');
  const excerpt = (diffStyle?: 'words') =>
    buildExplanationMarkdown({
      kind: 'explanation',
      fileStatus: 'modified',
      beforeSource: source,
      afterSource: source,
      diffStyle,
      hunks: [
        {
          filePath: 'docs/guide.md',
          hunkHeader: '@@ -3,2 +3,2 @@',
          content: ` - Keep the request ID.\n-- ${rewrittenBefore}\n+- ${rewrittenAfter}`,
          language: 'markdown',
          renderedHtml: '',
        },
      ],
    });
  const changes = await buildMarkdownReview(
    request(`- Keep the request ID.\n- ${rewrittenBefore}`, `- Keep the request ID.\n- ${rewrittenAfter}`)
  );
  assert.deepEqual(changes.blocks.flatMap((b) => wholeSides(b.tree)), ['li:before', 'li:after']);
  assert.deepEqual((await excerpt()).blocks.flatMap((b) => wholeSides(b.tree)), ['li:before', 'li:after']);
  assert.deepEqual((await excerpt('words')).blocks.flatMap((b) => wholeSides(b.tree)), []);
});

void test('whole items in an ordered list keep their own numbers, and later items keep theirs', async () => {
  const review = await buildMarkdownReview(
    request(
      `3. Open the connection.\n4. ${rewrittenBefore}\n5. Close the connection.`,
      `3. Open the connection.\n4. ${rewrittenAfter}\n5. Close the connection.`
    )
  );
  const items = tags(review.blocks[0].tree, 'li');
  assert.deepEqual(
    items.map((li) => [li.properties['data-md-whole'] ?? 'plain', li.properties.value]),
    [
      ['plain', '3'],
      ['before', '4'],
      ['after', '4'],
      ['plain', '5'],
    ]
  );
  // A group: two rewritten items, then one removed, all numbered from the old list; the new ones from the new list.
  const group = await buildMarkdownReview(
    request(
      '1. Retry transient connection errors quickly.\n2. Stop after three failed attempts.\n3. Drop the legacy flag now.\n4. Keep it.',
      '1. Cancel pending work when callers disconnect.\n2. Report exhausted budgets to the dashboard.\n3. Keep it.'
    )
  );
  assert.deepEqual(
    tags(group.blocks[0].tree, 'li').map((li) => `${String(li.properties['data-md-whole'] ?? 'plain')}:${String(li.properties.value)}`),
    ['before:1', 'before:2', 'before:3', 'after:1', 'after:2', 'plain:3']
  );
  // Unordered lists need no numbers.
  const bullets = await buildMarkdownReview(request(`- ${rewrittenBefore}`, `- ${rewrittenAfter}`));
  assert.ok(tags(bullets.blocks[0].tree, 'li').every((li) => li.properties.value === undefined));
});

void test('the old copy of a whole heading drops its anchor id, so ids stay unique', async () => {
  const review = await buildMarkdownReview(request('## Retry policy', '## Backoff and cancellation rules'));
  const [old, next] = tags(review.blocks[0].tree, 'h2');
  assert.equal(old.properties['data-md-whole'], 'before');
  assert.equal(old.properties.id, undefined);
  assert.match(String(next.properties.id), /backoff-and-cancellation-rules$/);
  const ids = all(review.blocks[0].tree).flatMap((n) => (n.type === 'element' && n.properties.id ? [n.properties.id] : []));
  assert.equal(new Set(ids).size, ids.length);
});

void test('a whole task-list item keeps its checkbox first, then the label', async () => {
  const review = await buildMarkdownReview(
    request(`- [ ] ${rewrittenBefore}`, `- [x] ${rewrittenAfter}`)
  );
  const items = tags(review.blocks[0].tree, 'li');
  assert.deepEqual(wholeSides(review.blocks[0].tree), ['li:before', 'li:after']);
  for (const li of items) {
    const [first, second] = li.children;
    assert.equal(first.type === 'element' && first.tagName, 'input');
    assert.equal(second.type === 'element' && String(second.properties.className), 'md-whole-label');
  }
});

void test('whole blocks get no gap between the old and new block meant for inline word changes', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../src/globals.css', import.meta.url), 'utf8');
  const rule = css.split('\n').find((line) => line.includes('[data-md-change=removed]') && line.includes('+[data-md-change=added]'));
  assert.ok(rule);
  assert.match(rule, /\[data-md-change=removed\]:not\(\[data-md-whole\]\)\+\[data-md-change=added\]:not\(\[data-md-whole\]\)/);
});
