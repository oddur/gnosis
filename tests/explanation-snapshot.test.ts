import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import {
  exportFileName,
  exportPrivacyWarnings,
  formatReaderFragment,
  parseReaderFragment,
  snapshotBytes,
  validateExplanationSnapshot,
  type ExplanationSnapshot,
} from '../lib/explanation-snapshot';
import {
  CODE_LEFT_OUT,
  buildExplanationSnapshot,
  resolveExcerptFences,
  sectionDiffInputs,
  shownIn,
  splitDiffHtml,
  type SnapshotDiffInput,
  type SnapshotRenderers,
} from '../lib/explanation-snapshot-build';
import { registerExplanationExport } from '../src/explanation-export';
import type { Slide } from '../lib/types';
import { explanationExportHtml, inlineScripts, readerTemplate, scriptJson, SNAPSHOT_SLOT } from '../lib/explanation-export-html';
import { SVG_ILLUSTRATION_SCRIPT } from '../lib/svg-illustration-document';
import { createSnapshotSanitizer } from '../lib/snapshot-sanitize';
import { showHiddenCharacters } from '../lib/visible-characters';
import { groupSlideHunks } from '../lib/slide-file-groups';
import { rangeBlockHunks, sliceOwners } from '../lib/explanation-ranges';
import { reviewGapHunks } from '../lib/review-gap-hunks';
import { reviewFileStatus } from '../lib/review-diff';
import { BIDI, CODE_MARKER, PRIVATE_VALUES, SCRIPT_BREAKER, exportFixtureReview } from './fixtures/explanation-export';

const NOW = new Date('2026-11-20T12:00:00Z');
const defined = <T>(value: T | undefined | null): T => {
  assert.ok(value != null);
  return value;
};
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Renderers that record what they were asked for: no Mermaid, no highlighter, no model. */
function fakeRenderers() {
  const diffs: SnapshotDiffInput[] = [];
  const mermaid: { source: string; dark: boolean }[] = [];
  const renderers: SnapshotRenderers = {
    mermaid: (source, dark) => {
      mermaid.push({ source, dark });
      return Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"><g class="node"></g></svg>`);
    },
    theme: () => 'gnosis-github-dark',
    diff: (file) => {
      diffs.push(file);
      return Promise.resolve(
        file.hunks.map(
          (hunk) =>
            `<svg data-icon-sprite aria-hidden="true"></svg><style data-core-css="">.core{}</style><pre data-diff=""><code>${hunk.rows
              .map((row) => `<div data-line-type="${row.type}">${escape(row.text)}</div>`)
              .join('')}</code></pre>`
        )
      );
    },
  };
  return { renderers, diffs, mermaid };
}

async function build(code: 'diffs' | 'none') {
  const fake = fakeRenderers();
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code, gnosisVersion: '0.43.0', now: NOW }, fake.renderers);
  return { snapshot, ...fake };
}

void test('a snapshot holds what the Explanation tab shows, and nothing it does not', async () => {
  const { snapshot, mermaid } = await build('diffs');
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.meta.scope, 'stack');
  assert.equal(snapshot.meta.repo, 'klang/engine');
  assert.deepEqual(snapshot.meta.prs.map((pr) => pr.number), [120, 121]);
  assert.equal(snapshot.meta.exportedAt, NOW.toISOString());
  assert.equal(snapshot.sections.length, 3);
  // The overview's two diagrams, drawn for both themes; architecture first.
  assert.deepEqual(snapshot.overview?.diagrams.map((d) => d.id), ['overview-arch', 'overview-seq']);
  for (const diagram of defined(snapshot.overview).diagrams) {
    assert.match(diagram.mermaid?.svg.light ?? '', /data-theme="light"/);
    assert.match(diagram.mermaid?.svg.dark ?? '', /data-theme="dark"/);
  }
  assert.ok(mermaid.some((call) => call.dark) && mermaid.some((call) => !call.dark));
  // Section 2: the failed diagram, the placeholder being drawn and the On request intents are not there.
  assert.deepEqual(snapshot.sections[1].diagrams.map((d) => d.id), ['t2-wide']);
  // A wide architecture diagram also carries its top-to-bottom drawing.
  assert.ok(snapshot.sections[1].diagrams[0].mermaid?.svg.topToBottom);
  // Section 3: the illustration already generated, kept for its sandboxed frame.
  assert.equal(snapshot.sections[2].diagrams[0].kind, 'illustration');
  assert.ok(snapshot.sections[2].diagrams[0].illustration);
  // What to check, the focus split as the tab splits it, and the excerpt resolved to plain lines.
  assert.deepEqual(snapshot.sections[0].checks, ['Does cancellation release the slot before the next producer waits?']);
  assert.deepEqual(snapshot.sections[1].checks, ['Check that a slow dispatch only shrinks the next batch.']);
  assert.match(snapshot.sections[0].narrative, /```diff\n@@ /);
  assert.doesNotMatch(snapshot.sections[0].narrative, /```excerpt/);
  assert.equal(snapshot.terms?.slot.name, 'Queue slot');
  // Pierre's sheets and sprite are kept once, not in every hunk.
  assert.deepEqual(snapshot.codeTheme?.styles, ['.core{}']);
  assert.doesNotMatch(snapshot.sections[0].files[0].hunks[0].html, /<style|data-icon-sprite/);
  // Paths are the repository's, without the stack member's prefix.
  assert.equal(snapshot.sections[0].files[0].path, 'src/command-queue.ts');
  // Never: chat, notes, drafts, review decisions, viewed state, the description, context the writers read.
  const json = JSON.stringify(snapshot);
  for (const absent of ['explainerContext', 'contextSnippets', 'inlineExplanations', 'prDescription', 'riskRationale', 'diagramPlan', 'viewed', 'draft'])
    assert.ok(!json.includes(absent), `${absent} is not in a snapshot`);
  assert.equal(validateExplanationSnapshot(JSON.parse(json)).ok, true);
});

void test('with "No code", no diff or code text is anywhere in the snapshot', async () => {
  const { snapshot, diffs } = await build('none');
  assert.equal(diffs.length, 0, 'nothing is highlighted');
  const json = JSON.stringify(snapshot);
  assert.ok(!json.includes(CODE_MARKER), 'no hunk text');
  for (const line of ['queue.acquire', 'worker.run(command)', 'slot = await']) assert.ok(!json.includes(line), `no code line: ${line}`);
  assert.ok(!json.includes('```diff') && !json.includes('```excerpt'), 'no excerpts in the prose');
  // No click-to-code target, from a diagram link, an illustration frame or a map's evidence.
  assert.ok(!json.includes('"links"'), 'no diagram links');
  assert.ok(!json.includes('"evidence"'), 'no evidence');
  assert.ok(!json.includes('startLine'), 'no line targets');
  assert.ok(!json.includes('command-queue.ts'), 'no file targets');
  assert.ok(snapshot.sections.every((section) => section.files.length === 0));
  assert.equal(snapshot.codeTheme, undefined);
  // The validator holds a file to the same rule: a "none" snapshot with files is rejected.
  const forged = structuredClone(snapshot);
  forged.sections[0].files = [{ path: 'a.ts', additions: 1, deletions: 0, hunks: [{ oldStart: 1, newStart: 1, oldLines: 0, newLines: 1, html: 'x' }] }];
  assert.equal(validateExplanationSnapshot(forged).ok, false);
  // And drops links a forged "none" snapshot carries.
  const linked = structuredClone(snapshot) as unknown as { overview: { diagrams: Record<string, unknown>[] } };
  linked.overview.diagrams[0].links = [{ node: 'D', filePath: 'a.ts', startLine: 1 }];
  const read = validateExplanationSnapshot(linked);
  assert.ok(read.ok && !read.snapshot.overview?.diagrams[0].links);
});

void test('the exported diff shows the lines the Explanation section shows (Changes/Explanation parity)', async () => {
  const review = exportFixtureReview();
  const { snapshot, diffs } = await build('diffs');
  // The app's own pipeline: SlideView's file blocks and ranges, then ReviewDiff's hunks for ChangesDiff.
  const slide = review.slides[0];
  const owners = sliceOwners(review.slides);
  const expected = groupSlideHunks(slide.diffHunks).map((group) => {
    const ranged = rangeBlockHunks(group.hunks, { context: 3, owners, section: 1 });
    const status = reviewFileStatus(review.changedFiles?.find((file) => file.filename === group.filePath)?.status, ranged.hunks);
    const pins = (slide.reviewChecks ?? []).filter((c) => c.filePath === group.filePath && c.startLine != null).map((c) => ({ line: c.startLine as number }));
    return reviewGapHunks(ranged.hunks, { status, context: 3, pins }).hunks;
  });
  const lines = (hunks: { oldStart: number; newStart: number; rows: { type: string }[] }[]) =>
    hunks.flatMap((hunk) => {
      let old = hunk.oldStart,
        next = hunk.newStart;
      return hunk.rows.map((row) => `${row.type}${row.type === '+' ? '' : old++}:${row.type === '-' ? '' : next++}`);
    });
  assert.deepEqual(diffs.map((file) => lines(file.hunks)), expected.map(lines));
  // The file's two hunks are apart: the reader shows the unchanged lines between them as a gap.
  const [first, second] = snapshot.sections[0].files[0].hunks;
  assert.ok(second.newStart > first.newStart + first.newLines, 'a gap between the hunks');
  assert.deepEqual(sectionDiffInputs(review, slide, 1, () => 't').map((file) => lines(file.hunks)), expected.map(lines));
});

void test('hidden characters show as markers in code and prose', async () => {
  assert.equal(showHiddenCharacters(`a${BIDI}b\u200bc`), 'a[U+202E]b[U+200B]c');
  assert.equal(showHiddenCharacters('tab\tand\nnewline'), 'tab\tand\nnewline');
  const { diffs } = await build('diffs');
  const text = diffs.flatMap((file) => file.hunks.flatMap((hunk) => hunk.rows.map((row) => row.text))).join('\n');
  assert.ok(text.includes('[U+202E]') && !text.includes(BIDI), 'the code is highlighted with the marker');
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window as unknown as Parameters<typeof createSnapshotSanitizer>[0]);
  assert.equal(sanitizer.diff(`<span>x${BIDI}y</span>`), '<span>x[U+202E]y</span>');
});

void test('a snapshot never holds local paths, remote URLs or account data', async () => {
  for (const code of ['diffs', 'none'] as const) {
    const json = JSON.stringify((await build(code)).snapshot);
    for (const value of PRIVATE_VALUES) assert.ok(!json.includes(value), `${code}: ${value} is not in the snapshot`);
    assert.ok(!/\/Users\/|\/home\/|[A-Z]:\\\\/.test(json), `${code}: no home directories`);
    // Links are the PRs' pages; SVG namespaces are the only other URLs.
    for (const url of json.match(/https?:\/\/[^"\s\\]+/g) ?? [])
      if (!url.startsWith('http://www.w3.org/')) assert.match(url, /^https:\/\/github\.com\/klang\/engine\/pull\/\d+$/);
  }
  // A forged snapshot with a remote URL, credentials, or a local path for a PR is rejected.
  const { snapshot } = await build('none');
  for (const url of ['https://token@github.com/klang/engine/pull/1', 'git@github.com:klang/engine.git', 'file:///Users/x/pr', 'https://github.com/klang/engine/pull/1?token=x']) {
    const forged = structuredClone(snapshot);
    forged.meta.prs[0].url = url;
    assert.equal(validateExplanationSnapshot(forged).ok, false, url);
  }
  const forged = structuredClone(snapshot);
  forged.meta.repo = '/Users/x/engine';
  assert.equal(validateExplanationSnapshot(forged).ok, false);
});

void test('the validator drops unknown fields and rejects malformed data', async () => {
  const { snapshot } = await build('diffs');
  const extra = { ...structuredClone(snapshot), chat: ['hi'], meta: { ...snapshot.meta, token: 'secret' } } as unknown;
  const read = validateExplanationSnapshot(extra);
  assert.ok(read.ok);
  assert.ok(!JSON.stringify(read.snapshot).includes('secret'));
  assert.ok(!('chat' in read.snapshot));
  const broken: [string, (s: ExplanationSnapshot) => void][] = [
    ['version', (s) => ((s as { version: number }).version = 2)],
    ['format', (s) => ((s as { format: string }).format = 'other')],
    ['no sections', (s) => (s.sections = [])],
    ['section title', (s) => ((s.sections[0] as { title: unknown }).title = 7)],
    ['svg', (s) => (defined(defined(s.overview).diagrams[0].mermaid).svg.dark = '<script>alert(1)</script>')],
    ['hunk', (s) => ((s.sections[0].files[0].hunks[0] as { newStart: unknown }).newStart = -1)],
    ['repeated ids', (s) => (s.sections[1].id = s.sections[0].id)],
    ['style import', (s) => (defined(s.codeTheme).styles = ['@import url(https://example.com/x.css);'])],
    ['palette', (s) => (defined(s.codeTheme).palette = { background: 'url(https://x)' } as never)],
  ];
  for (const [name, mutate] of broken) {
    const copy = structuredClone(snapshot);
    mutate(copy);
    assert.equal(validateExplanationSnapshot(copy).ok, false, name);
  }
  // A Mermaid source that could configure the renderer is cleaned as the app cleans a saved one.
  const hazard = structuredClone(snapshot);
  defined(defined(hazard.overview).diagrams[0].mermaid).source = '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\nA-->B';
  const cleaned = validateExplanationSnapshot(hazard);
  assert.ok(!cleaned.ok || !cleaned.snapshot.overview?.diagrams[0].mermaid?.source.includes('init'));
  assert.equal(validateExplanationSnapshot(null).ok, false);
  assert.equal(validateExplanationSnapshot('{}').ok, false);
});

void test('sanitizing keeps drawings and diffs and removes anything that runs or loads', () => {
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window as unknown as Parameters<typeof createSnapshotSanitizer>[0]);
  const svg = sanitizer.svg(
    '<svg viewBox="0 0 10 10" onload="alert(1)"><style>.a{fill:red}@import url(https://x/y.css);</style><script>alert(1)</script><a href="https://x"><text>t</text></a><use href="#m"/><use href="https://x/s.svg#m"/><foreignObject><div class="nodeLabel" onclick="alert(1)">Label</div></foreignObject><image href="https://x/i.png"/></svg>'
  );
  assert.doesNotMatch(svg, /<script|onload|onclick|https:\/\/x|@import/);
  assert.match(svg, /nodeLabel/);
  assert.match(svg, /fill:red/);
  const diff = sanitizer.diff(
    '<pre data-diff="" onclick="x()"><code><div data-line="1" style="color:#fff" class="c"><span style="background:url(https://x)">a</span><img src="https://x/i.png"><a href="https://x">l</a><script>alert(1)</script></div></code></pre>'
  );
  assert.doesNotMatch(diff, /onclick|<img|<a |<script|https:\/\/x|class=/);
  assert.match(diff, /data-line="1"/);
  assert.match(diff, /style="color:#fff"/);
});

void test('the export splices the snapshot into the template, escaped, with a policy that allows exactly its scripts', async () => {
  const { snapshot } = await build('diffs');
  const template = readerTemplate('window.readerRan = "</script> stays inside";', 'body{color:red}');
  assert.equal(template.split(SNAPSHOT_SLOT).length, 2, 'one data slot');
  const html = explanationExportHtml(template, snapshot);
  assert.ok(JSON.stringify(snapshot).includes(SCRIPT_BREAKER), 'the fixture has a line that would end a script');
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const scripts = [...document.querySelectorAll('script')];
  assert.equal(scripts.length, 2, 'the code and prose open no element');
  // The data script defines exactly the snapshot.
  const scope: { window: { GNOSIS_SNAPSHOT?: unknown } } = { window: {} };
  vm.runInNewContext(scripts[0].textContent, scope);
  assert.equal(JSON.stringify(scope.window.GNOSIS_SNAPSHOT), JSON.stringify(snapshot));
  // The policy is right after the charset, and its hashes are the page's scripts and the illustration frame's script.
  const head = [...document.head.children];
  assert.equal(head[0].getAttribute('charset'), 'utf-8');
  const policy = head[1].getAttribute('content') ?? '';
  assert.equal(head[1].getAttribute('http-equiv'), 'Content-Security-Policy');
  const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  const allowed = /script-src ([^;]+)/.exec(policy)?.[1].trim().split(/\s+/) ?? [];
  assert.deepEqual(new Set(allowed), new Set([...scripts.map((s) => hash(s.textContent)), hash(SVG_ILLUSTRATION_SCRIPT)]));
  assert.deepEqual(inlineScripts(html).map(hash), scripts.map((s) => hash(s.textContent)));
  for (const directive of ["default-src 'none'", "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:', "connect-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'"])
    assert.ok(policy.includes(directive), directive);
  assert.doesNotMatch(policy, /unsafe-inline'[^;]*;?\s*$|script-src[^;]*unsafe/);
  // JSON escapes: no character that could end the script or a line.
  const escaped = scriptJson({ text: `${SCRIPT_BREAKER}&\u2028\u2029` });
  assert.doesNotMatch(escaped, /[<>&\u2028\u2029]/);
  assert.deepEqual(JSON.parse(escaped), { text: `${SCRIPT_BREAKER}&\u2028\u2029` });
});

void test('file names, fragments and sizes', async () => {
  const { snapshot } = await build('none');
  assert.equal(exportFileName(snapshot.meta), 'engine-pr120-explanation.html');
  assert.equal(exportFileName({ repo: 'a/../../etc', prs: [{ number: 3, title: '', url: '', repo: '' }] }), 'etc-pr3-explanation.html');
  const pairs = parseReaderFragment('#key=abc%2Bdef&s=3');
  assert.equal(pairs.get('s'), '3');
  assert.equal(pairs.get('key'), 'abc+def');
  pairs.set('s', '4');
  assert.equal(formatReaderFragment(pairs), 'key=abc%2Bdef&s=4');
  assert.equal(parseReaderFragment('#s=2').get('s'), '2');
  assert.ok(snapshotBytes(snapshot) > 0);
  const styles = new Set<string>();
  assert.equal(splitDiffHtml('<svg data-icon-sprite></svg><style a>.x{}</style><pre></pre>', styles), '<pre></pre>');
  assert.deepEqual([...styles], ['.x{}']);
});

void test('a theme without a keyword colour still gives a valid snapshot', async () => {
  const fake = fakeRenderers();
  const palette = { background: '#101010', foreground: '#eeeeee', keyword: undefined } as never;
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: '1', now: NOW }, { ...fake.renderers, palette: () => Promise.resolve(palette) });
  assert.ok(!('keyword' in (snapshot.codeTheme?.palette ?? {})));
  assert.equal(validateExplanationSnapshot(snapshot).ok, true, 'in memory, before JSON drops undefined');
  const withUndefined = structuredClone(snapshot);
  (defined(withUndefined.codeTheme).palette as unknown as Record<string, unknown>).keyword = undefined;
  assert.equal(validateExplanationSnapshot(withUndefined).ok, true, 'an undefined colour is skipped');
});

void test('the export warns for each private repository, and fails closed when privacy is unknown', async () => {
  assert.deepEqual(exportPrivacyWarnings([{ repo: 'a/public', private: false }], 'diffs'), []);
  assert.deepEqual(exportPrivacyWarnings([{ repo: 'a/secret', private: true }], 'diffs'), [
    'This file contains code from a/secret. Anyone with the file can read it.',
  ]);
  assert.match(exportPrivacyWarnings([{ repo: 'a/secret', private: true }], 'none')[0], /describes changes in a\/secret/);
  assert.deepEqual(exportPrivacyWarnings([{ repo: 'a/unknown', private: null }], 'diffs'), [
    'Couldn’t check whether a/unknown is private. Treat this file as containing private code.',
  ]);
  // The main process checks each repository on its own: one failure leaves the others' answers.
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  const dir = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'gnosis-export-info-'));
  (await import('node:fs')).writeFileSync(`${dir}/explanation-reader.html`, 'template');
  registerExplanationExport({
    ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) } as never,
    dialog: {} as never,
    windowOf: () => null,
    readerDir: dir,
    version: '1',
    isPrivateRepo: (repo) => (repo === 'a/down' ? Promise.reject(new Error('offline')) : Promise.resolve(repo === 'a/secret')),
  });
  const info = await defined(handlers.get('explanation-export-info'))({}, ['a/secret', 'a/down', 'a/public']);
  assert.deepEqual(info, {
    readerBytes: 8,
    repos: [
      { repo: 'a/secret', private: true },
      { repo: 'a/down', private: null },
      { repo: 'a/public', private: false },
    ],
  });
});

void test('sections that show code elsewhere are numbered as the snapshot numbers them, without drafts', () => {
  const slide = (id: string, extra: Partial<Slide> = {}) => ({ id, ...extra }) as Slide;
  const slides = [slide('a'), slide('draft', { draftStatus: 'writing' }), slide('c'), slide('d', { shownIn: [1, 2, 3, 9] })];
  const written = slides.filter((s) => !s.draftStatus);
  assert.deepEqual(shownIn(slides[3], slides, written), [1, 2], 'section 3 moves up to 2; the draft and an unknown section go');
});

void test('prose fences: excerpts resolve inside quotes, fences outlast the code, and "No code" leaves no code block', () => {
  const review = exportFixtureReview();
  const hunks = review.slides[0].diffHunks;
  const path = hunks[0].filePath;
  // An excerpt in a blockquote resolves to its lines, still quoted.
  const quoted = resolveExcerptFences(`Intro.\n\n> \`\`\`excerpt\n> ${path}:1-3\n> \`\`\`\n\nAfter.`, hunks, {}, 'diffs');
  assert.match(quoted, /^> ```diff$/m);
  assert.match(quoted, /^> @@ /m);
  assert.doesNotMatch(quoted, /excerpt/);
  // A fence longer than any backtick run in the lines it holds.
  const ticks = [{ ...hunks[0], hunkHeader: '@@ -1,1 +1,2 @@', content: ' a\n+const s = `````;' }];
  const long = resolveExcerptFences('```excerpt\n' + `${path}:1-2` + '\n```', ticks, {}, 'diffs');
  const fence = /^(`+)diff$/m.exec(long)?.[1] ?? '';
  assert.ok(fence.length > 5, `fence ${fence.length} outlasts the 5-backtick run`);
  assert.ok(long.trimEnd().endsWith(fence));
  // Other code blocks stay with code, and all go without it; inline code stays.
  const prose = 'Call `dispatch()` here.\n\n~~~ts\nconst secret = 1;\n~~~\n\n> ```\n> quoted();\n> ```\n\n- item\n  ```js\n  listed();\n  ```';
  assert.match(resolveExcerptFences(prose, hunks, {}, 'diffs'), /const secret = 1;/);
  const none = resolveExcerptFences(prose, hunks, {}, 'none');
  for (const code of ['const secret', 'quoted()', 'listed()', '~~~', '```']) assert.ok(!none.includes(code), code);
  assert.ok(none.includes('`dispatch()`'), 'inline code spans stay');
  assert.equal(none.split(CODE_LEFT_OUT).length - 1, 3, 'each block leaves a quiet note');
  // An unclosed fence runs to the end, as Markdown reads it.
  assert.equal(resolveExcerptFences('Text.\n\n```\nleft open();', hunks, {}, 'none'), `Text.\n\n${CODE_LEFT_OUT}`);
});

void test('every string the reader shows has hidden characters as markers after validation', async () => {
  const { snapshot } = await build('diffs');
  const hidden = String.fromCharCode(0x202e);
  const forged = structuredClone(snapshot);
  forged.meta.title = `Title${hidden}`;
  forged.meta.prs[0].title = `PR${hidden}`;
  forged.sections[0].title = `Section${hidden}`;
  forged.sections[0].files[0].path = `src/a${hidden}.ts`;
  defined(forged.overview).diagrams[0].takeaway = `Takeaway${hidden}`;
  defined(forged.terms).slot.text = `Term${hidden}`;
  const read = validateExplanationSnapshot(forged);
  assert.ok(read.ok);
  const json = JSON.stringify(read.snapshot);
  assert.ok(!json.includes(hidden), 'no hidden character is left');
  for (const shown of ['Title[U+202E]', 'PR[U+202E]', 'Section[U+202E]', 'src/a[U+202E].ts', 'Takeaway[U+202E]', 'Term[U+202E]']) assert.ok(json.includes(shown), shown);
});

void test('a single section shows the overview\'s diagrams with its own: up to 8', async () => {
  const { snapshot } = await build('none');
  const diagram = defined(snapshot.overview).diagrams[0];
  const merged = structuredClone(snapshot);
  delete merged.overview;
  merged.sections = [merged.sections[0]];
  merged.sections[0].diagrams = Array.from({ length: 8 }, (_, i) => ({ ...diagram, id: `d${i}` }));
  assert.equal(validateExplanationSnapshot(merged).ok, true);
  merged.sections[0].diagrams.push({ ...diagram, id: 'd8' });
  assert.equal(validateExplanationSnapshot(merged).ok, false);
  const place = structuredClone(snapshot);
  place.sections[0].diagrams = Array.from({ length: 5 }, (_, i) => ({ ...diagram, id: `d${i}` }));
  assert.equal(validateExplanationSnapshot(place).ok, false, 'a place with an overview keeps 4');
});

void test('escaped CSS and url() in any attribute are caught', () => {
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window as unknown as Parameters<typeof createSnapshotSanitizer>[0]);
  // The two bypasses: a CSS escape that spells url(, and url() in SVG presentation attributes.
  const svg = sanitizer.svg(
    '<svg viewBox="0 0 1 1"><style>.a{background:u\\72l(https://x/a.png)}</style><rect style="fill:u\\72 l(https://x/b)" fill="url(https://x/c.svg#p)" filter="url(\'https://x/f\')" mask="url(https://x/m)" clip-path="url(https://x/c)" marker-end="url(https://x/e)"/><rect fill="url(#local)"/></svg>'
  );
  assert.doesNotMatch(svg, /https:\/\/x/);
  assert.match(svg, /fill="url\(#local\)"/, 'in-page references stay');
  const diff = sanitizer.diff('<span style="background:\\75rl(https://x)">a</span><span style="color:#fff">b</span>');
  assert.doesNotMatch(diff, /https:\/\/x/);
  assert.match(diff, /color:#fff/);
});
