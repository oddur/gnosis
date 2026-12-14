import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildLocalUrl, LocalGitDiffSource } from '../lib/localGit';
import assert from 'node:assert/strict';
import {
  UNCHECKED_REASON,
  changedSince,
  explainedFiles,
  keptSections,
  numberSections,
  privacyReason,
  secretContentReason,
  secretNameReason,
  unchangedPaths,
} from '../lib/local-explanation';
import { explanationExclusion, explanationFile, normalizeExplanationOptions, toggleFileOverrides } from '../lib/explanation-options';
import { hunkOwners, ownerSections, shownElsewhere } from '../lib/hunk-ownership';
import type { DiffHunk, Slide } from '../lib/types';

// Built at run time, so this file never holds a string a secret scanner would flag.
const fake = {
  aws: 'AK' + 'IA' + 'Q'.repeat(16),
  github: 'gh' + 'p_' + 'a1B2'.repeat(9),
  pat: 'github' + '_pat_' + 'x'.repeat(30),
  key: '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----',
  rsa: '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  slack: 'xo' + 'xb-' + '1234567890-abcdef',
  stripe: 'sk' + '_live_' + 'Z'.repeat(24),
  anthropic: 'sk-' + 'ant-' + 'k'.repeat(30),
};

void test('secret-like file names are flagged by their base name', () => {
  for (const name of [
    '.env',
    '.env.local',
    'config/.env.production',
    'certs/server.pem',
    'tls.KEY',
    'id_rsa',
    'id_rsa.pub',
    'home/.ssh/id_ed25519',
    'credentials',
    'credentials.json',
    'aws/credentials.csv',
    'signing.p12',
    'cert.pfx',
    'release.keystore',
    '.npmrc',
    '.netrc',
  ])
    assert.ok(secretNameReason(name), name);
  for (const name of ['src/env.ts', 'environment.md', 'keys.ts', 'id_utils.ts', 'monkey.txt', 'docs/credential-flow.md', 'a.pem.md'])
    assert.equal(secretNameReason(name), undefined, name);
  assert.equal(secretNameReason('.env.local'), 'Secret-like file name (.env*)');
});

void test('secret-scanner rules flag credentials in content', () => {
  assert.equal(secretContentReason(`key = "${fake.aws}"`), 'Looks like it contains an AWS access key');
  assert.equal(secretContentReason(`token: ${fake.github}`), 'Looks like it contains a GitHub token');
  assert.equal(secretContentReason(fake.pat), 'Looks like it contains a GitHub token');
  assert.equal(secretContentReason(`+${fake.key}\n+abc`), 'Looks like it contains a private key');
  assert.equal(secretContentReason(fake.rsa), 'Looks like it contains a private key');
  assert.equal(secretContentReason(fake.slack), 'Looks like it contains a Slack token');
  assert.equal(secretContentReason(fake.stripe), 'Looks like it contains a Stripe live key');
  assert.equal(secretContentReason(fake.anthropic), 'Looks like it contains an Anthropic API key');
  assert.equal(secretContentReason('aws_secret_access_key = ' + 'w'.repeat(40)), 'Looks like it contains an AWS secret key');
  // Ordinary code that mentions the words is not a secret.
  for (const text of [
    'const AKIA = 1; // AWS key prefix',
    'export const ghp = "ghp_" + token;',
    '-----BEGIN PUBLIC KEY-----',
    'sk_test_' + 'Z'.repeat(24),
    'Set GITHUB_TOKEN in your shell.',
  ])
    assert.equal(secretContentReason(text), undefined, text);
});

void test('new files are checked by name and content, changed files by the lines they add', () => {
  assert.equal(privacyReason({ path: '.env', status: 'added', patch: '+A=1' }), 'Secret-like file name (.env*)');
  assert.equal(privacyReason({ path: 'src/a.ts', status: 'added', patch: '+export const a = 1;' }), undefined);
  assert.equal(privacyReason({ path: 'src/a.ts', status: 'added', patch: `+const k = '${fake.github}';` }), 'Looks like it contains a GitHub token');
  assert.equal(privacyReason({ path: 'logo.png', status: 'added' }), UNCHECKED_REASON, 'fail closed: no text');
  assert.equal(privacyReason({ path: 'empty.txt', status: 'added', empty: true }), undefined, 'an empty file holds nothing');
  assert.equal(privacyReason({ path: '.env', status: 'added', empty: true }), 'Secret-like file name (.env*)', 'the name still counts');
  // A tracked file: only the lines it adds. A removed secret, or one already there as context, is not new.
  const modified = (patch: string) => privacyReason({ path: 'config/settings.ts', status: 'modified', patch });
  assert.equal(modified(`@@ -1,2 +1,3 @@\n const a = 1;\n+const key = '${fake.stripe}';`), 'Adds lines that look like a Stripe live key');
  assert.equal(modified(`@@ -1,2 +1,1 @@\n-const key = '${fake.stripe}';\n const a = 1;`), undefined);
  assert.equal(modified(`@@ -1,2 +1,2 @@\n const key = '${fake.stripe}';\n-a\n+b`), undefined);
  assert.equal(modified('+const a = 2;'), undefined);
  // Fail closed: a changed file without a text patch can't be checked.
  assert.equal(privacyReason({ path: 'logo.png', status: 'modified' }), UNCHECKED_REASON);
  assert.equal(privacyReason({ path: 'big.json', status: 'renamed' }), UNCHECKED_REASON);
  assert.equal(privacyReason({ path: 'keys/.env', status: 'renamed', patch: '' }), 'Secret-like file name (.env*)');
  assert.equal(privacyReason({ path: '.env', status: 'modified', patch: '+A=1' }), undefined, 'a tracked .env is checked by content only');
  assert.equal(privacyReason({ path: '.env', status: 'deleted' }), undefined);
});

void test('a folder checkbox never includes a flagged file, its own checkbox does', () => {
  const options = normalizeExplanationOptions({});
  const file = (path: string, flags: { privacy?: string; unreadable?: boolean } = {}) => ({
    ...explanationFile({ filename: path, status: 'added', additions: 1, deletions: 0 }, path, 'repo'),
    ...flags,
  });
  const files = [file('src/a.ts'), file('.env', { privacy: 'Secret-like file name (.env*)' }), file('x.bin', { privacy: 'Can’t read safely', unreadable: true })];
  const excludedAll = { ...options, fileOverrides: toggleFileOverrides(files, options) };
  assert.deepEqual(excludedAll.fileOverrides, { 'src/a.ts': false, '.env': false, 'x.bin': false }, 'excluding covers every file');
  const included = toggleFileOverrides(files, excludedAll);
  assert.deepEqual(included, { 'src/a.ts': true, '.env': false, 'x.bin': false }, 'including skips flagged files');
  // With only flagged files left out, the folder checkbox excludes the rest rather than including them.
  assert.deepEqual(toggleFileOverrides(files, options), { 'src/a.ts': false, '.env': false, 'x.bin': false });
  assert.deepEqual(toggleFileOverrides([files[1]], options, false), { '.env': false }, 'a one-file folder cannot opt in');
  assert.deepEqual(toggleFileOverrides([files[2]], options), { 'x.bin': false }, 'unreadable cannot be opted in');
  assert.deepEqual(toggleFileOverrides([files[1]], options), { '.env': true }, 'a file’s own checkbox includes it');
});

void test('sections planned after kept ones name owners by their final numbers', () => {
  // Two kept sections come first, so planned section 0 is section 3 and planned section 1 is section 4.
  const owners = hunkOwners([['h1'], ['h1', 'h2']], new Map([['h1', 0], ['h2', 0]]));
  assert.deepEqual([...shownElsewhere(['h1', 'h2'], owners, 1, 2)], [['h1', 3]]);
  assert.deepEqual(ownerSections(['h1', 'h2'], owners, 1, 2), [3]);
  assert.deepEqual(ownerSections(['h1', 'h2'], owners, 1), [1], 'no offset without kept sections');
});

void test('a privacy reason excludes a file until the reader includes it explicitly', () => {
  const file = {
    ...explanationFile({ filename: '.env', status: 'added', additions: 1, deletions: 0 }, '.env', 'repo'),
    privacy: 'Secret-like file name (.env*)',
  };
  const options = normalizeExplanationOptions({});
  assert.equal(explanationExclusion(file, options), 'Secret-like file name (.env*)');
  assert.equal(explanationExclusion(file, { ...options, fileOverrides: { '.env': true } }), undefined);
  assert.equal(explanationExclusion(file, { ...options, fileOverrides: { '.env': false } }), 'Excluded by you');
  const plain = explanationFile({ filename: 'src/a.ts', status: 'added', additions: 1, deletions: 0 }, 'src/a.ts', 'repo');
  assert.equal(explanationExclusion(plain, options), undefined);
});

void test('files changed since counts edits, new files and removed files once each', () => {
  const explained = [
    { path: 'a.ts', changeId: '1' },
    { path: 'b.ts', changeId: '2' },
    { path: 'c.ts', changeId: '3' },
    { path: 'old.ts', changeId: '4' },
  ];
  assert.equal(changedSince(explained, explained), 0);
  const current = [
    { path: 'a.ts', changeId: '1' },
    { path: 'b.ts', changeId: '2b' },
    { path: 'c.ts', changeId: '3' },
    { path: 'new.ts', changeId: '5' },
  ];
  // b edited, new.ts added, old.ts gone (committed away or deleted from the comparison).
  assert.equal(changedSince(explained, current), 3);
  assert.deepEqual([...unchangedPaths(explained, current)].sort(), ['a.ts', 'c.ts']);
  assert.equal(changedSince([], current), 4);
  // A rename counts once, and a file the list could not hash counts only when it appears or goes.
  assert.equal(changedSince([{ path: 'a.ts', changeId: '1' }], [{ path: 'b.ts', changeId: '9', previousPath: 'a.ts' }]), 1);
  const unpinned = explainedFiles([{ path: 'u.ts', changeId: 'unpinned-1', status: 'modified' }]);
  assert.deepEqual(unpinned, [{ path: 'u.ts', changeId: 'unpinned-1', unpinned: true }]);
  assert.equal(changedSince(unpinned, explainedFiles([{ path: 'u.ts', changeId: 'unpinned-2', status: 'modified' }])), 0);
  assert.equal(unchangedPaths(unpinned, unpinned).size, 0, 'never kept by Update');
  assert.equal(changedSince(unpinned, []), 1);
  assert.equal(changedSince(explained, []), 4);
});

const hunk = (filePath: string, content: string, extra: Partial<DiffHunk> = {}): DiffHunk => ({
  filePath,
  hunkHeader: '@@ -1,1 +1,1 @@',
  content,
  language: 'typescript',
  renderedHtml: '<b>saved</b>',
  ...extra,
});
const slide = (id: string, hunks: DiffHunk[], extra: Partial<Slide> = {}): Slide => ({
  id,
  slideNumber: Number(id.split('-')[1]) || 99,
  title: id,
  slideType: 'feature',
  narrative: `Narrative of ${id}`,
  reviewFocus: null,
  diffHunks: hunks,
  contextSnippets: [],
  affectedFiles: [...new Set(hunks.map((h) => h.filePath))],
  dependsOn: [],
  ...extra,
});

void test('Update keeps only sections whose files and hunks are unchanged', () => {
  const slides = [
    slide('slide-1', [hunk('a.ts', '+a')], { shownIn: [3] }),
    slide('slide-2', [hunk('b.ts', '+b'), hunk('a.ts', '+a2')]),
    slide('slide-3', [hunk('c.ts', '+c')]),
    slide('slide-4', [hunk('d.ts', '+d', { sliceId: 'h4:x', lineRanges: [{ start: 0, end: 1 }] })]),
    slide('other-changes', [hunk('e.ts', '+e')]),
  ];
  const current = [
    { id: 'h1', hunk: hunk('a.ts', '+a') },
    { id: 'h2', hunk: hunk('a.ts', '+a2') },
    { id: 'h3', hunk: hunk('b.ts', '+b changed') },
    { id: 'h4', hunk: hunk('c.ts', '+c') },
    { id: 'h5', hunk: hunk('d.ts', '+d') },
    { id: 'h6', hunk: hunk('e.ts', '+e') },
  ];
  const { kept, hunkIds } = keptSections(slides, new Set(['a.ts', 'c.ts', 'd.ts', 'e.ts']), current);
  // slide-2 shows b.ts, which changed; slide-4 shows a slice; "Other changes" is always rebuilt.
  assert.deepEqual(kept.map((s) => s.id), ['slide-1', 'slide-3']);
  assert.deepEqual([...hunkIds].sort(), ['h1', 'h4']);
  assert.equal(kept[0].shownIn, undefined, 'old section numbers are dropped');
  assert.equal(kept[0].narrative, 'Narrative of slide-1', 'kept as written');
  assert.equal(kept[0].diffHunks[0].renderedHtml, '<b>saved</b>');
  assert.equal(slides[0].shownIn?.[0], 3, 'the previous explanation is not changed');
});

void test('Update writes a section again when its file is unchanged but a hunk no longer matches', () => {
  const slides = [slide('slide-1', [hunk('a.ts', '+a')])];
  // Same path and change id, but the hunk text differs (for example other context lines): fail closed.
  const { kept } = keptSections(slides, new Set(['a.ts']), [{ id: 'h1', hunk: hunk('a.ts', '+a', { hunkHeader: '@@ -2,1 +2,1 @@' }) }]);
  assert.equal(kept.length, 0);
  // A changed file never matches, even when its hunk text is the same.
  assert.equal(keptSections(slides, new Set(), [{ id: 'h1', hunk: hunk('a.ts', '+a') }]).kept.length, 0);
});

void test('kept sections come first and every section is numbered again', () => {
  const sections = numberSections([slide('slide-3', []), slide('slide-1', [])], [slide('slide-3', [], { title: 'new' })]);
  assert.deepEqual(
    sections.map((s) => [s.id, s.slideNumber, s.title]),
    [
      ['slide-1', 1, 'slide-3'],
      ['slide-2', 2, 'slide-1'],
      ['slide-3', 3, 'new'],
    ]
  );
});

void test('a local preview reads only the literal path at the listed revision', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'explanation-preview-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd });
  git('init', '-q');
  git('commit', '-qm', 'base', '--allow-empty');
  writeFileSync(join(cwd, '[a].ts'), 'first line\n');
  writeFileSync(join(cwd, 'a.ts'), 'other file\n');
  git('add', '.');
  git('commit', '-qm', 'change');
  const url = buildLocalUrl(cwd, 'HEAD^', 'HEAD');
  const source = new LocalGitDiffSource(url);
  const revision = await source.getMetadata();
  const patch = await source.previewPatch('[a].ts', revision);
  assert.ok(patch?.includes('+first line'));
  assert.ok(!patch?.includes('other file'));
  assert.equal(await source.previewPatch('missing', revision), undefined);
  git('commit', '-qm', 'move', '--allow-empty');
  await assert.rejects(new LocalGitDiffSource(url).previewPatch('[a].ts', revision), /comparison changed/i);
});
