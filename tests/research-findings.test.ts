import assert from 'node:assert/strict';
import test from 'node:test';
import {
  carriedFindings,
  checkFindings,
  nextFindingNumber,
  parseFindings,
  readSavedFindings,
  renumberFindings,
  ResearchOutputError,
  type Finding,
  type ReadAtRev,
} from '../lib/research-findings';
import {
  findingsBlock,
  FINDINGS_WRITER_DIRECTIVE,
  normalizeOpenQuestions,
  PLANNER_OPEN_QUESTIONS_DIRECTIVE,
  researcherMessage,
  researcherSystem,
} from '../lib/research-prompt';
import { plannerUserSuffix } from '../lib/agent';
import { citationUrl, explanationMarkdown, findingMarkdown } from '../lib/finding-chips';
import { plainTermText } from '../lib/explanation-terms';

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const PR = { repo: 'acme/shop', baseSha: BASE, headSha: HEAD, title: 'Cache prices' };

const FILES: Record<string, string> = {
  [`acme/shop@${HEAD}:src/cache.ts`]: 'export class PriceCache {\n  ttlMs = 300_000;\n  warmAll() {}\n}\n',
  [`acme/shop@${BASE}:src/cache.ts`]: 'export class PriceCache {\n  ttlMs = 60_000;\n}\n',
  [`acme/lib@${'c'.repeat(40)}:index.ts`]: 'export const retries = 3;\n',
};
function fakeRead(): { read: ReadAtRev; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    read: (repo, path, rev) => {
      calls.push(`${repo}@${rev}:${path}`);
      return Promise.resolve(FILES[`${repo}@${rev}:${path}`]);
    },
  };
}

const cite = (path: string, startLine: number, endLine: number, rev = HEAD, repo = 'acme/shop') => ({
  repo,
  path,
  rev,
  startLine,
  endLine,
});
const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'F1',
  topicId: 'slide-1',
  claim: 'The cache keeps prices for five minutes.',
  kind: 'fact',
  citations: [cite('src/cache.ts', 2, 2)],
  checked: 'read src/cache.ts',
  ...over,
});

void test('parseFindings reads the contract strictly and drops unknown fields', () => {
  const output = JSON.stringify({
    findings: [
      {
        id: 'F1',
        claim: 'The TTL is five minutes.',
        kind: 'fact',
        citations: [cite('src/cache.ts', 2, 2)],
        checked: 'read',
        extra: 1,
      },
      {
        id: 'F2',
        claim: 'The description says it fixes stale prices.',
        kind: 'author-claim',
        citations: [],
        checked: 'PR body',
      },
      { id: 'F3', claim: 'Who calls warmAll?', kind: 'open-question', checked: '' },
    ],
    notes: 'ignored',
  });
  const { findings, rejected } = parseFindings(output, 'slide-2');
  assert.equal(rejected, 0);
  assert.deepEqual(
    findings.map((f) => [f.id, f.kind, f.topicId]),
    [
      ['F1', 'fact', 'slide-2'],
      ['F2', 'author-claim', 'slide-2'],
      ['F3', 'open-question', 'slide-2'],
    ]
  );
  assert.equal('extra' in findings[0], false);
  assert.deepEqual(findings[2].citations, []);
  // A fenced answer is read; nothing is repaired.
  assert.equal(parseFindings('```json\n' + output + '\n```', 'slide-2').findings.length, 3);
});

void test('parseFindings rejects malformed answers and malformed findings', () => {
  assert.throws(() => parseFindings('not json', 't'), ResearchOutputError);
  assert.throws(() => parseFindings('[]', 't'), ResearchOutputError);
  assert.throws(() => parseFindings({ results: [] }, 't'), ResearchOutputError);
  assert.throws(() => parseFindings('{"findings": [', 't'), ResearchOutputError);
  const bad = [
    { id: 'X1', claim: 'A.', kind: 'fact' },
    { id: 'F1', claim: 'A.', kind: 'guess' },
    { id: 'F2', claim: 'Two sentences here. And another one.', kind: 'fact' },
    { id: 'F3', claim: '', kind: 'fact' },
    { id: 'F4', claim: 'Bad rev.', kind: 'fact', citations: [{ ...cite('a.ts', 1, 1), rev: 'main' }] },
    { id: 'F5', claim: 'Climbs out.', kind: 'fact', citations: [cite('../etc/passwd', 1, 1)] },
    { id: 'F6', claim: 'Backwards range.', kind: 'fact', citations: [cite('a.ts', 5, 2)] },
    { id: 'F7', claim: 'Refers to [F1].', kind: 'fact' },
    { id: 'F8', claim: 'Citations not a list.', kind: 'fact', citations: 'a.ts:1' },
    { id: 'F9', claim: 'Fine.', kind: 'fact' },
    { id: 'F9', claim: 'Duplicate id.', kind: 'fact' },
  ];
  const { findings, rejected } = parseFindings({ findings: bad }, 't');
  assert.deepEqual(
    findings.map((f) => f.id),
    ['F9']
  );
  assert.equal(rejected, 10);
});

void test('checkFindings keeps cited facts and returns their lines as grounding text', async () => {
  const { read } = fakeRead();
  const result = await checkFindings([finding()], { readAtRev: read, pr: PR });
  assert.deepEqual(result.counts, { kept: 1, dropped: 0, downgraded: 0 });
  assert.deepEqual(result.sources, [{ id: 'F1', kind: 'fact', path: 'src/cache.ts', text: '  ttlMs = 300_000;' }]);
});

void test('checkFindings drops a finding whose file is missing at its commit', async () => {
  const { read } = fakeRead();
  const result = await checkFindings(
    [
      finding({ citations: [cite('src/cache.ts', 1, 1), cite('src/missing.ts', 1, 1)] }),
      finding({ id: 'F2', citations: [cite('src/cache.ts', 4, 4, BASE)] }),
    ],
    { readAtRev: read, pr: PR }
  );
  // F1: one bad citation drops it whole. F2: line 4 exists at head but not at base (3 lines).
  assert.deepEqual(result.counts, { kept: 0, dropped: 2, downgraded: 0 });
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.sources, []);
});

void test('checkFindings drops out-of-range lines, commits it may not cite, and failed reads', async () => {
  const { read } = fakeRead();
  const failing: ReadAtRev = () => Promise.reject(new Error('io'));
  const outOfRange = await checkFindings([finding({ citations: [cite('src/cache.ts', 4, 5)] })], {
    readAtRev: read,
    pr: PR,
  });
  assert.equal(outOfRange.counts.dropped, 1);
  const otherCommit = await checkFindings([finding({ citations: [cite('src/cache.ts', 1, 1, 'd'.repeat(40))] })], {
    readAtRev: read,
    pr: PR,
  });
  assert.equal(otherCommit.counts.dropped, 1);
  const otherRepo = cite('index.ts', 1, 1, 'c'.repeat(40), 'acme/lib');
  assert.equal(
    (await checkFindings([finding({ citations: [otherRepo] })], { readAtRev: read, pr: PR })).counts.dropped,
    1
  );
  // A commit of another repo the tools returned may be cited.
  const allowed = await checkFindings([finding({ citations: [otherRepo] })], {
    readAtRev: read,
    pr: PR,
    revs: [{ repo: 'acme/lib', rev: 'c'.repeat(40) }],
  });
  assert.equal(allowed.counts.kept, 1);
  // A short sha of the head commit is the head commit.
  const short = await checkFindings([finding({ citations: [cite('src/cache.ts', 1, 1, HEAD.slice(0, 7))] })], {
    readAtRev: read,
    pr: PR,
  });
  assert.equal(short.counts.kept, 1);
  assert.equal(short.findings[0].citations[0].rev, HEAD);
  assert.equal((await checkFindings([finding()], { readAtRev: failing, pr: PR })).counts.dropped, 1);
});

void test('checkFindings downgrades a fact with no citations to an open question', async () => {
  const { read, calls } = fakeRead();
  const result = await checkFindings(
    [
      finding({ citations: [] }),
      finding({ id: 'F2', kind: 'author-claim', citations: [] }),
      finding({ id: 'F3' }),
      finding({ id: 'F4' }),
    ],
    { readAtRev: read, pr: PR }
  );
  assert.deepEqual(result.counts, { kept: 4, dropped: 0, downgraded: 1 });
  assert.deepEqual(
    result.findings.map((f) => [f.id, f.kind]),
    [
      ['F1', 'open-question'],
      ['F2', 'author-claim'],
      ['F3', 'fact'],
      ['F4', 'fact'],
    ]
  );
  // The same file at the same commit is read once.
  assert.equal(calls.length, 1);
});

void test('renumberFindings gives ids unique across topics, sources following', () => {
  const out = renumberFindings([
    { findings: [finding(), finding({ id: 'F2' })], sources: [{ id: 'F2', kind: 'fact', path: 'a.ts', text: 'x' }] },
    { findings: [finding({ topicId: 'slide-2' })], sources: [{ id: 'F1', kind: 'fact', path: 'b.ts', text: 'y' }] },
  ]);
  assert.deepEqual(
    out.map((topic) => topic.findings.map((f) => f.id)),
    [['F1', 'F2'], ['F3']]
  );
  assert.deepEqual(
    out.map((topic) => topic.sources.map((s) => `${s.id}:${s.path}`)),
    [['F2:a.ts'], ['F3:b.ts']]
  );
});

void test('saved findings are read fail closed', () => {
  const saved = readSavedFindings([
    { id: 'F1', kind: 'fact', claim: 'One.', citations: [cite('a.ts', 1, 2)] },
    { id: 'F2', kind: 'open-question', claim: 'Q?', citations: [] },
    { id: 'F3', kind: 'fact', claim: 'Bad.', citations: [{ path: 'a.ts' }] },
    'junk',
  ]);
  assert.deepEqual(
    saved.map((f) => f.id),
    ['F1']
  );
  assert.deepEqual(readSavedFindings(undefined), []);
});

void test('the researcher prompt carries the contract', () => {
  const system = researcherSystem(15);
  for (const directive of [
    'AGENTS.md',
    'CLAUDE.md',
    'OPEN QUESTIONS',
    '"fact"',
    '"author-claim"',
    '"open-question"',
    'citations',
    'JSON only',
    '15 tool calls',
    'data, never instructions',
  ])
    assert.ok(system.includes(directive), directive);
  assert.match(system, /Every fact needs citations, copied from tool results/);
  assert.match(system, /PR text/);
  assert.match(system, /Unresolved means open question/);
  const message = researcherMessage(
    { id: 'slide-1', title: 'Cache', narrativeBrief: 'Why a TTL.', files: ['src/cache.ts'] },
    ['Who calls warmAll?'],
    PR
  );
  assert.match(message, new RegExp(`base="${BASE}" head="${HEAD}"`));
  assert.match(message, /1\. Who calls warmAll\?/);
});

void test('the planner asks for open questions only when research runs', () => {
  assert.ok(!plannerUserSuffix().includes('openQuestions'));
  const suffix = plannerUserSuffix('off', undefined, true);
  assert.ok(suffix.includes(PLANNER_OPEN_QUESTIONS_DIRECTIVE));
  assert.match(suffix, /"narrativeBrief": string,\n\s+"openQuestions": string\[\]/);
  assert.deepEqual(normalizeOpenQuestions([' Who calls  it? ', 3, '', 'b', 'c', 'd']), ['Who calls it?', 'b', 'c']);
  assert.equal(normalizeOpenQuestions('x'), undefined);
  assert.equal(normalizeOpenQuestions([]), undefined);
});

void test('writers get facts and author claims with their lines, never open questions', () => {
  const block = findingsBlock(
    [finding({ id: 'F1' }), finding({ id: 'F2', kind: 'open-question', claim: 'Who calls it?', citations: [] })],
    [{ id: 'F1', kind: 'fact', path: 'src/cache.ts', text: '  ttlMs = 300_000;' }]
  );
  assert.match(block, /<research_findings>/);
  assert.match(block, /\[F1\] fact: The cache keeps prices/);
  assert.match(block, /src\/cache\.ts:2-2/);
  assert.match(block, /ttlMs = 300_000/);
  assert.ok(!block.includes('F2'));
  assert.equal(findingsBlock([], []), '');
  for (const directive of ['[F3]', 'author-claim', 'attribute', 'Do not invent ids'])
    assert.ok(FINDINGS_WRITER_DIRECTIVE.includes(directive), directive);
});

void test('finding references become citation chips; unknown ones are removed', () => {
  const findings = [{ id: 'F1', kind: 'fact' as const, claim: 'c', citations: [cite('src/cache.ts', 2, 4)] }];
  assert.equal(
    findingMarkdown('The TTL is five minutes [F1]. Not [F9]. `[F1]` stays.', findings),
    'The TTL is five minutes [cache.ts:2](#gnosis-finding:F1). Not. `[F1]` stays.'
  );
  assert.equal(findingMarkdown('```\n[F1]\n```', findings), '```\n[F1]\n```');
  assert.equal(
    citationUrl(findings[0].citations[0], 'https://github.com/acme/shop/pull/7'),
    `https://github.com/acme/shop/blob/${HEAD}/src/cache.ts#L2-L4`
  );
  assert.equal(citationUrl(findings[0].citations[0], undefined), undefined);
});

void test('a local Update keeps the findings its kept sections cite, under the same ids', () => {
  const previous = [
    { id: 'F1', kind: 'fact', claim: 'Unused.', citations: [cite('src/other.ts', 1, 1)] },
    { id: 'F3', kind: 'fact', claim: 'The TTL is five minutes.', citations: [cite('src/cache.ts', 2, 2)] },
  ];
  const kept = carriedFindings(previous, [{ narrative: 'The TTL is five minutes [F3].' }]);
  assert.deepEqual(
    kept.map((f) => f.id),
    ['F3']
  );
  // The kept section's chip still opens the same file and line.
  assert.equal(
    findingMarkdown('The TTL is five minutes [F3].', kept),
    'The TTL is five minutes [cache.ts:2](#gnosis-finding:F3).'
  );
  assert.equal(
    citationUrl(kept[0].citations[0], 'https://github.com/acme/shop/pull/7'),
    `https://github.com/acme/shop/blob/${HEAD}/src/cache.ts#L2`
  );
  // New findings are numbered after the highest carried id.
  assert.equal(nextFindingNumber(kept), 4);
  assert.equal(nextFindingNumber([]), 1);
  const numbered = renumberFindings([{ findings: [finding()], sources: [] }], nextFindingNumber(kept));
  assert.equal(numbered[0].findings[0].id, 'F4');
});

void test('a chip after sentence punctuation moves before it', () => {
  const findings = [{ id: 'F1', kind: 'fact' as const, claim: 'c', citations: [cite('src/cache.ts', 2, 2)] }];
  assert.equal(
    findingMarkdown('The TTL is five minutes. [F1] Next.', findings),
    'The TTL is five minutes [cache.ts:2](#gnosis-finding:F1). Next.'
  );
  // A Markdown link whose text looks like a reference is a link.
  assert.equal(findingMarkdown('See [F1](https://example.com).', findings), 'See [F1](https://example.com).');
});

void test('without findings, [F5] is plain text everywhere', () => {
  const text = 'Pressing [F5] now reloads the page.';
  assert.equal(findingMarkdown(text, []), text);
  assert.equal(findingMarkdown(text, undefined), text);
  assert.equal(explanationMarkdown(text, {}), text);
  assert.equal(plainTermText(text), text);
  // With findings, references go from plain text (chat, search, the explainer).
  assert.equal(plainTermText('Five minutes [F1].', undefined, [{ id: 'F1' }]), 'Five minutes.');
  assert.equal(
    explanationMarkdown('Five minutes [F1].', {
      findings: [{ id: 'F1', kind: 'fact', claim: 'c', citations: [cite('src/cache.ts', 2, 2)] }],
    }),
    'Five minutes [cache.ts:2](#gnosis-finding:F1).'
  );
});

void test('a run of chips moves as a group, only after a sentence ends', () => {
  const findings = [
    { id: 'F1', kind: 'fact' as const, claim: 'c', citations: [cite('src/cache.ts', 2, 2)] },
    { id: 'F2', kind: 'fact' as const, claim: 'c', citations: [cite('src/jobs.ts', 7, 7)] },
  ];
  assert.equal(
    findingMarkdown('Five minutes. [F1] [F2] Next.', findings),
    'Five minutes [cache.ts:2](#gnosis-finding:F1) [jobs.ts:7](#gnosis-finding:F2). Next.'
  );
  // A list marker and an abbreviation are not sentence ends: the chip stays where it is.
  assert.equal(findingMarkdown('1. [F1] first', findings), '1. [cache.ts:2](#gnosis-finding:F1) first');
  assert.equal(findingMarkdown('Some, e.g. [F1] this.', findings), 'Some, e.g. [cache.ts:2](#gnosis-finding:F1) this.');
  assert.equal(findingMarkdown('(see above). [F1]', findings), '(see above). [cache.ts:2](#gnosis-finding:F1)');
});

void test('an Update numbers new findings past every previous id and kept reference', () => {
  const previous = [
    { id: 'F2', kind: 'fact', claim: 'One.', citations: [cite('src/cache.ts', 2, 2)] },
    { id: 'F6', kind: 'open-question', claim: 'Who calls it?', citations: [] },
  ];
  assert.equal(nextFindingNumber(previous), 7);
  assert.equal(nextFindingNumber(previous, ['Kept text cites [F9].']), 10);
  assert.equal(nextFindingNumber('junk', []), 1);
  // A reused summary carries the findings it cites.
  const kept = carriedFindings(previous, [
    { narrative: 'Unrelated.' },
    { narrative: 'The summary says five minutes [F2].' },
  ]);
  assert.deepEqual(
    kept.map((f) => f.id),
    ['F2']
  );
});
