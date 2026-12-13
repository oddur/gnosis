import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { researchText, verificationNote } from '../lib/explanation-verification';
import { emptyGroundingStats } from '../lib/explanation-grounding-pass';
import {
  cachedAnswers,
  createFindingsCache,
  normalizeQuestion,
  type CacheRecord,
  type FindingsStorage,
} from '../lib/research-cache';
import type { BlobIds, RawFindings, ReadAtRev, RunResearch } from '../lib/research-findings';
import {
  researchActivityNote,
  researchMode,
  researchTier,
  RESEARCH_TIMEOUT_MS,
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
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(sha);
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
  // Lines only, so the planner can be told before it plans: many topics do not lift a tiny change.
  assert.deepEqual(researchTier({ lines: 39, paths: code }, 6, 6), { kind: 'skip', reason: 'tiny' });
  // Only docs, config or tests: skipped at any size.
  assert.deepEqual(researchTier({ lines: 3000, paths: ['README.md', 'tsconfig.json', 'tests/cache.test.ts'] }, 6, 4), {
    kind: 'skip',
    reason: 'docs-only',
  });
  assert.deepEqual(researchTier({ lines: 3000, paths: code }, 6, 0), { kind: 'skip', reason: 'no-questions' });
  // Small: one call for every topic.
  assert.deepEqual(researchTier({ lines: 40, paths: code }, 1, 1), { kind: 'combined', lookups: SMALL_CHANGE_LOOKUPS });
  assert.deepEqual(researchTier({ lines: 399, paths: code }, 3, 3), { kind: 'combined', lookups: 6 });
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
  assert.match(researchActivityNote(tiny.summary), /small change/);
  assert.match(researchText(tiny.summary), /skipped/);
  const docs = await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: deps(stub),
    change: { lines: 800, paths: ['docs/cache.md', 'package.json'] },
  });
  assert.equal(docs.summary.skipped, 'docs-only');
  assert.match(researchActivityNote(docs.summary), /docs, config or tests/);
  assert.match(researchText(docs.summary), /docs, config or tests/);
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
  assert.match(researchActivityNote(outcome.summary), /2 topics · 3 lookups/);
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

// ── The findings cache: the previous run at the same commits ─────────────────

const TWO_TOPICS = [
  topic('slide-1', ['Who reads ttlMs?', 'What did the old TTL do?']),
  topic('slide-2', ['Is warmPrices reachable?'], ['src/jobs/warm.ts']),
];
const ids = (outcome: Awaited<ReturnType<typeof runTopicResearch>>) =>
  [...outcome.findings.entries()].map(([id, list]) => [id, list.map((f) => [f.id, f.claim])]);

void test('a regeneration at the same commits reuses everything, with zero research calls', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const first = await runTopicResearch({ topics: TWO_TOPICS, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  assert.equal(first.summary.reused, undefined);

  const again = await runTopicResearch({ topics: TWO_TOPICS, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2, 'no new research call');
  assert.equal(again.summary.calls, undefined);
  assert.deepEqual([again.summary.topics, again.summary.reused, again.summary.lookups], [2, 2, 0]);
  assert.deepEqual(ids(again), ids(first));
  assert.match(researchActivityNote(again.summary), /2 reused from the last run/);
  assert.match(researchText(again.summary), /reused from the previous run at this commit/);
});

void test('another head, or another PR, never reuses: each is researched again', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  await runTopicResearch({ topics: TWO_TOPICS, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  // Same base, another head whose cited files are identical: still researched.
  const nextHead = await runTopicResearch({ topics: TWO_TOPICS, pr: pr(A, D), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 4);
  assert.equal(nextHead.summary.reused, undefined);
  // Another PR with identical files.
  await runTopicResearch({ topics: TWO_TOPICS, pr: pr(C, D), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 6);
  assert.equal(nextHead.findings.get('slide-1')?.[0].citations[0].rev, D);
});

void test('an author claim or open question is never reused across PRs', async () => {
  const stub = researcher((questions) =>
    questions.flatMap((question, index) => [
      { id: `F${index * 2 + 1}`, claim: `The description says ${question}`, kind: 'author-claim', question: index + 1 },
      { id: `F${index * 2 + 2}`, claim: `Unsure: ${question}`, kind: 'open-question', question: index + 1 },
    ])
  );
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  const same = await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 1);
  assert.equal(same.findings.get('slide-1')?.[0].kind, 'author-claim');
  assert.equal(same.openQuestions.length, 1);
  const other = await runTopicResearch({ topics, pr: pr(C, D), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  assert.equal(other.summary.reused, undefined);
});

void test('a cached finding never attaches to a topic with other files', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?'])],
    pr: pr(A, B),
    deps: deps(stub, cache),
    change: LARGE,
  });
  // The same question, at the same commits, for a topic about another file: researched, not reused.
  const other = await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?'], ['src/jobs/warm.ts'])],
    pr: pr(A, B),
    deps: deps(stub, cache),
    change: LARGE,
  });
  assert.equal(stub.calls.length, 2);
  assert.equal(other.summary.reused, undefined);
});

void test('a cached finding that fails the citation check again is dropped, and its question researched', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  // The same commits, but the cited file cannot be read now: the re-check fails closed.
  const unreadable: ReadAtRev = () => Promise.resolve(undefined);
  const outcome = await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: { runResearch: stub.runResearch, readAtRev: unreadable, blobIds, cache },
    change: LARGE,
  });
  assert.equal(stub.calls.length, 2, 'the question went to the model');
  assert.equal(outcome.summary.reused, undefined);
  assert.equal(outcome.findings.size, 0);
});

void test('a question with a finding the parser rejected or the check dropped is not cached as answered', async () => {
  const cache = createFindingsCache(memoryStorage());
  let calls = 0;
  const runResearch: RunResearch = (_topic, _questions, options) => {
    calls++;
    const rev = options.pr.headSha;
    return Promise.resolve({
      output: JSON.stringify({
        findings: [
          fact(rev, 1),
          // Question 2: one good finding and one whose lines do not exist.
          fact(rev, 2),
          { ...fact(rev, 2, 90), id: 'F3' },
        ],
      }),
      lookups: 3,
    });
  };
  const topics = [topic('slide-1', ['Who reads ttlMs?', 'What did the old TTL do?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: { runResearch, readAtRev, blobIds, cache }, change: LARGE });
  const questions: string[][] = [];
  const again = await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: {
      runResearch: (t, q, o) => {
        questions.push([...q]);
        return runResearch(t, q, o);
      },
      readAtRev,
      blobIds,
      cache,
    },
    change: LARGE,
  });
  // Only question 2 goes back to the model; question 1's finding is reused.
  assert.deepEqual(questions, [['What did the old TTL do?']]);
  assert.equal(again.findings.get('slide-1')?.length, 3);

  // A finding the parser rejected names no question we can trust: none of the call's questions are cached.
  const rejecting = createFindingsCache(memoryStorage());
  const malformed: RunResearch = (_t, _q, options) =>
    Promise.resolve({ output: JSON.stringify({ findings: [fact(options.pr.headSha, 1), { id: 'bad' }] }), lookups: 1 });
  await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: { runResearch: malformed, readAtRev, blobIds, cache: rejecting },
    change: LARGE,
  });
  assert.equal((await rejecting.stats()).records, 0);
  assert.equal(calls, 2);
});

void test('a reordered or reworded plan reuses only exact matches of question and section', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?', 'What did the old TTL do?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  // Reordered, with one question reworded: the same question is reused, the reworded one is researched.
  const reordered = [topic('slide-1', ['How did the TTL work before?', 'Who reads ttlMs?'])];
  const outcome = await runTopicResearch({ topics: reordered, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  assert.equal(stub.calls.length, 2);
  assert.deepEqual(stub.calls[1].questions, ['How did the TTL work before?']);
  assert.match(outcome.findings.get('slide-1')?.[0].claim ?? '', /^Answer 1:/);
});

void test('two sections with the same files never share answers', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?'])],
    pr: pr(A, B),
    deps: deps(stub, cache),
    change: LARGE,
  });
  // Another section, same files, same question, same commits: researched on its own.
  const other = await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?']), topic('slide-2', ['Who reads ttlMs?'])],
    pr: pr(A, B),
    deps: deps(stub, cache),
    change: LARGE,
  });
  assert.equal(stub.calls.length, 2);
  assert.equal(stub.calls[1].topic, 'slide-2');
  assert.equal(other.summary.reused, 1);
});

void test('a topic keeps its reused findings when the call for its other questions fails', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?'])],
    pr: pr(A, B),
    deps: deps(stub, cache),
    change: LARGE,
  });
  const failing: RunResearch = () => Promise.reject(new Error('rate limited'));
  const outcome = await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?', 'What did the old TTL do?'])],
    pr: pr(A, B),
    deps: { runResearch: failing, readAtRev, blobIds, cache },
    change: LARGE,
  });
  assert.equal(outcome.summary.topics, 1);
  assert.equal(outcome.findings.get('slide-1')?.length, 1);
  // The failure is still reported: every fresh call failed.
  assert.equal(outcome.summary.skipped, 'failed');
  assert.equal(outcome.summary.failed, 1);
  assert.match(researchActivityNote(outcome.summary), /1 failed/);
  assert.match(researchText(outcome.summary), /research failed for 1 topic/);
});

void test('a partly cached topic whose call times out reports the timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?'])],
    pr: pr(A, B),
    deps: deps(stub, cache),
    change: LARGE,
  });
  let started = () => {};
  const calling = new Promise<void>((resolve) => (started = resolve));
  const hanging: RunResearch = () => {
    started();
    return new Promise(() => {});
  };
  const running = runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?', 'What did the old TTL do?'])],
    pr: pr(A, B),
    deps: { runResearch: hanging, readAtRev, blobIds, cache },
    change: LARGE,
  });
  await calling;
  t.mock.timers.tick(RESEARCH_TIMEOUT_MS);
  const outcome = await running;
  assert.equal(outcome.summary.skipped, 'timeout');
  assert.equal(outcome.findings.get('slide-1')?.length, 1);
  assert.match(researchActivityNote(outcome.summary), /stopped at 2 min/);
});

void test('a finding past the cap does not make a call untrusted; the cap is per topic in a combined call', async () => {
  const cache = createFindingsCache(memoryStorage());
  const many = (rev: string, question: number, from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ...fact(rev, question, 1 + (i % 3)),
      id: `F${from + i}`,
      claim: `Q${question} fact ${i}.`,
    }));
  const runResearch: RunResearch = (_t, _q, options) =>
    Promise.resolve({
      output: JSON.stringify({
        findings: [...many(options.pr.headSha, 1, 1, 13), ...many(options.pr.headSha, 2, 20, 12)],
      }),
      lookups: 6,
    });
  const outcome = await runTopicResearch({
    topics: [topic('slide-1', ['Who reads ttlMs?']), topic('slide-2', ['Is warmPrices reachable?'])],
    pr: pr(A, B),
    deps: { runResearch, readAtRev, blobIds, cache },
    change: { lines: 120, paths: ['src/cache.ts'] },
  });
  // 12 per topic: slide-1 loses its 13th, slide-2 keeps all 12.
  assert.equal(outcome.findings.get('slide-1')?.length, 12);
  assert.equal(outcome.findings.get('slide-2')?.length, 12);
  assert.equal(outcome.summary.dropped, 1);
  // Both questions are cached as answered.
  assert.equal((await cache.stats()).records, 2);
});

void test('stale cached findings are counted once each', async () => {
  const cache = createFindingsCache(memoryStorage());
  const shared = {
    claim: 'The TTL is set on line 2.',
    kind: 'fact' as const,
    checked: 'read',
    citations: [
      {
        repo: REPO,
        path: 'src/cache.ts',
        rev: B,
        startLine: 2,
        endLine: 2,
        side: 'head' as const,
        blob: 'f'.repeat(40),
      },
    ],
  };
  const record = (question: string): CacheRecord => ({
    repo: REPO,
    base: A,
    head: B,
    question: normalizeQuestion(question),
    topic: 'slide-1',
    files: ['src/cache.ts'],
    findings: [shared],
  });
  await cache.put([record('One?'), record('Two?')]);
  const answers = await cachedAnswers({ cache, blobIds, readAtRev, pr: pr(A, B) }, [
    { id: 'slide-1', files: ['src/cache.ts'], questions: ['One?', 'Two?'] },
  ]);
  assert.equal(answers.get('slide-1')?.stale, 1);
  assert.equal(answers.get('slide-1')?.answered.size, 0);
});

void test('without blob ids or a cache, nothing is reused', async () => {
  const stub = researcher();
  const cache = createFindingsCache(memoryStorage());
  const topics = [topic('slide-1', ['Who reads ttlMs?'])];
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(stub, cache), change: LARGE });
  await runTopicResearch({
    topics,
    pr: pr(A, B),
    deps: { runResearch: stub.runResearch, readAtRev, cache },
    change: LARGE,
  });
  assert.equal(stub.calls.length, 2);
});

void test('the cache persists, is least-recently-used past its cap, and clears', async () => {
  const storage = memoryStorage();
  const record = (question: string): CacheRecord => ({
    repo: REPO,
    base: A,
    head: B,
    question: normalizeQuestion(question),
    files: ['src/cache.ts'],
    topic: 'slide-1',
    findings: [],
  });
  const at = async (c: typeof cache, question: string) =>
    (await c.forTopic('ACME/shop', A, B, 'slide-1', ['src/cache.ts'])).filter(
      (r) => r.question === normalizeQuestion(question)
    );
  const cache = createFindingsCache(storage, { maxRecords: 2 });
  await cache.put([record('One?'), record('Two?')]);
  await cache.used([record('One?')]);
  await cache.put([record('Three?')]);
  // "Two" was used least recently: it went.
  assert.equal((await at(cache, 'Two?')).length, 0);
  assert.equal((await at(cache, 'one')).length, 1);
  // A new cache reads the same storage.
  const reopened = createFindingsCache(storage, { maxRecords: 2 });
  assert.equal((await reopened.stats()).records, 2);
  assert.equal((await at(reopened, 'Three')).length, 1);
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

void test('single-pass and local explanations say why research was skipped, never "unavailable"', () => {
  const skipped = (reason: 'single-pass' | 'local') => ({
    topics: 0,
    planned: 0,
    lookups: 0,
    kept: 0,
    dropped: 0,
    downgraded: 0,
    skipped: reason,
  });
  const note = (reason: 'single-pass' | 'local') =>
    verificationNote({ context: {}, grounding: emptyGroundingStats(), research: true, researchRun: skipped(reason) });
  assert.match(researchActivityNote(skipped('single-pass')), /Write sections in parallel/);
  assert.match(note('single-pass'), /Write sections in parallel/);
  assert.match(researchActivityNote(skipped('local')), /Needs a PR/);
  assert.match(note('local'), /Research needs a PR/);
  for (const reason of ['single-pass', 'local'] as const) {
    assert.doesNotMatch(note(reason), /No research step|unavailable/);
    assert.doesNotMatch(researchActivityNote(skipped(reason)), /Unavailable/);
  }
});

void test('cross-file research: an answer from the cache still says which finding answered the question', async () => {
  const cache = createFindingsCache(memoryStorage());
  const questions = ['[callers-contract] PriceCache: Do callers still hold?', '[tested] PriceCache: Is it tested?'];
  const topics = [{ ...topic('slide-1', questions), typedQuestions: [
    { kind: 'callers-contract' as const, target: 'PriceCache', question: 'Do callers still hold?' },
    { kind: 'tested' as const, target: 'PriceCache', question: 'Is it tested?' },
  ] }];
  // The first run answers the first question and finds nothing for the second; the second run reuses both.
  const first = researcher((_questions, rev) => [fact(rev, 1)]);
  await runTopicResearch({ topics, pr: pr(A, B), deps: deps(first, cache), change: LARGE, crossFile: {} });
  const second = researcher();
  const outcome = await runTopicResearch({ topics, pr: pr(A, B), deps: deps(second, cache), change: LARGE, crossFile: {} });
  assert.equal(second.calls.length, 0, 'the cache answers the topic whole');
  const [callers, tested] = outcome.coverage?.get('slide-1') ?? [];
  assert.equal(callers.status, 'answered');
  assert.deepEqual(callers.ids, [(outcome.findings.get('slide-1') ?? [])[0]?.id], 'the cached finding’s id, as numbered');
  assert.equal(tested.status, 'open');
});

void test('cross-file research: when every topic with questions is chore or tests, research says so', async () => {
  const stub = researcher();
  const outcome = await runTopicResearch({
    topics: [{ ...topic('slide-1', ['Is it tested?'], ['tests/cache.test.ts']), risk: { lookClosely: false, outside: 0, choreOrTests: true } }],
    pr: pr(A, B),
    deps: deps(stub),
    change: LARGE,
    crossFile: {},
  });
  assert.equal(stub.calls.length, 0);
  assert.equal(outcome.summary.skipped, 'chore-only');
  assert.match(researchActivityNote(outcome.summary), /tests or chores/);
  assert.match(researchText(outcome.summary), /tests or chores/);
});

void test('a web finding is never cached, and an external question with web lookups never reuses an answer found without them', async () => {
  const PAGE = { url: 'https://example.dev/http-caching', finalUrl: 'https://example.dev/http-caching', text: 'A shared cache stores the response until it becomes stale.' };
  const external = '[external] How long may a shared HTTP cache keep a response?';
  const topics = [topic('slide-1', [external])];
  const calls: boolean[] = [];
  const runResearch: RunResearch = (_t, _questions, options) => {
    calls.push(options.web === true);
    const findings = options.web
      ? [{ id: 'F1', kind: 'fact', claim: 'It keeps it until stale.', citations: [], web: [{ url: PAGE.url, quote: 'stores the response until it becomes stale' }], checked: 'read', question: 1 }]
      : [];
    return Promise.resolve<RawFindings>({
      output: JSON.stringify({ findings }),
      lookups: 2,
      ...(options.web ? { web: { pages: [PAGE], searches: 1, refused: 0 } } : {}),
    });
  };
  const cache = createFindingsCache(memoryStorage());
  const run = (web: boolean) =>
    runTopicResearch({
      topics,
      pr: pr(A, B),
      deps: { runResearch, readAtRev, blobIds, cache },
      change: LARGE,
      web: web ? { available: true } : { available: false, reason: 'no checked web search' },
    });
  // Without web lookups, nothing is found: that answer is cached for runs without the web only.
  await run(false);
  await run(false);
  assert.deepEqual(calls, [false]);
  // With them, the question is researched again, and its web finding is not cached.
  const first = await run(true);
  assert.equal(first.findings.get('slide-1')?.[0].web?.[0].url, PAGE.url);
  await run(true);
  assert.deepEqual(calls, [false, true, true]);
});
