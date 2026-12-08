import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { researchText, verificationNote } from '../lib/explanation-verification';
import { emptyGroundingStats } from '../lib/explanation-grounding-pass';
import { createFindingsCache, normalizeQuestion, type CacheRecord, type FindingsStorage } from '../lib/research-cache';
import type { BlobIds, RawFindings, ReadAtRev, RunResearch } from '../lib/research-findings';
import {
  researchActivityNote,
  researchMode,
  researchTier,
  runTopicResearch,
  SMALL_CHANGE_LOOKUPS,
  type ResearchChange,
  type ResearchDeps,
  type ResearchTopicInput,
} from '../lib/research-pipeline';
import { MAX_OPEN_QUESTIONS, PLANNER_OPEN_QUESTIONS_DIRECTIVE, normalizeOpenQuestions } from '../lib/research-prompt';

// Research's cost (lib/research-pipeline.ts `researchTier`) and the findings cache (lib/research-cache.ts): which PRs
// are researched and how, and how answers are reused across PRs and regenerations. Stubbed providers only.

const REPO = 'acme/shop';
const sha = (c: string) => c.repeat(40);
const [A, B, C, D, E, F] = ['a', 'b', 'c', 'd', 'e', 'f'].map(sha);
const CACHE_V1 = 'export class PriceCache {\n  ttlMs = 300_000;\n}\n';
const CACHE_V2 = 'export class PriceCache {\n  ttlMs = 600_000;\n  maxEntries = 10;\n}\n';
const WARM = 'export function warmPrices(cache: PriceCache) {\n  cache.refreshAll();\n}\n';

/** Files per commit; blob ids are the content's hash, as Git's would be for equal content. */
const tree: Partial<Record<string, Partial<Record<string, string>>>> = {
  [A]: { 'src/cache.ts': CACHE_V1, 'src/jobs/warm.ts': WARM },
  [B]: { 'src/cache.ts': CACHE_V1, 'src/jobs/warm.ts': WARM },
  // Another PR whose files are the same as A/B.
  [C]: { 'src/cache.ts': CACHE_V1, 'src/jobs/warm.ts': WARM },
  [D]: { 'src/cache.ts': CACHE_V1, 'src/jobs/warm.ts': WARM },
  // A later head where the cited file changed.
  [E]: { 'src/cache.ts': CACHE_V2, 'src/jobs/warm.ts': WARM },
};
const blob = (text: string) => createHash('sha1').update(text).digest('hex');
const readAtRev: ReadAtRev = (repo, path, rev) =>
  Promise.resolve(repo.toLowerCase() === REPO ? tree[rev]?.[path] : undefined);
const blobIds: BlobIds = (_pr, rev, paths) =>
  Promise.resolve(
    new Map(
      paths.flatMap((path) => {
        const text = tree[rev]?.[path];
        return text !== undefined ? [[path, blob(text)] as const] : [];
      })
    )
  );

const pr = (baseSha: string, headSha: string) => ({ repo: REPO, baseSha, headSha, title: 'Cache prices' });
const LARGE: ResearchChange = { lines: 900, paths: ['src/cache.ts', 'src/jobs/warm.ts'] };

const topic = (id: string, questions: string[], files = ['src/cache.ts']): ResearchTopicInput => ({
  id,
  title: `Topic ${id}`,
  narrativeBrief: 'Explain it.',
  files,
  openQuestions: questions,
});

const fact = (rev: string, question = 1, line = 2) => ({
  id: `F${question}`,
  claim: `Answer ${question}: the TTL is set on line ${line}.`,
  kind: 'fact',
  citations: [{ repo: REPO, path: 'src/cache.ts', rev, startLine: line, endLine: line }],
  checked: 'read src/cache.ts',
  question,
});

/** A stub researcher: answers each question with a fact citing the head's src/cache.ts; counts its calls. */
function researcher(answer?: (questions: readonly string[], rev: string) => unknown[]) {
  const calls: { topic: string; questions: string[]; maxLookups: number; content: string }[] = [];
  const runResearch: RunResearch = (t, questions, options) => {
    calls.push({ topic: t.id, questions: [...questions], maxLookups: options.maxLookups, content: options.content });
    const findings = answer
      ? answer(questions, options.pr.headSha)
      : questions.map((_, index) => fact(options.pr.headSha, index + 1));
    return Promise.resolve<RawFindings>({ output: JSON.stringify({ findings }), lookups: 3 });
  };
  return { calls, runResearch };
}

function memoryStorage(): FindingsStorage & { text?: string; writes: number } {
  const storage = {
    text: undefined as string | undefined,
    writes: 0,
    read: () => Promise.resolve(storage.text),
    write: (text: string) => {
      storage.text = text;
      storage.writes++;
      return Promise.resolve();
    },
  };
  return storage;
}

const deps = (stub: { runResearch: RunResearch }, cache = createFindingsCache(memoryStorage())): ResearchDeps => ({
  runResearch: stub.runResearch,
  readAtRev,
  blobIds,
  cache,
});

// ── The setting's default ───────────────────────────────────────────────────

void test('the setting is Automatic when unset; an explicit Off is kept', () => {
  assert.equal(researchMode(undefined), 'automatic');
  assert.equal(researchMode(null), 'automatic');
  assert.equal(researchMode('automatic'), 'automatic');
  assert.equal(researchMode('off'), 'off');
});

// ── Tiers ───────────────────────────────────────────────────────────────────

void test('the tier follows the PR’s size, what it changes, and its open questions', () => {
  const code = ['src/cache.ts'];
  assert.deepEqual(researchTier({ lines: 12, paths: code }, 1, 1), { kind: 'skip', reason: 'tiny' });
  assert.deepEqual(researchTier({ lines: 39, paths: code }, 2, 2), { kind: 'skip', reason: 'tiny' });
  // Only docs, config or tests: skipped at any size.
  assert.deepEqual(researchTier({ lines: 3000, paths: ['README.md', 'tsconfig.json', 'tests/cache.test.ts'] }, 6, 4), {
    kind: 'skip',
    reason: 'docs-only',
  });
  assert.deepEqual(researchTier({ lines: 3000, paths: code }, 6, 0), { kind: 'skip', reason: 'no-questions' });
  // Small: one call for every topic.
  assert.deepEqual(researchTier({ lines: 40, paths: code }, 1, 1), { kind: 'combined', lookups: SMALL_CHANGE_LOOKUPS });
  assert.deepEqual(researchTier({ lines: 399, paths: code }, 3, 3), { kind: 'combined', lookups: 6 });
  assert.deepEqual(researchTier({ lines: 30, paths: code }, 3, 3), { kind: 'combined', lookups: 6 });
  // Medium and large: per topic, with today's budgets.
  assert.deepEqual(researchTier({ lines: 400, paths: code }, 3, 3), { kind: 'per-topic', lookups: 15 });
  assert.deepEqual(researchTier({ lines: 100, paths: code }, 4, 2), { kind: 'per-topic', lookups: 15 });
  assert.deepEqual(researchTier({ lines: 5000, paths: code }, 7, 7), { kind: 'per-topic', lookups: 25 });
  assert.deepEqual(researchTier({ lines: 900, paths: code }, 1, 1), { kind: 'per-topic', lookups: 10 });
  // Without the PR's size, per topic, as before.
  assert.deepEqual(researchTier(undefined, 1, 1), { kind: 'per-topic', lookups: 10 });
});

void test('a tiny or docs-only PR makes no research call, and says why', async () => {
  const stub = researcher();
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  const tiny = await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: deps(stub),
    change: { lines: 12, paths: ['src/cache.ts'] },
  });
  assert.equal(tiny.summary.skipped, 'tiny');
  assert.equal(researchActivityNote(tiny.summary), 'Skipped: a small change');
  assert.equal(researchText(tiny.summary), 'Research was skipped: the change is small');
  const docs = await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: deps(stub),
    change: { lines: 800, paths: ['docs/cache.md', 'package.json'] },
  });
  assert.equal(docs.summary.skipped, 'docs-only');
  assert.equal(researchActivityNote(docs.summary), 'Skipped: only docs, config or tests changed');
  assert.equal(researchText(docs.summary), 'Research was skipped: only docs, config or tests changed');
  // Even with no research tools, the size rule is the reason given.
  assert.equal(
    (await runTopicResearch({ topics, pr: pr(A, B), deps: undefined, change: { lines: 5, paths: ['src/a.ts'] } }))
      .summary.skipped,
    'tiny'
  );
  assert.equal(stub.calls.length, 0);
});

void test('a small PR makes one call, with about 6 lookups, for every topic’s questions', async () => {
  const stub = researcher((questions, rev) =>
    [
      fact(rev, 1, 2),
      { ...fact(rev, 2, 1), citations: [{ repo: REPO, path: 'src/jobs/warm.ts', rev, startLine: 1, endLine: 2 }] },
      // No question number: it goes to the first topic whose files it cites.
      {
        ...fact(rev, 3, 1),
        id: 'F3',
        question: undefined,
        citations: [{ repo: REPO, path: 'src/jobs/warm.ts', rev, startLine: 2, endLine: 2 }],
      },
    ].slice(0, questions.length + 1)
  );
  const outcome = await runTopicResearch({
    topics: [
      topic('slide-1', ['Who reads ttlMs?']),
      topic('slide-2', []),
      topic('slide-3', ['Is warmPrices reachable?'], ['src/jobs/warm.ts']),
    ],
    pr: pr(A, B),
    deps: deps(stub),
    change: { lines: 120, paths: ['src/cache.ts', 'src/jobs/warm.ts'] },
  });
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].maxLookups, 6);
  assert.deepEqual(stub.calls[0].questions, ['Who reads ttlMs?', 'Is warmPrices reachable?']);
  // Both topics are in the one message, their questions numbered across them.
  assert.match(
    stub.calls[0].content,
    /<topic title="Topic slide-1">[\s\S]*1\. Who reads ttlMs\?[\s\S]*<topic title="Topic slide-3">[\s\S]*2\. Is warmPrices reachable\?/
  );
  assert.deepEqual(
    (outcome.findings.get('slide-1') ?? []).map((f) => [f.id, f.citations[0].path]),
    [['F1', 'src/cache.ts']]
  );
  assert.deepEqual(
    (outcome.findings.get('slide-3') ?? []).map((f) => [f.id, f.citations[0].path]),
    [
      ['F2', 'src/jobs/warm.ts'],
      ['F3', 'src/jobs/warm.ts'],
    ]
  );
  assert.equal(outcome.summary.topics, 2);
  assert.equal(outcome.summary.calls, 1);
  assert.equal(researchActivityNote(outcome.summary), '2 topics · 3 lookups · 3 findings');
});

void test('a large PR keeps one call per topic with today’s budgets', async () => {
  const stub = researcher();
  const many = Array.from({ length: 7 }, (_, i) => topic(`slide-${i + 1}`, [`Question ${i + 1}?`]));
  const outcome = await runTopicResearch({
    topics: many,
    pr: pr(A, B),
    deps: deps(stub),
    change: { lines: 3000, paths: ['src/cache.ts'] },
  });
  assert.equal(stub.calls.length, 7);
  assert.ok(stub.calls.every((call) => call.maxLookups === 25));
  assert.equal(outcome.summary.calls, 7);
});

// ── The planner's directive ────────────────────────────────────────────────

void test('the planner asks only questions that matter for understanding, at most 3 per topic, none when the diff answers', () => {
  assert.match(PLANNER_OPEN_QUESTIONS_DIRECTIVE, /at most 3/);
  for (const need of [/callers/, /reachable/, /old behaviour/, /PR description claims/])
    assert.match(PLANNER_OPEN_QUESTIONS_DIRECTIVE, need);
  assert.match(PLANNER_OPEN_QUESTIONS_DIRECTIVE, /Return \[\] when the diff answers it/);
  assert.match(PLANNER_OPEN_QUESTIONS_DIRECTIVE, /anything the diff already shows/);
  assert.equal(MAX_OPEN_QUESTIONS, 3);
  assert.deepEqual(normalizeOpenQuestions(['a?', 'b?', 'c?', 'd?']), ['a?', 'b?', 'c?']);
});

// ── The findings cache ─────────────────────────────────────────────────────

void test('a regeneration at the same commits reuses everything, with zero research calls', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [
    topic('slide-1', ['Who reads ttlMs?', 'What did the old TTL do?']),
    topic('slide-2', ['Is warmPrices reachable?'], ['src/jobs/warm.ts']),
  ];
  const first = await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  assert.equal(first.summary.reused, undefined);

  const again = await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2, 'no new research call');
  assert.equal(again.summary.calls, undefined);
  assert.deepEqual([again.summary.topics, again.summary.reused, again.summary.lookups], [2, 2, 0]);
  // The same checked findings, numbered the same way.
  const claims = (outcome: typeof first) =>
    [...outcome.findings.entries()].map(([id, list]) => [id, list.map((f) => [f.id, f.claim])]);
  assert.deepEqual(claims(again), claims(first));
  assert.deepEqual(again.sources.get('slide-1')?.[0], {
    id: 'F1',
    kind: 'fact',
    path: 'src/cache.ts',
    text: '  ttlMs = 300_000;',
  });
  assert.equal(researchActivityNote(again.summary), '2 topics · 2 reused · 3 findings');
  assert.equal(
    researchText(again.summary),
    'Researched 2 topics, all reused from earlier research with no new lookups; 3 findings kept, 0 dropped'
  );

  // The planner worded the questions differently: the same topic files at the same commits still answer it.
  const reworded = [
    topic('slide-1', ['Which code reads ttlMs?']),
    topic('slide-2', ['Can warmPrices run?'], ['src/jobs/warm.ts']),
  ];
  const third = await runTopicResearch({ topics: reworded, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  assert.equal(third.summary.reused, 2);
});

void test('a cached answer is reused on another PR when the cited files are unchanged, and checked again there', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [
    topic('slide-1', ['Who reads ttlMs?']),
    topic('slide-2', ['Is warmPrices reachable?'], ['src/jobs/warm.ts']),
  ];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);

  // Another PR (C..D), same blob for src/cache.ts at its head: hit, with the citation moved to D. The other question
  // (slide-2's, asked in other words here) is a miss and goes to the model alone.
  const next = [
    topic('slide-1', ['Who reads `ttlMs`']),
    topic('slide-2', ['Who calls warmPrices?'], ['src/jobs/warm.ts']),
  ];
  const other = await runTopicResearch({ topics: next, pr: pr(C, D), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 3);
  assert.deepEqual(stub.calls[2].questions, ['Who calls warmPrices?']);
  const reused = other.findings.get('slide-1')?.[0];
  assert.equal(reused?.citations[0].rev, D);
  assert.equal(other.summary.reused, 1);
  assert.equal(researchActivityNote(other.summary), '2 topics · 1 reused · 1 new (3 lookups) · 2 findings');
  assert.equal(
    researchText(other.summary),
    'Researched 2 topics (1 reused from earlier research, 1 new) with 3 lookups; 2 findings kept, 0 dropped'
  );
  const note = verificationNote({
    head: D,
    base: C,
    context: {},
    grounding: emptyGroundingStats(),
    research: true,
    researchRun: other.summary,
  });
  assert.match(note, /Researched 2 topics \(1 reused from earlier research, 1 new\) with 3 lookups/);
});

void test('a changed cited file invalidates the cached answer', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  // At E, src/cache.ts has another blob: a miss, so the model researches it again.
  const changed = await runTopicResearch({ topics, pr: pr(A, E), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  assert.equal(changed.summary.reused, undefined);
  assert.equal(changed.findings.get('slide-1')?.[0].citations[0].rev, E);
});

void test('a cached finding that fails the citation check again is dropped, and its question researched', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  // F claims the same blob, but the file cannot be read there: the re-check fails closed.
  const lying: BlobIds = (_pr, rev, paths) =>
    rev === F
      ? Promise.resolve(new Map(paths.map((path) => [path, blob(tree[B]?.[path] ?? '')])))
      : blobIds(_pr, rev, paths);
  const readOnlyKnown: ReadAtRev = (repo, path, rev) =>
    rev === F ? Promise.resolve(undefined) : readAtRev(repo, path, rev);
  const outcome = await runTopicResearch({
    topics,
    pr: pr(A, F),
    deps: { runResearch: stub.runResearch, readAtRev: readOnlyKnown, blobIds: lying, cache },
    change: LARGE,
  });
  assert.equal(stub.calls.length, 2, 'the question went to the model');
  assert.equal(outcome.summary.reused, undefined);
  // The model's new answer cites F, which cannot be read either: nothing stale survives.
  assert.equal(outcome.findings.size, 0);
});

void test('without blob ids or a cache, nothing is reused; open questions are reused only at the same commits', async () => {
  const stub = researcher((questions) =>
    questions.map((question, index) => ({
      id: `F${index + 1}`,
      claim: `Unsure: ${question}`,
      kind: 'open-question',
      question: index + 1,
    }))
  );
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  const same = await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 1);
  assert.deepEqual(
    same.openQuestions.map((q) => q.claim),
    ['Unsure: Who reads ttlMs?']
  );
  // Another PR: an open question proves nothing about its code, so it is asked again.
  await runTopicResearch({ topics, pr: pr(C, D), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  // No blob ids: no reuse even at the same commits.
  await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: { runResearch: stub.runResearch, readAtRev, cache },
    change: LARGE,
  });
  assert.equal(stub.calls.length, 3);
});

void test('findings citing another repository are not cached', async () => {
  let calls = 0;
  const runResearch: RunResearch = () => {
    calls++;
    const cited = {
      ...fact(B),
      citations: [{ repo: 'acme/limits', path: 'src/limit.ts', rev: C, startLine: 1, endLine: 1 }],
    };
    return Promise.resolve({
      output: JSON.stringify({ findings: [cited] }),
      lookups: 2,
      revs: [{ repo: 'acme/limits', rev: C }],
    });
  };
  const otherRepo: ReadAtRev = (repo, path, rev) =>
    repo === 'acme/limits' && rev === C ? Promise.resolve('export const LIMIT = 5;\n') : readAtRev(repo, path, rev);
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  const first = await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: { runResearch, readAtRev: otherRepo, blobIds, cache },
    change: LARGE,
  });
  assert.equal(first.findings.get('slide-1')?.length, 1);
  assert.deepEqual(await cache.stats(), { records: 0, bytes: 0 });
  await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: { runResearch, readAtRev: otherRepo, blobIds, cache },
    change: LARGE,
  });
  assert.equal(calls, 2);
});

void test('the cache persists, is least-recently-used past its cap, and clears', async () => {
  const storage = memoryStorage();
  const record = (question: string): CacheRecord => ({
    repo: REPO,
    base: A,
    head: B,
    question: normalizeQuestion(question),
    files: ['src/cache.ts'],
    findings: [],
  });
  const cache = createFindingsCache(storage, { maxRecords: 2 });
  await cache.put([record('One?'), record('Two?')]);
  await cache.used([record('One?')]);
  await cache.put([record('Three?')]);
  // "Two" was used least recently: it went.
  assert.equal((await cache.forQuestion(REPO, 'Two?')).length, 0);
  assert.equal((await cache.forQuestion('ACME/shop', 'one')).length, 1);
  // A new cache reads the same storage.
  const reopened = createFindingsCache(storage, { maxRecords: 2 });
  assert.equal((await reopened.stats()).records, 2);
  assert.equal((await reopened.forQuestion(REPO, 'Three')).length, 1);
  // A byte cap evicts too.
  const tiny = createFindingsCache(memoryStorage(), { maxBytes: JSON.stringify(record('One?')).length + 10 });
  await tiny.put([record('One?'), record('Two?')]);
  assert.equal((await tiny.stats()).records, 1);
  await reopened.clear();
  assert.equal((await createFindingsCache(storage).stats()).records, 0);
  // Malformed storage reads as empty.
  assert.equal(
    (await createFindingsCache({ read: () => Promise.resolve('{nope'), write: () => Promise.resolve() }).stats())
      .records,
    0
  );
  assert.equal(normalizeQuestion('  Who reads `ttlMs`?  '), 'who reads ttlms');
});

void test('with the setting on but sections written in one pass, the note says research needs parallel sections', () => {
  const summary = {
    topics: 0,
    planned: 0,
    lookups: 0,
    kept: 0,
    dropped: 0,
    downgraded: 0,
    skipped: 'single-pass' as const,
  };
  assert.equal(researchActivityNote(summary), 'Needs “Write sections in parallel”; written without research');
  const note = verificationNote({
    context: {},
    grounding: emptyGroundingStats(),
    research: true,
    researchRun: summary,
  });
  assert.match(note, /Research was skipped: it needs “Write sections in parallel”\./);
  assert.ok(!/No research step/.test(note));
});
