import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  SNAPSHOT_LIMITS,
  exportFileName,
  exportPrivacyWarnings,
  formatReaderFragment,
  holdsPlace,
  parseReaderFragment,
  sectionCloser,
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
import { PRIVACY_TIMEOUT_MS, registerExplanationExport } from '../src/explanation-export';
import type { Slide } from '../lib/types';
import { explanationExportHtml, inlineScripts, readerTemplate, scriptJson, SNAPSHOT_SLOT } from '../lib/explanation-export-html';
import { SVG_ILLUSTRATION_SCRIPT } from '../lib/svg-illustration-document';
import { createSnapshotSanitizer } from '../lib/snapshot-sanitize';
import { showHiddenCharacters } from '../lib/visible-characters';
import { capOpenPoint, MAX_OPEN_POINT_LENGTH, shownOpenPoints } from '../lib/open-points';
import { groupSlideHunks } from '../lib/slide-file-groups';
import { rangeBlockHunks, sliceOwners } from '../lib/explanation-ranges';
import { reviewGapHunks } from '../lib/review-gap-hunks';
import { diffGaps, hunkCounts, hunkRange, revealedParts } from '../lib/diff-gaps';
import { reviewFileStatus } from '../lib/review-diff';
import { atScrollEnd, isReaderKey, navCurrent, navHandBack, navJump, navScrolled, navStart, navStep, readingPosition } from '../lib/reader-navigation';
import { resolveExcerptFence } from '../lib/explanation-excerpts';
import type { DiffHunk } from '../lib/types';
import { BIDI, CODE_MARKER, PRIVATE_VALUES, QUEUE_DEFINITIONS, SCRIPT_BREAKER, exportFixtureReview, exportFixtureSymbols, exportParityDefinitions, exportParityFixtureReview, exportSchemaReport } from './fixtures/explanation-export';
import type { SchemaReport } from '../lib/schema-diff';
import { outsideLinks, snapshotLinker, snapshotScopes } from '../lib/explanation-snapshot-symbols';
import type { SyntaxDefinition } from '../lib/syntax-scope';
import { explanationDiffPlace } from '../lib/symbol-link-sections';
import { symbolLinkKind } from '../lib/symbol-links';
import { resolvableIn } from '../lib/diff-symbol-jump';
import { provisionalScopes } from '../lib/hunk-scopes';
import { snapshotLookClosely } from '../lib/hunk-tags-snapshot';
import type { SymbolResolver } from '../lib/symbol-links';

const NOW = new Date('2026-11-20T12:00:00Z');
const defined = <T>(value: T | undefined | null): T => {
  assert.ok(value != null);
  return value;
};
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Renderers that record what they were asked for: no Mermaid, no highlighter, no model. */
function fakeRenderers() {
  const diffs: SnapshotDiffInput[] = [];
  const mermaid: { source: string; dark: boolean; kind: string }[] = [];
  const renderers: SnapshotRenderers = {
    mermaid: (source, dark, kind) => {
      mermaid.push({ source, dark, kind });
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

/** Pierre's markup in small: each row a line with its type, its text in a token colour span. */
const highlighted = (file: SnapshotDiffInput) =>
  file.hunks.map(
    (hunk) =>
      `<svg data-icon-sprite aria-hidden="true"></svg><style data-core-css="">.core{}</style><pre data-diff=""><code>${hunk.rows
        .map(
          (row) =>
            `<div data-line-type="${row.type === '+' ? 'change-addition' : row.type === '-' ? 'change-deletion' : 'context'}"><span style="color:#ff7b72">${escape(row.text)}</span></div>`
        )
        .join('')}</code></pre>`
  );

/** The fake renderers with an excerpt renderer that records what it was asked for. */
function excerptRenderers(draw: (file: SnapshotDiffInput) => Promise<string[]> = (file) => Promise.resolve(highlighted(file))) {
  const fake = fakeRenderers();
  const excerpts: SnapshotDiffInput[] = [];
  const renderers: SnapshotRenderers = {
    ...fake.renderers,
    excerpt: (file) => {
      excerpts.push(file);
      return draw(file);
    },
  };
  return { ...fake, renderers, excerpts };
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
  // Section 1: its state and class diagrams keep their kinds and are drawn as themselves, for both themes.
  assert.deepEqual(snapshot.sections[0].diagrams.map((d) => d.kind), ['architecture', 'class', 'state', 'sequence']);
  for (const kind of ['state', 'class']) {
    const diagram = snapshot.sections[0].diagrams.find((d) => d.kind === kind);
    assert.match(diagram?.mermaid?.svg.light ?? '', /data-theme="light"/);
    assert.match(diagram?.mermaid?.svg.dark ?? '', /data-theme="dark"/);
    assert.ok(mermaid.some((call) => call.kind === kind && call.source === diagram?.mermaid?.source), `a ${kind} diagram is drawn as one`);
  }
  // Section 2: the failed diagram, the placeholder being drawn and the On request intents are not there.
  assert.deepEqual(snapshot.sections[1].diagrams.map((d) => d.id), ['t2-wide', 't2-decision']);
  // A wide architecture diagram also carries its top-to-bottom drawing.
  assert.ok(snapshot.sections[1].diagrams[0].mermaid?.svg.topToBottom);
  // A decision diagram is a flowchart drawn for both themes; it already runs top to bottom, so it has no second drawing.
  const decision = snapshot.sections[1].diagrams[1];
  assert.equal(decision.kind, 'decision');
  assert.match(decision.mermaid?.svg.light ?? '', /data-theme="light"/);
  assert.match(decision.mermaid?.svg.dark ?? '', /data-theme="dark"/);
  assert.equal(decision.mermaid?.svg.topToBottom, undefined);
  assert.ok(mermaid.some((call) => call.kind === 'architecture' && /C1\{queue\.closed set\?\}/.test(call.source)), 'drawn as a flowchart');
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
  // Section 1's files: the fixture's section 3 shows a file of its own.
  assert.deepEqual(diffs.filter((file) => file.path === 'src/command-queue.ts').map((file) => lines(file.hunks)), expected.map(lines));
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
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window);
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
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window);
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
  assert.ok(document.querySelector('link[rel="icon"]')?.getAttribute('href')?.startsWith('data:image/svg+xml;base64,'));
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

void test('a prose excerpt is pre-rendered as the tab draws it, and the prose names it in place', async () => {
  const { renderers, excerpts } = excerptRenderers();
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers);
  const section = snapshot.sections[0];
  // The fences name the entries, in place: the narrative's first, then the details'.
  assert.match(section.narrative, /\n\n```excerpt\nexcerpt-1\n```\n\n/);
  assert.match(defined(section.details), /```excerpt\nexcerpt-2\n```$/);
  assert.doesNotMatch(`${section.narrative}\n${section.details}`, /```diff|command-queue\.ts:/);
  const [first, second] = defined(section.excerpts);
  assert.deepEqual(
    { ...first, hunks: undefined },
    { id: 'excerpt-1', path: 'src/command-queue.ts', side: 'after', start: 1, end: 3, additions: 2, deletions: 1, hunks: undefined }
  );
  assert.deepEqual([second.side, second.start, second.end, second.deletions], ['before', 2, 2, 1]);
  // Highlighted spans, without the sheets and sprite Pierre repeats: those are kept once, with the section's.
  assert.equal(first.hunks.length, 1);
  assert.deepEqual({ ...first.hunks[0], html: '' }, { oldStart: 1, newStart: 1, oldLines: 2, newLines: 3, added: 2, deleted: 1, html: '' });
  assert.match(first.hunks[0].html, /<span style="color:#ff7b72"> {2}const slot = await queue\.acquire\(\);<\/span>/);
  assert.match(first.hunks[0].html, /data-line-type="change-addition"/);
  assert.doesNotMatch(first.hunks[0].html, /<style|data-icon-sprite/);
  assert.deepEqual(snapshot.codeTheme?.styles, ['.core{}']);
  assert.equal(excerpts.length, 2);
  assert.ok(excerpts.every((input) => input.theme === 'gnosis-github-dark' && input.status === 'modified'));
  // It validates, and the reader's sanitizer keeps it as it is.
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok);
  assert.deepEqual(read.snapshot.sections[0].excerpts, section.excerpts);
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window);
  assert.equal(sanitizer.diff(first.hunks[0].html), first.hunks[0].html);
});

void test('an excerpt shows the lines the app resolves for it, cut as ReviewDiff cuts them', async () => {
  const review = exportFixtureReview();
  const { renderers, excerpts } = excerptRenderers();
  await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers);
  const slide = review.slides[0];
  const path = slide.diffHunks[0].filePath;
  // The app's own path (components/SlideView.tsx, components/ExplanationExcerpt.tsx): the fence resolved with the
  // section's scope, then the excerpt's hunks through reviewGapHunks with the file's status and the context lines.
  const scope = { context: 3, owners: sliceOwners(review.slides), section: 1 };
  for (const [i, body] of [`${path}:1-3`, `${path}:-2`].entries()) {
    const excerpt = defined(resolveExcerptFence(body, slide.diffHunks, scope));
    const hunks: DiffHunk[] = excerpt.hunks.map((hunk) => ({ filePath: path, hunkHeader: hunk.header, content: hunk.content, language: '', renderedHtml: '' }));
    const app = reviewGapHunks(hunks, { status: 'modified', context: 3 }).hunks;
    assert.deepEqual(excerpts[i].hunks, app, body);
  }
  assert.deepEqual(
    excerpts[0].hunks[0].rows.map((row) => row.type + row.text),
    [' export async function dispatch(command) {', '-  return worker.run(command);', '+  const slot = await queue.acquire();', '+  try {'],
    'lines 1–3 of the head, with the removed line between them'
  );
});

void test('without code, an excerpt is left out with the other code', async () => {
  const { renderers, excerpts } = excerptRenderers();
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'none', gnosisVersion: '1', now: NOW }, renderers);
  assert.equal(excerpts.length, 0, 'nothing is drawn');
  const section = snapshot.sections[0];
  assert.equal(section.excerpts, undefined);
  assert.ok(section.narrative.includes(CODE_LEFT_OUT) && defined(section.details).includes(CODE_LEFT_OUT));
  assert.doesNotMatch(JSON.stringify(snapshot), /excerpt-\d|```/);
  // The validator holds a "none" snapshot to it.
  const forged = structuredClone(snapshot);
  forged.sections[0].excerpts = [{ id: 'excerpt-1', path: 'a.ts', side: 'after', start: 1, end: 1, additions: 1, deletions: 0, hunks: [{ oldStart: 1, newStart: 1, oldLines: 0, newLines: 1, html: '<pre></pre>' }] }];
  assert.equal(validateExplanationSnapshot(forged).ok, false);
});

void test('an excerpt that does not resolve is dropped, and one that does not draw stays a plain diff', async () => {
  // Lines the section does not show: dropped, as the tab drops them.
  const review = exportFixtureReview();
  const path = review.slides[0].diffHunks[0].filePath;
  review.slides[0].narrative = `Before.\n\n\`\`\`excerpt\n${path}:900-910\n\`\`\`\n\nAfter.`;
  review.slides[0].details = undefined;
  const missing = excerptRenderers();
  const dropped = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW }, missing.renderers);
  assert.equal(dropped.sections[0].narrative, 'Before.\n\nAfter.');
  assert.equal(dropped.sections[0].excerpts, undefined);
  assert.equal(missing.excerpts.length, 0);
  // A renderer that fails, returns nothing, or returns markup the reader would not keep: today's plain diff block.
  const failing = [
    () => Promise.reject(new Error('no highlighter')),
    () => Promise.resolve([]),
    () => Promise.resolve(['<img src=x onerror="alert(1)">']),
  ];
  for (const draw of failing) {
    const { renderers } = excerptRenderers(draw);
    const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers);
    assert.equal(snapshot.sections[0].excerpts, undefined);
    assert.match(snapshot.sections[0].narrative, /```diff\n@@ [^\n]+ @@\n export async function dispatch/);
    assert.doesNotMatch(snapshot.sections[0].narrative, /```excerpt/);
    assert.ok(validateExplanationSnapshot(snapshot).ok);
  }
});

void test('an excerpt of a file without metadata takes the status ReviewDiff reads from its lines', async () => {
  const review = exportFixtureReview();
  const path = review.slides[0].diffHunks[0].filePath;
  review.changedFiles = [];
  const content = ['+export const limit = 8;', '+export const name = "queue";', '+export const open = true;', '+export const size = 0;'].join('\n');
  review.slides[0].diffHunks = [{ filePath: path, hunkHeader: '@@ -0,0 +1,4 @@', content, language: 'typescript', renderedHtml: '' }];
  review.slides[0].narrative = `Every constant is new.\n\n\`\`\`excerpt\n${path}:1-3\n\`\`\``;
  review.slides[0].details = undefined;
  const { renderers, excerpts } = excerptRenderers();
  const snapshot = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers);
  assert.equal(excerpts.length, 1);
  assert.equal(excerpts[0].status, 'added');
  // The tab's path: the fence resolved, then ReviewDiff's status from the hunks (reviewFileStatus) and its cut.
  const scope = { context: 3, owners: sliceOwners(review.slides), section: 1 };
  const excerpt = defined(resolveExcerptFence(`${path}:1-3`, review.slides[0].diffHunks, scope));
  const saved: DiffHunk[] = excerpt.hunks.map((hunk) => ({ filePath: path, hunkHeader: hunk.header, content: hunk.content, language: '', renderedHtml: '' }));
  assert.equal(reviewFileStatus(undefined, saved), 'added');
  assert.deepEqual(excerpts[0].hunks, reviewGapHunks(saved, { status: 'added', context: 3 }).hunks);
  assert.deepEqual(excerpts[0].hunks[0].rows.map((row) => row.type), ['+', '+', '+']);
  assert.equal(defined(snapshot.sections[0].excerpts)[0].additions, 3);
});

void test("the page's code theme comes from the section's file blocks, not its excerpts", async () => {
  const { renderers } = excerptRenderers();
  let calls = 0;
  // The excerpts are drawn first: the first theme asked for is an excerpt's.
  const snapshot = await buildExplanationSnapshot(
    exportFixtureReview(),
    { code: 'diffs', gnosisVersion: '1', now: NOW },
    { ...renderers, theme: () => (calls++ === 0 ? 'gnosis-excerpt-only' : 'gnosis-github-dark') }
  );
  assert.ok(snapshot.sections[0].excerpts?.length);
  assert.equal(snapshot.codeTheme?.name, 'gnosis-github-dark');
});

void test('an excerpt whose lines the cut splits keeps each hunk with its start, for the gap between them', async () => {
  const review = exportFixtureReview();
  const path = review.slides[0].diffHunks[0].filePath;
  const rows = [' l1', '-old2', '+new2', ...[3, 4, 5, 6, 7, 8, 9, 10].map((n) => ` l${n}`), '-old11', '+new11', ' l12'];
  review.slides[0].diffHunks = [{ filePath: path, hunkHeader: '@@ -1,12 +1,12 @@', content: rows.join('\n'), language: 'typescript', renderedHtml: '' }];
  review.slides[0].narrative = `Two edits.\n\n\`\`\`excerpt\n${path}:1-12\n\`\`\``;
  review.slides[0].details = undefined;
  const { renderers, excerpts } = excerptRenderers();
  const snapshot = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers);
  const scope = { context: 3, owners: sliceOwners(review.slides), section: 1 };
  const excerpt = defined(resolveExcerptFence(`${path}:1-12`, review.slides[0].diffHunks, scope));
  const saved: DiffHunk[] = excerpt.hunks.map((hunk) => ({ filePath: path, hunkHeader: hunk.header, content: hunk.content, language: '', renderedHtml: '' }));
  const app = reviewGapHunks(saved, { status: 'modified', context: 3 }).hunks;
  assert.equal(app.length, 2, 'the cut splits the excerpt');
  assert.deepEqual(excerpts[0].hunks, app);
  const hunks = defined(snapshot.sections[0].excerpts)[0].hunks;
  assert.deepEqual(
    hunks.map(({ oldStart, newStart, oldLines, newLines }) => ({ oldStart, newStart, oldLines, newLines })),
    app.map((hunk) => ({
      oldStart: hunk.oldStart,
      newStart: hunk.newStart,
      oldLines: hunk.rows.filter((row) => row.type !== '+').length,
      newLines: hunk.rows.filter((row) => row.type !== '-').length,
    }))
  );
  // The reader's gap bar counts the unchanged lines between them (components/ExplanationSnapshotView.tsx).
  assert.equal(hunks[1].newStart - (hunks[0].newStart + hunks[0].newLines), 2);
  assert.ok(validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot))).ok);
});

void test('an excerpt whose theme, status or cut fails stays a plain diff block', async () => {
  const { renderers } = excerptRenderers();
  let calls = 0;
  const snapshot = await buildExplanationSnapshot(
    exportFixtureReview(),
    { code: 'diffs', gnosisVersion: '1', now: NOW },
    {
      ...renderers,
      theme: () => {
        if (calls++ === 0) throw new Error('no saved highlighting');
        return 'gnosis-github-dark';
      },
    }
  );
  const section = snapshot.sections[0];
  assert.match(section.narrative, /```diff\n@@ [^\n]+ @@\n export async function dispatch/);
  assert.doesNotMatch(section.narrative, /```excerpt/);
  // The details' excerpt still draws.
  assert.deepEqual(section.excerpts?.map((e) => e.id), ['excerpt-2']);
  assert.match(defined(section.details), /```excerpt\nexcerpt-2\n```/);
});

void test('the validator rejects an oversized or unsafe excerpt', async () => {
  const { renderers } = excerptRenderers();
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers);
  const excerpt = (s: ExplanationSnapshot) => defined(s.sections[0].excerpts)[0];
  const html = (s: ExplanationSnapshot, markup: string) => (excerpt(s).hunks = [{ ...excerpt(s).hunks[0], html: markup }]);
  const broken: [string, (s: ExplanationSnapshot) => void][] = [
    ['oversized', (s) => html(s, `<pre>${'x'.repeat(SNAPSHOT_LIMITS.html)}</pre>`)],
    ['script', (s) => html(s, '<pre><script>alert(1)</script></pre>')],
    ['handler', (s) => html(s, '<pre><span onclick="alert(1)">a</span></pre>')],
    ['link', (s) => html(s, '<pre><a href="https://x">a</a></pre>')],
    ['image', (s) => html(s, '<pre><img src="https://x/i.png"></pre>')],
    ['style that loads', (s) => html(s, '<pre><span style="background:url(https://x)">a</span></pre>')],
    ['other attribute', (s) => html(s, '<pre><span class="x">a</span></pre>')],
    ['comment', (s) => html(s, '<pre><!-- x --></pre>')],
    ['no code', (s) => (excerpt(s).hunks = [])],
    ['too many hunks', (s) => (excerpt(s).hunks = Array.from({ length: 21 }, (_, k) => ({ ...excerpt(s).hunks[0], newStart: 1 + k * 10 })))],
    ['hunk start', (s) => ((excerpt(s).hunks[0] as { newStart: unknown }).newStart = -1)],
    ['overlapping hunks', (s) => (excerpt(s).hunks = [excerpt(s).hunks[0], { ...excerpt(s).hunks[0], newStart: 2 }])],
    ['id', (s) => (excerpt(s).id = 'x"><script>')],
    ['repeated id', (s) => (defined(s.sections[0].excerpts)[1].id = 'excerpt-1')],
    ['lines', (s) => (excerpt(s).end = 0)],
    ['side', (s) => ((excerpt(s) as { side: string }).side = 'both')],
    [
      'too many',
      (s) => (s.sections[0].excerpts = Array.from({ length: SNAPSHOT_LIMITS.excerptsPerSection + 1 }, (_, i) => ({ ...excerpt(s), id: `excerpt-${i + 1}` }))),
    ],
  ];
  for (const [name, mutate] of broken) {
    const copy = structuredClone(snapshot);
    mutate(copy);
    assert.equal(validateExplanationSnapshot(copy).ok, false, name);
  }
  // Code that reads like markup is text, escaped in the HTML, and stays.
  const code = structuredClone(snapshot);
  html(code, '<pre><code><div data-line="1"><span style="color:#fff">&lt;a href="https://x" onclick="go()"&gt;url(x)&lt;/a&gt;</span></div></code></pre>');
  assert.ok(validateExplanationSnapshot(code).ok);
});

void test("each exported hunk carries the counts its header shows, as the tab's hunk header counts them", async () => {
  const { snapshot, diffs } = await build('diffs');
  const hunks = snapshot.sections[0].files[0].hunks;
  // The tab's header reads them from the same shown hunks (lib/diff-gaps.ts `hunkCounts`).
  assert.deepEqual(
    hunks.map(({ added, deleted }) => ({ added, deleted })),
    diffs[0].hunks.map((hunk) => hunkCounts(hunk))
  );
  assert.deepEqual(hunks.map(({ added, deleted }) => [added, deleted]), [[6, 1], [1, 1]]);
  // Its lines, as the header labels them, come from the same counts.
  const rows = (hunk: (typeof hunks)[number]) => [
    ...Array.from({ length: hunk.deleted ?? 0 }, () => ({ type: '-' as const, text: '' })),
    ...Array.from({ length: hunk.added ?? 0 }, () => ({ type: '+' as const, text: '' })),
    ...Array.from({ length: hunk.newLines - (hunk.added ?? 0) }, () => ({ type: ' ' as const, text: '' })),
  ];
  assert.deepEqual(
    hunks.map((hunk) => hunkRange({ ...hunk, rows: rows(hunk) })),
    diffs[0].hunks.map((hunk) => hunkRange(hunk))
  );
  // The validator keeps them within the hunk's lines.
  const broken: [string, (s: ExplanationSnapshot) => void][] = [
    ['added past the new lines', (s) => (s.sections[0].files[0].hunks[0].added = 99)],
    ['deleted past the old lines', (s) => (s.sections[0].files[0].hunks[0].deleted = 99)],
    ['negative', (s) => (s.sections[0].files[0].hunks[0].added = -1)],
    ['not a count', (s) => ((s.sections[0].files[0].hunks[0] as { deleted: unknown }).deleted = '1')],
    // 8 new lines with 6 added leave 2 unchanged; 3 old lines with 2 deleted leave 1: the sides disagree.
    ['counts that leave the sides different', (s) => (s.sections[0].files[0].hunks[0].deleted = 2)],
  ];
  for (const [name, mutate] of broken) {
    const copy = structuredClone(snapshot);
    mutate(copy);
    assert.equal(validateExplanationSnapshot(copy).ok, false, name);
  }
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok);
  assert.equal(read.snapshot.sections[0].files[0].hunks[1].added, 1);
});

void test('printed, the reader is the whole document: nothing scrolls in a box, sticks or pins', () => {
  const css = readFileSync(new URL('../src/explanation-reader.css', import.meta.url), 'utf8');
  const blocks = [...css.matchAll(/@media print \{([\s\S]*?)\n\}/g)];
  assert.equal(blocks.length, 1, 'one print block');
  const print = blocks[0][1];
  const rule = (selector: string) => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')} \\{([^}]*)\\}`).exec(print)?.[1] ?? '';
  assert.match(rule('.snapshot-reader'), /height: auto;/);
  assert.match(rule('.snapshot-reader .explanation-document'), /overflow: visible; flex: none;/);
  for (const sticky of ['.snapshot-reader .explanation-column[data-sticky]', '.snapshot-reader .review-file-group > .changes-file-header', '.snapshot-reader .diff-hunk > .diff-gap[data-hunk-header]'])
    assert.match(rule(sticky), /position: static;/, `${sticky} is static in print`);
  assert.match(rule('.snapshot-reader .diff-hunk > .diff-gap[data-hunk-header]'), /box-shadow: none;/);
});

/** The fixture's snapshot with the tab's symbol links, and the queue file's tree-sitter definitions. */
async function buildLinked(code: 'diffs' | 'none', symbols: SymbolResolver | null = exportFixtureSymbols()) {
  const fake = excerptRenderers();
  const renderers: SnapshotRenderers = {
    ...fake.renderers,
    definitions: (file) => Promise.resolve(file.path.endsWith('src/command-queue.ts') ? { after: QUEUE_DEFINITIONS } : undefined),
  };
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code, gnosisVersion: '1', now: NOW, symbols: symbols ?? undefined }, renderers);
  return { snapshot, ...fake };
}
const SHOWN = '#s=1&line=R1&path=src%2Fcommand-queue.ts';
const ON_GITHUB = 'https://github.com/klang/engine/blob/4f2c9e1a7b3d5f60/src/bounded-queue.ts#L11';
/** The title a linked function carries for its kind's glyph (components/SymbolLink.tsx). */
const FUNCTION = ' "symbol-kind:function"';
const METHOD = ' "symbol-kind:method"';

void test("prose names link where the tab's symbol links go: the section that shows them, else GitHub", async () => {
  const { snapshot } = await buildLinked('diffs');
  const narrative = snapshot.sections[1].narrative;
  // The tab's rule (components/SymbolLink.tsx): an inline code span links when the resolver resolves it.
  const resolver = exportFixtureSymbols();
  for (const name of ['dispatch', 'acquire', 'flush', SCRIPT_BREAKER]) {
    const linked = narrative.includes(`[\`${name}\`](`);
    assert.equal(linked, !!resolver.resolve(name), `${name} links as the tab links it`);
  }
  assert.ok(narrative.includes(`[\`dispatch\`](${SHOWN}${FUNCTION})`), 'shown in section 1: an in-page line');
  assert.ok(narrative.includes(`[\`acquire\`](${ON_GITHUB}${METHOD})`), 'shown nowhere: its lines on GitHub at the head');
  assert.ok(narrative.includes('`flush` is unchanged'), 'an unchanged name stays code');
  // A code span already in a link's text is part of that link.
  assert.equal(snapshotLinker(exportFixtureReview(), exportFixtureReview().slides, ['klang/engine'], resolver).prose('[see `dispatch`](https://x)'), '[see `dispatch`](https://x)');
  // Code blocks are left alone.
  assert.equal(snapshotLinker(exportFixtureReview(), exportFixtureReview().slides, ['klang/engine'], resolver).prose('```\n`dispatch`\n```'), '```\n`dispatch`\n```');
});

void test("⌘-click names in the code are the ones the tab's diff resolves, with the same targets", async () => {
  const review = exportFixtureReview();
  const resolver = exportFixtureSymbols();
  const { snapshot, diffs } = await buildLinked('diffs');
  // The tab's place for a row (src/pages/ReviewPage.tsx) and its resolver (lib/diff-symbol-jump.ts `resolvableIn`).
  const files = [
    { hunks: snapshot.sections[0].files[0].hunks, input: diffs[0], filePath: review.slides[0].diffHunks[0].filePath },
    { hunks: snapshot.sections[2].files[0].hunks, input: diffs[1], filePath: review.slides[2].diffHunks[0].filePath },
  ];
  for (const { hunks, input, filePath } of files) {
    const place = defined(explanationDiffPlace(review, filePath));
    input.hunks.forEach((hunk, i) => {
      const expected: { line: number; start: number; end: number; id: string }[] = [];
      let oldLine = hunk.oldStart,
        newLine = hunk.newStart;
      for (const row of hunk.rows) {
        const side = row.type === '-' ? 'before' : 'after';
        const line = side === 'before' ? oldLine : newLine;
        for (const span of resolvableIn(resolver, row.text, { ...place, side, line })) expected.push({ line, start: span.start, end: span.end, id: span.target.id });
        if (row.type !== '+') oldLine++;
        if (row.type !== '-') newLine++;
      }
      assert.deepEqual((hunks[i].symbols ?? []).map(({ line, start, end }) => ({ line, start, end })), expected.map(({ line, start, end }) => ({ line, start, end })));
    });
  }
  // The test calls the changed functions: each goes to its line in section 1's code.
  assert.deepEqual(
    snapshot.sections[2].files[0].hunks[0].symbols?.map((symbol) => [symbol.line, symbol.target]),
    [
      [2, SHOWN],
      [3, '#s=1&line=R45&path=src%2Fcommand-queue.ts'],
    ]
  );
  // `queue.acquire()` goes to GitHub; `worker.run()` names nothing the PR changes.
  assert.deepEqual(snapshot.sections[0].files[0].hunks[0].symbols?.map((symbol) => symbol.target), [ON_GITHUB]);
  // The excerpt's lines link as the section's do.
  assert.deepEqual(snapshot.sections[0].excerpts?.[0].hunks[0].symbols?.map((symbol) => symbol.target), [ON_GITHUB]);
});

void test("each hunk's breadcrumb is the tab's: tree-sitter's chain, top level, or the patch's header text", async () => {
  const { snapshot } = await buildLinked('diffs');
  assert.deepEqual(snapshot.sections[0].files[0].hunks.map((hunk) => hunk.scope), [
    { crumbs: [{ kind: 'function', name: 'dispatch', crumb: 'function dispatch', keyword: 'function' }] },
    { crumbs: [{ kind: 'function', name: 'drain', crumb: 'function drain', keyword: 'function' }] },
  ]);
  // Without definitions, the patch's hunk headers, as the tab shows them until the file is parsed.
  const hunks = [{ oldStart: 10, newStart: 10, rows: [{ type: ' ' as const, text: 'a' }, { type: '+' as const, text: 'b' }], noEofOld: false, noEofNew: false }];
  const patch = '@@ -10,1 +10,2 @@ export class BoundedQueue {\n a\n+b';
  const gaps = defined(diffGaps(hunks, undefined, { partial: true }));
  const parts = revealedParts(hunks, gaps, {});
  const app = defined(provisionalScopes(parts, patch).get('h0'));
  assert.deepEqual(snapshotScopes(hunks, patch), [{ provisional: true, crumbs: [{ kind: app.definition.kind, name: app.definition.name, crumb: 'export class BoundedQueue' }] }]);
  // Parsed, a hunk outside every definition is at the top level.
  assert.deepEqual(snapshotScopes(hunks, patch, { after: [] }), [{ topLevel: true }]);
});

void test('without code, or without the tab\'s resolver, nothing links', async () => {
  for (const [code, symbols] of [['none', exportFixtureSymbols()], ['diffs', null]] as const) {
    const { snapshot } = await buildLinked(code, symbols);
    const json = JSON.stringify(snapshot);
    // The Symbols line under the prose is no link: only the code's ⌘-click names are.
    const linked = snapshot.sections.some((section) => section.files.some((file) => file.hunks.some((hunk) => hunk.symbols)) || section.excerpts?.some((excerpt) => excerpt.hunks.some((hunk) => hunk.symbols)));
    assert.ok(!json.includes('&line=') && !json.includes('bounded-queue') && !linked, `${code}: no links`);
  }
  const none = JSON.stringify((await buildLinked('none')).snapshot);
  assert.ok(!none.includes('"crumbs"') && !none.includes('"topLevel"'), 'no breadcrumbs');
});

void test('the validator holds symbol targets to this export and its repositories', async () => {
  const { snapshot } = await buildLinked('diffs');
  assert.ok(validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot))).ok);
  const symbol = (s: ExplanationSnapshot) => defined(defined(s.sections[2].files[0].hunks[0].symbols)[0]);
  const hunk = (s: ExplanationSnapshot) => s.sections[0].files[0].hunks[0];
  const broken: [string, (s: ExplanationSnapshot) => void][] = [
    ['another repository', (s) => (symbol(s).target = 'https://github.com/evil/repo/blob/4f2c9e1a7b3d5f60/a.ts#L1')],
    ['not a blob', (s) => (symbol(s).target = 'https://github.com/klang/engine/pull/121')],
    ['another host', (s) => (symbol(s).target = 'https://example.com/klang/engine/blob/4f2c9e1a7b3d5f60/a.ts#L1')],
    ['script', (s) => (symbol(s).target = 'javascript:alert(1)')],
    ['section out of range', (s) => (symbol(s).target = '#s=9&line=R1&path=a.ts')],
    ['columns', (s) => (symbol(s).end = symbol(s).start)],
    ['line', (s) => (symbol(s).line = 0)],
    ['side', (s) => ((symbol(s) as { side: string }).side = 'both')],
    ['too many', (s) => (s.sections[2].files[0].hunks[0].symbols = Array.from({ length: SNAPSHOT_LIMITS.symbolsPerHunk + 1 }, () => symbol(s)))],
    ['crumb kind', (s) => (hunk(s).scope = { crumbs: [{ kind: 'script', name: 'x', crumb: 'x' }] })],
    ['no crumbs', (s) => (hunk(s).scope = { crumbs: [] })],
    ['too many crumbs', (s) => (hunk(s).scope = { crumbs: Array.from({ length: SNAPSHOT_LIMITS.crumbs + 1 }, () => ({ kind: 'function', name: 'x', crumb: 'x' })) })],
  ];
  for (const [name, mutate] of broken) {
    const copy = structuredClone(snapshot);
    mutate(copy);
    assert.equal(validateExplanationSnapshot(copy).ok, false, name);
  }
});

void test("whatever it is given, the builder's snapshot passes the validator, and only clipped or unlinked", async () => {
  const long = 'x'.repeat(400) + String.fromCharCode(0x202e);
  // A file whose definitions have long, hidden-character names: the crumbs are clipped, never refused.
  const fixture = async (mutate: (review: ReturnType<typeof exportFixtureReview>) => void, definitions?: { after: SyntaxDefinition[] }) => {
    const review = exportFixtureReview();
    mutate(review);
    const fake = excerptRenderers();
    const renderers: SnapshotRenderers = { ...fake.renderers, definitions: () => Promise.resolve(definitions ?? { after: QUEUE_DEFINITIONS }) };
    const snapshot = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW, symbols: exportFixtureSymbols() }, renderers);
    const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
    assert.ok(read.ok, read.ok ? '' : read.error);
    return snapshot;
  };
  await fixture(() => {});
  const crumbs = await fixture(() => {}, { after: [{ ...QUEUE_DEFINITIONS[0], name: long, crumb: `function ${long}`, crumbKeyword: long }, QUEUE_DEFINITIONS[1]] });
  const crumb = defined(crumbs.sections[0].files[0].hunks[0].scope && 'crumbs' in crumbs.sections[0].files[0].hunks[0].scope ? crumbs.sections[0].files[0].hunks[0].scope.crumbs[0] : undefined);
  assert.ok(crumb.crumb.length <= 300 && crumb.crumb.endsWith('…') && (crumb.keyword ?? '').length <= 40);
  // A name past the farthest column a symbol may have is left unlinked.
  const far = await fixture((review) => {
    const hunk = review.slides[2].diffHunks[0];
    hunk.content = hunk.content.replace('+  drain();', `+  ${' '.repeat(10_000)}drain();`);
  });
  assert.deepEqual(far.sections[2].files[0].hunks[0].symbols?.map((symbol) => symbol.line), [2]);
  // Open points at the tab's length with names in them: cut on the text the tab shows, then linked.
  const point = `Does \`dispatch\` hold ${'y'.repeat(MAX_OPEN_POINT_LENGTH)}`;
  const points = await fixture((review) => (review.openPoints = [point]));
  const shown = defined(points.openPoints)[0];
  assert.ok(shown.includes(`[\`dispatch\`](${SHOWN}${FUNCTION})`), 'linked');
  assert.equal(shown.replace(`[\`dispatch\`](${SHOWN}${FUNCTION})`, '`dispatch`'), capOpenPoint(point), 'the same visible text as the tab');
  // The reader shows it as it comes: its links made it longer than the cut, and cutting it again would lose its end.
  assert.ok(shown.length > MAX_OPEN_POINT_LENGTH);
  assert.deepEqual(shownOpenPoints([shown], true), [shown]);
  assert.notDeepEqual(shownOpenPoints([shown]), [shown]);
  // A check that fits its 4,000 characters with plain links but not with their kind titles keeps its links, untitled.
  const many = Array.from({ length: 55 }, () => '`dispatch`').join(' ');
  const titled = await fixture((review) => (review.slides[1].reviewChecks = [{ text: many }, { text: 'And the rest.' }] as never));
  const check = titled.sections[1].checks[0];
  assert.equal(check.split(`[\`dispatch\`](${SHOWN})`).length - 1, 55, 'every name linked, without kind titles');

  // Outlines, the Symbols line, gaps (#563) and schema cards (tests/explanation-snapshot-parity.test.ts): long names
  // with hidden characters, kinds the reader does not know and an oversized schema report are clipped or left out.
  const parity = async (definitions: (path: string) => ReturnType<typeof exportParityDefinitions>, schema: () => SchemaReport, mutate?: (review: ReturnType<typeof exportParityFixtureReview>) => void) => {
    const review = exportParityFixtureReview();
    mutate?.(review);
    const renderers: SnapshotRenderers = { ...excerptRenderers().renderers, definitions: (file) => Promise.resolve(definitions(file.path)), schema: () => Promise.resolve(schema()) };
    const snapshot = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW, symbols: exportFixtureSymbols() }, renderers);
    const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
    assert.ok(read.ok, read.ok ? '' : read.error);
    return snapshot;
  };
  const named = await parity(
    (path) => {
      const found = exportParityDefinitions(path);
      const odd = (d: SyntaxDefinition): SyntaxDefinition => ({ ...d, name: long, crumb: `function ${long}`, crumbKeyword: long });
      return found && { after: found.after?.map(odd), before: found.before?.map((d, i) => (i ? { ...d, kind: 'constant' as never } : d)) };
    },
    () => {
      const report = exportSchemaReport();
      report.files[0].summary = [`Creates ${long.repeat(20)}`];
      report.files[0].tables[0].name = long;
      return report;
    },
    (review) => (review.slides[1].diffHunks[0].label = `fn ${long}`)
  );
  assert.ok((named.sections[1].files[0].outline?.[0].crumb.length ?? 0) <= 300);
  assert.ok(named.sections[1].symbols?.every((symbol) => symbol.name.length <= 1000));
  assert.ok(named.sections[2].files[1].hunks[0].gap?.hiddenIn?.some((target) => target.kind === 'section' && target.names[0].length <= 300));
  // A report the validator would refuse (its summary too long once its hidden characters show) is left out.
  assert.equal(named.sections[1].schema, undefined);
  await parity(() => undefined, () => ({ files: [] }));
});

void test('the file bounds the gaps only when its text is the code the hunks show; else the patch crumbs', async () => {
  // A short after file that is not the code shown: its length is not used, and the breadcrumbs still come.
  const fake = excerptRenderers();
  const renderers: SnapshotRenderers = { ...fake.renderers, definitions: () => Promise.resolve({ after: QUEUE_DEFINITIONS, afterText: 'x' }) };
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: '1', now: NOW, symbols: exportFixtureSymbols() }, renderers);
  assert.ok(validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot))).ok);
  assert.deepEqual(snapshot.sections[0].files[0].hunks.map((hunk) => hunk.scope && 'crumbs' in hunk.scope && hunk.scope.crumbs[0].name), ['dispatch', 'drain']);
  // A length the hunks run past gives no gaps: the patch's hunk headers, as before the file is parsed.
  const hunks = [{ oldStart: 10, newStart: 10, rows: [{ type: ' ' as const, text: 'a' }, { type: '+' as const, text: 'b' }], noEofOld: false, noEofNew: false }];
  const patch = '@@ -10,1 +10,2 @@ export class BoundedQueue {\n a\n+b';
  assert.equal(diffGaps(hunks, 3, { partial: true }), undefined);
  assert.deepEqual(snapshotScopes(hunks, patch, { after: QUEUE_DEFINITIONS, afterLines: 3 }), snapshotScopes(hunks, patch));
  assert.ok(snapshotScopes(hunks, patch)[0] && 'crumbs' in (snapshotScopes(hunks, patch)[0] ?? {}));
});

void test('a delete-only hunk takes its breadcrumb from the old side, as the tab does', () => {
  const hunks = [{ oldStart: 20, newStart: 20, rows: [{ type: ' ' as const, text: 'a' }, { type: '-' as const, text: 'b' }, { type: ' ' as const, text: 'c' }], noEofOld: false, noEofNew: false }];
  const old = { ...QUEUE_DEFINITIONS[0], name: 'removed', crumb: 'function removed', start: 15, end: 30, signatureEnd: 15 };
  // The file's length (the after side's lines) places the old definition's end past the hunk, as the tab's gaps do.
  assert.deepEqual(snapshotScopes(hunks, undefined, { after: [], before: [old], afterLines: 40 }), [
    { crumbs: [{ kind: 'function', name: 'removed', crumb: 'function removed', keyword: 'function' }] },
  ]);
});

void test("a prose link carries its symbol's kind in its title only when the kind is known", () => {
  const review = exportFixtureReview();
  const known = exportFixtureSymbols();
  const target = defined(known.resolve('dispatch'));
  const linkOf = (kind: unknown) =>
    snapshotLinker(review, review.slides, ['klang/engine'], { signature: 'k', resolve: (text) => (text === 'dispatch' ? ({ ...target, kind } as typeof target) : undefined) }).prose('`dispatch`');
  assert.equal(linkOf('struct'), `[\`dispatch\`](${SHOWN} "symbol-kind:struct")`);
  // No kind, or one the app does not know: the plain link older exports have.
  assert.equal(linkOf(undefined), `[\`dispatch\`](${SHOWN})`);
  assert.equal(linkOf('constant'), `[\`dispatch\`](${SHOWN})`);
  // Kind titles the text already had are dropped, resolver or not: only the linker's own links say a kind.
  assert.equal(
    snapshotLinker(review, review.slides, ['klang/engine'], known).prose('[`a`](https://x "symbol-kind:struct") [b](#s=1 \'symbol-kind:enum\') [c](https://x "a title")'),
    '[`a`](https://x) [b](#s=1) [c](https://x "a title")'
  );
  assert.equal(snapshotLinker(review, review.slides, ['klang/engine'], undefined).prose('[`a`](https://x (symbol-kind:class))'), '[`a`](https://x)');
  // Without kinds: the plain links, for text the titles would make too long.
  assert.equal(snapshotLinker(review, review.slides, ['klang/engine'], known).prose('`dispatch`', { kinds: false }), `[\`dispatch\`](${SHOWN})`);
  // A GitHub path with parentheses keeps the link's destination whole.
  const github = defined(known.resolve('acquire'));
  const paren = snapshotLinker(review, review.slides, ['klang/engine'], { signature: 'p', resolve: (text) => (text === 'acquire' ? { ...github, path: 'src/a (1)/q.ts' } : undefined) }).prose('`acquire`');
  assert.match(paren, /\/src\/a%20%281%29\/q\.ts#L11 "symbol-kind:method"\)$/);
  // The reader reads the title back.
  assert.equal(symbolLinkKind('symbol-kind:struct'), 'struct');
  for (const title of [undefined, '', 'struct', 'symbol-kind:', 'symbol-kind:constant', 'symbol-kind:toString', 'symbol-kind:constructor', 'symbol-kind:struct x']) assert.equal(symbolLinkKind(title), undefined, String(title));
});

void test('prose links skip Markdown links, brackets and parentheses balanced', () => {
  assert.deepEqual(outsideLinks('a [see [`x`] there](https://x/(y)) `z` [b] c'), [
    { text: 'a ', link: false },
    { text: '[see [`x`] there](https://x/(y))', link: true },
    { text: ' `z` [b] c', link: false },
  ]);
  // A code span holds no link, whatever brackets it shows.
  assert.deepEqual(outsideLinks('`[a](b)` and `]` [c](d)'), [
    { text: '`[a](b)` and `]` ', link: false },
    { text: '[c](d)', link: true },
  ]);
  const review = exportFixtureReview();
  const linker = snapshotLinker(review, review.slides, ['klang/engine'], exportFixtureSymbols());
  assert.equal(linker.prose('[`]`](x) `dispatch`'), `[\`]\`](x) [\`dispatch\`](${SHOWN}${FUNCTION})`);
  assert.equal(linker.prose('[a [`dispatch`] b](https://x/(y)) and `dispatch`'), `[a [\`dispatch\`] b](https://x/(y)) and [\`dispatch\`](${SHOWN}${FUNCTION})`);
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
  const sanitizer = createSnapshotSanitizer(new JSDOM('').window);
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

void test('pruning the app stylesheet for the reader keeps every rule the reader uses', async () => {
  const fs = await import('node:fs');
  const { pruneCss } = await import('../lib/css-prune');
  const drops = /^\.(?:pr|queue|conflict|chat|settings)(?:[-_][\w-]*)?(?![\w-])/;
  // A comment with an apostrophe is not a string, and an unclosed comment ends the sheet.
  assert.equal(pruneCss(".a{x:1}\n/* the reader's part */\n.pr-x{y:1}\n.b{z:1}", drops), '.a{x:1}\n.b{z:1}');
  assert.doesNotMatch(pruneCss('.a{x:1}\n.pr-x{y:1}\n/* never closes .b{z:1}', drops), /pr-x|\.b\{/);
  const css = fs.readFileSync('src/globals.css', 'utf8');
  const config = fs.readFileSync('vite.reader.config.ts', 'utf8');
  const source = /const READER_DROPS =\s*\/(.+)\/;/.exec(config)?.[1] ?? '';
  assert.ok(source, 'the reader build names its drops');
  const pruned = pruneCss(css, new RegExp(source));
  const plain = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
  // Every rule that begins with a class the reader's components use survives, as often as it appears.
  const kept =
    /(?:^|[{};,])\s*(\.(?:explanation|diagram|diff|markdown|term|reader|d2|mechanism|slide|reading|review-checks|editorial|changes-file|changes-diff|svg-illustration|dg|file-type)[\w-]*)/g;
  const count = (text: string) => {
    const counts = new Map<string, number>();
    const css = plain(text);
    for (const match of css.matchAll(kept)) {
      // A selector's start, not a class inside another selector's :is(…) or :has(…).
      const head = css.slice(Math.max(css.lastIndexOf('{', match.index), css.lastIndexOf('}', match.index)) + 1, match.index);
      if ((head.match(/\(/g) ?? []).length !== (head.match(/\)/g) ?? []).length) continue;
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
    return counts;
  };
  const before = count(css);
  const after = count(pruned);
  const lost = [...before].filter(([name, n]) => (after.get(name) ?? 0) !== n).map(([name]) => name);
  assert.deepEqual(lost, [], 'no reader rule is dropped');
  assert.ok(before.get('.explanation-reader'), 'the check sees the reader’s own rules');
  assert.ok(pruned.length < css.length * 0.8, 'screens the reader never shows are dropped');
  // The output parses: braces balance outside comments, and pruning again changes nothing.
  let depth = 0;
  for (const character of plain(pruned)) {
    if (character === '{') depth++;
    if (character === '}') depth--;
    assert.ok(depth >= 0);
  }
  assert.equal(depth, 0);
  assert.equal(pruneCss(pruned, new RegExp(source)), pruned);
});

void test('fences in lists, and a quoted fence that never closes, end where Markdown ends them', () => {
  const hunks = exportFixtureReview().slides[0].diffHunks;
  // A fence in a list item: its lines are indented past the marker, and it goes whole without code.
  const listed = '1. First step:\n   ```ts\n   const secret = 1;\n   ```\n2. Second step.';
  assert.equal(resolveExcerptFences(listed, hunks, {}, 'none'), `1. First step:\n   ${CODE_LEFT_OUT}\n2. Second step.`);
  assert.match(resolveExcerptFences(listed, hunks, {}, 'diffs'), /^ {3}const secret = 1;$/m);
  const bullet = '- Item\n  ```\n  listed();\n  ```\n\nAfter.';
  assert.equal(resolveExcerptFences(bullet, hunks, {}, 'none'), `- Item\n  ${CODE_LEFT_OUT}\n\nAfter.`);
  // A quoted fence with no closing line ends with the quote: the prose after it, and the next block, are their own.
  const quoted = '> ```\n> quoted();\n\nProse after the quote.\n\n```js\nother();\n```\n\nEnd.';
  const none = resolveExcerptFences(quoted, hunks, {}, 'none');
  assert.equal(none, `> ${CODE_LEFT_OUT}\n\nProse after the quote.\n\n${CODE_LEFT_OUT}\n\nEnd.`);
  const diffs = resolveExcerptFences(quoted, hunks, {}, 'diffs');
  assert.match(diffs, /Prose after the quote\./);
  assert.match(diffs, /^```js\nother\(\);\n```$/m);
});

void test('a snapshot with hidden characters near a limit validates again unchanged', async () => {
  const { snapshot } = await build('none');
  const hidden = String.fromCharCode(0x202e);
  const forged = structuredClone(snapshot);
  // 1000 characters is the title's limit: as markers, these are 1000 characters long.
  forged.sections[0].title = `${'a'.repeat(1000 - 8)}${hidden}`;
  const first = validateExplanationSnapshot(forged);
  assert.ok(first.ok, 'the marked title fits');
  const second = validateExplanationSnapshot(JSON.parse(JSON.stringify(first.snapshot)));
  assert.ok(second.ok);
  assert.deepEqual(second.snapshot, first.snapshot);
  // Over the limit once marked: rejected the first time, not only on the second read.
  forged.sections[0].title = `${'a'.repeat(1000)}${hidden}`;
  assert.equal(validateExplanationSnapshot(forged).ok, false);
  // References stay exactly as written: a link's node and a D2 entity's ids.
  const linked = structuredClone((await build('diffs')).snapshot);
  const link = defined(linked.sections[0].diagrams[0].links)[0];
  link.node = `D${hidden}`;
  const read = validateExplanationSnapshot(linked);
  assert.ok(read.ok);
  assert.equal(defined(read.snapshot.sections[0].diagrams[0].links)[0].node, `D${hidden}`);
});

void test('the privacy check times out to unknown, and a repository it left out is unknown too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'gnosis-export-timeout-'));
  fs.writeFileSync(`${dir}/explanation-reader.html`, 'template');
  registerExplanationExport({
    ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) } as never,
    dialog: {} as never,
    windowOf: () => null,
    readerDir: dir,
    version: '1',
    isPrivateRepo: (repo) => (repo === 'a/slow' ? new Promise<boolean>(() => {}) : Promise.resolve(false)),
  });
  const pending = defined(handlers.get('explanation-export-info'))({}, ['a/slow', 'a/public']);
  // Let the check start, then pass its time limit.
  await Promise.resolve();
  t.mock.timers.tick(PRIVACY_TIMEOUT_MS);
  assert.deepEqual(await pending, {
    readerBytes: 8,
    repos: [
      { repo: 'a/slow', private: null },
      { repo: 'a/public', private: false },
    ],
  });
  // Stacks with many repositories still get an answer for each.
  const many = Array.from({ length: 30 }, (_, i) => `a/r${i}`);
  const info = (await defined(handlers.get('explanation-export-info'))({}, many)) as { repos: unknown[] };
  assert.equal(info.repos.length, 30);
  assert.deepEqual(exportPrivacyWarnings([{ repo: 'a/left-out', private: null }], 'diffs').length, 1);
});

void test('the verification note goes in as the text the tab shows, and a forged one is checked', async () => {
  const { verificationNote } = await import('../lib/explanation-verification');
  const verification = { head: '4f2c9e1a7b3d5f60', base: 'b0b0b0b0', context: { definitions: true }, grounding: { checked: 4, grounded: 4, rewritten: 0, removed: 0, ungrounded: 0 } };
  const review = { ...exportFixtureReview(), verification } as never;
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '1', now: NOW }, fakeRenderers().renderers);
  assert.equal(snapshot.verification, verificationNote(verification as never));
  assert.equal(validateExplanationSnapshot(snapshot).ok, true);
  assert.equal(validateExplanationSnapshot({ ...snapshot, verification: { html: '<b>' } }).ok, false);
  const plain = await buildExplanationSnapshot(exportFixtureReview(), { code: 'none', gnosisVersion: '1', now: NOW }, fakeRenderers().renderers);
  assert.ok(!('verification' in plain), 'no note when none was saved');
});

void test('an export keeps finding references as GitHub links into the PR repositories, and the open points', async () => {
  const review = exportFixtureReview();
  const sha = 'c'.repeat(40);
  review.findings = [
    { id: 'F1', kind: 'fact', claim: 'The queue has one caller.', citations: [{ repo: 'klang/engine', path: 'src/run.ts', rev: sha, startLine: 4, endLine: 6 }] },
    { id: 'F2', kind: 'fact', claim: 'A shared helper retries.', citations: [{ repo: 'klang/private-lib', path: 'retry.ts', rev: sha, startLine: 2, endLine: 2 }] },
  ];
  review.openPoints = ['Does any caller rely on the old limit?'];
  review.summary = 'Bounded work. [F1] Retries are shared [F2].';
  review.slides[1].narrative = 'The scheduler has one caller [F1]. Pressing [F9] is gone.';
  const fake = fakeRenderers();
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '1', now: NOW }, fake.renderers);
  const link = `[run.ts:4](https://github.com/klang/engine/blob/${sha}/src/run.ts#L4-L6)`;
  assert.equal(snapshot.overview?.summary, `Bounded work ${link}. Retries are shared \`retry.ts:2\`.`);
  assert.equal(snapshot.sections[1].narrative, `The scheduler has one caller ${link}. Pressing is gone.`);
  assert.deepEqual(snapshot.openPoints, ['Does any caller rely on the old limit?']);
  // Another repository is never named by a link; app-only chip links never reach an export.
  const json = JSON.stringify(snapshot);
  assert.ok(!json.includes('github.com/klang/private-lib') && !json.includes('#gnosis-finding:'));
  const valid = validateExplanationSnapshot(snapshot);
  assert.deepEqual(valid.ok ? valid.snapshot.openPoints : valid.error, ['Does any caller rely on the old limit?']);
  assert.equal(validateExplanationSnapshot({ ...snapshot, openPoints: Array.from({ length: 7 }, () => 'q?') }).ok, false);
});

void test('open points in an export: transformed, then cut like the tab, and closing a lone section', async () => {
  const review = exportFixtureReview();
  const long = `Does \u202e this hold ${'x'.repeat(700)}?`;
  review.openPoints = [long, 'Short?'];
  review.findings = [
    { id: 'F1', kind: 'author-claim', claim: 'The description says it is faster.', citations: [] },
    { id: 'F2', kind: 'fact', claim: 'c', citations: [{ repo: 'klang/other', path: 'a_b_.ts', rev: 'c'.repeat(40), startLine: 1, endLine: 1 }] },
  ];
  review.slides[1].narrative = 'The description says it is faster [F1]. Shared [F2].';
  const fake = fakeRenderers();
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '1', now: NOW }, fake.renderers);
  const points = snapshot.openPoints ?? [];
  assert.equal(points.length, 2);
  // Cut first, as the tab cuts the text it shows; then the hidden character shows as a marker.
  assert.ok(points[0].endsWith('…') && !points[0].includes('\u202e'));
  assert.equal(points[0], showHiddenCharacters(capOpenPoint(long)));
  assert.equal(points[0].length, MAX_OPEN_POINT_LENGTH + '[U+202E]'.length - 1);
  assert.ok(validateExplanationSnapshot(snapshot).ok);
  // A citation without a link is a code span, so `_` cannot become emphasis; one without a citation has no label.
  assert.equal(snapshot.sections[1].narrative, 'The description says it is faster. Shared `a_b_.ts:1`.');
  // With no overview, the first section closes with the note and the open points, as the tab does.
  assert.deepEqual(sectionCloser({ verification: 'Read head.', openPoints: ['Q?'] }, 0), { note: 'Read head.', openPoints: ['Q?'] });
  assert.deepEqual(sectionCloser({ verification: 'Read head.', openPoints: ['Q?'] }, 1), {});
  assert.deepEqual(sectionCloser({ overview: { summary: 's', diagrams: [] }, verification: 'Read head.', openPoints: ['Q?'] }, 0), {});
});

void test("a deep link's hold keeps the page only while nothing else has moved it", () => {
  assert.equal(holdsPlace(4782, 4782), true);
  assert.equal(holdsPlace(4782, 4783.5), true, 'sub-pixel and rounding');
  // The page was scrolled to the top (CI: J after Back went to the last section): the hold is over.
  assert.equal(holdsPlace(4782, 0), false);
  assert.equal(holdsPlace(0, 120), false);
});

void test("the reader's section is explicit: navigations set it and step from it, and only the reader's scrolling hands it back", () => {
  // From the top: J, J, K, K, pressed as fast as the keys go, whatever the page's scroll is doing between them.
  const top = () => 0;
  let nav = navStart(0);
  const steps: number[] = [];
  for (const delta of [1, 1, -1, -1]) {
    nav = navStep(nav, delta, 0, 3, top);
    steps.push(nav.index);
    // A smooth scroll on its way, content mounting, or a script moving the page: the page reads other sections.
    for (const at of [0, 3, 2]) nav = navScrolled(nav, at);
  }
  assert.deepEqual(steps, [1, 2, 1, 0]);
  // Clamped at both ends.
  assert.equal(navStep(navJump(3), 1, 0, 3, top).index, 3);
  assert.equal(navStep(navJump(0), -1, 0, 3, () => 3).index, 0);
  // CI's failures: Back to section 3, the page scrolled to the top by a script, then J: from section 3, not from the top.
  assert.equal(navStep(navScrolled(navJump(3), 0), 1, 0, 3, top).index, 3);
  // A jump's section is kept: the page's position is not read.
  assert.equal(navCurrent(navJump(2), () => assert.fail('read the page after a jump')), 2);
  // The reader scrolls to the top on their own: the position takes over, and J goes to section 1.
  nav = navHandBack(0);
  assert.equal(navStep(nav, 1, 0, 3, top).index, 1);
  // Once handed back, the position follows every scroll.
  assert.deepEqual(navScrolled(navHandBack(0), 2), { index: 2, source: 'scroll' });
  // The reader's keys: any but J, K, a bare modifier, or a shortcut.
  for (const key of [' ', 'ArrowDown', 'PageDown', 'End', 'Home', 'Tab']) assert.equal(isReaderKey({ key }), true, key);
  for (const event of [{ key: 'j' }, { key: 'K' }, { key: 'Shift' }, { key: 'Meta' }, { key: 'ArrowDown', metaKey: true }, { key: 'c', ctrlKey: true }])
    assert.equal(isReaderKey(event), false, JSON.stringify(event));
});

void test("once handed back, J and K step from the page's position at the key, not from the last scroll event", () => {
  // CI (Linux, main): a wheel at section 3 hands back, a script scrolls the page to the top, and J comes before the
  // scroll event that would read the top. The kept reading still says 3; the page, read at the key, says 0.
  const stale = navHandBack(3);
  assert.equal(navCurrent(stale, () => 0), 0);
  assert.deepEqual(navStep(stale, 1, 0, 3, () => 0), { index: 1, source: 'jump' });
  // K the same way, from the middle of the page while the kept reading is still the top's.
  assert.deepEqual(navStep(navStart(0), -1, 0, 3, () => 2), { index: 1, source: 'jump' });
  // The next key steps from the jump, whatever the page reads mid-scroll.
  assert.equal(navStep(navStep(stale, 1, 0, 3, () => 0), 1, 0, 3, () => 0).index, 2);
});

void test('at the end of the page, a short last section is the one being read', () => {
  // CI (Windows, main): a 586px scroller bottoms out with the last section's top far below the reading line, so the
  // reader read section 2 there, and Back after a jump returned to it. Tops are in the scroller's viewport: line 80,
  // bottom 586.
  const tops = [-3254, -1815, -100, 300];
  const top = (index: number) => tops[index];
  assert.equal(readingPosition(tops.length, top, 80), 2);
  assert.equal(readingPosition(tops.length, top, 80, 586), 3);
  // Two short sections both show at the end: the last of them.
  assert.equal(readingPosition(5, (index) => [-900, -100, 200, 400, 500][index], 80, 586), 4);
  // Mid-page, unchanged: the last whose top has passed the line.
  assert.equal(readingPosition(tops.length, (index) => tops[index] + 300, 80), 1);
  assert.equal(readingPosition(tops.length, (index) => tops[index] + 3300, 80), 0);
  assert.equal(readingPosition(tops.length, (index) => tops[index] + 3400, 80), -1);
  // The end: within 2px of the furthest scroll, and only for a page that scrolls.
  assert.equal(atScrollEnd({ scrollTop: 3324, scrollHeight: 3910, clientHeight: 586 }), true);
  assert.equal(atScrollEnd({ scrollTop: 3322.5, scrollHeight: 3910, clientHeight: 586 }), true);
  assert.equal(atScrollEnd({ scrollTop: 3300, scrollHeight: 3910, clientHeight: 586 }), false);
  assert.equal(atScrollEnd({ scrollTop: 0, scrollHeight: 586, clientHeight: 586 }), false);
});

void test('code-class tags: exported on their hunks with the count line’s places, and validated with or without', async () => {
  const { snapshot } = await build('diffs');
  const hunks = snapshot.sections[0].files[0].hunks;
  // The tagged hunk's chip and place, as the tab finds it; the other hunk has none.
  const first = hunks[0].tag;
  assert.ok(first);
  assert.deepEqual(first, { tag: 'concurrency', secondary: 'behaviour', source: 'explanation', at: first.at });
  assert.match(first.at ?? '', /^[ab]\d+$/);
  assert.ok(hunks.slice(1).every((hunk) => hunk.tag === undefined));
  const counts = snapshotLookClosely(snapshot.sections);
  assert.deepEqual(
    counts.map(({ tag, count }) => [tag, count]),
    [['concurrency', 1]]
  );
  assert.equal(counts[0].targets[0].at, first.at);
  // A test file's hunks carry the rule tag, from the file type.
  const testFile = snapshot.sections.flatMap((section) => section.files).find((file) => /test/.test(file.path));
  if (testFile) assert.ok(testFile.hunks.every((hunk) => hunk.tag?.tag === 'tests' && hunk.tag.source === 'file'));
  // The validator keeps a well-formed tag, reads a snapshot without tags as before, and rejects a malformed one.
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok && read.snapshot.sections[0].files[0].hunks[0].tag?.tag === 'concurrency');
  const untagged = structuredClone(snapshot);
  for (const section of untagged.sections) for (const file of section.files) for (const hunk of file.hunks) delete hunk.tag;
  const plain = validateExplanationSnapshot(untagged);
  assert.ok(plain.ok && plain.snapshot.sections[0].files[0].hunks.every((hunk) => hunk.tag === undefined));
  for (const [name, tag] of [
    ['unknown tag', { tag: 'risky', source: 'explanation' }],
    ['unknown source', { tag: 'api', source: 'model' }],
    ['same secondary', { tag: 'api', secondary: 'api', source: 'explanation' }],
    ['bad place', { tag: 'api', source: 'explanation', at: 'x<script>' }],
  ] as const) {
    const forged = structuredClone(snapshot) as unknown as { sections: { files: { hunks: Record<string, unknown>[] }[] }[] };
    forged.sections[0].files[0].hunks[0].tag = tag;
    assert.equal(validateExplanationSnapshot(forged).ok, false, name);
  }
});
