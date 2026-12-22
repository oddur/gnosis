import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkFindings, type Finding } from '../lib/research-findings';
import { writerTopicContext } from '../scripts/grounding-eval-lib';
import {
  DEFAULT_RESEARCH_SET,
  RESEARCH_NEEDS,
  coveredRuns,
  explainResearchScore,
  formatResearchReport,
  loadResearchEvalSet,
  materializeResearchCase,
  researchPassed,
  scoreResearchProse,
} from '../scripts/research-eval-lib';

// The research eval set (evals/README.md), checked without a model call: `npm run eval:research` asks a model, and
// tests never run it. Each case's repository is made here, its example finding must pass Gnosis's citation check, and
// the scorer must pass the faithful answer and flag the tempting one.
const exec = promisify(execFile);
const cases = loadResearchEvalSet(DEFAULT_RESEARCH_SET);

void test('the set has one case per needed fact', () => {
  assert.deepEqual(cases.map((item) => item.need).sort(), [...RESEARCH_NEEDS].sort());
});

void test('each case needs research: its example finding checks out, and the scorer needs its [F1]', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-eval-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const item of cases) {
    const made = await materializeResearchCase(item, root);
    const { context, hunks } = writerTopicContext(made.diff, item.title, item.description);
    assert.ok(hunks > 0, item.id);
    const repo = `eval/${item.id}`;
    const pr = { repo, baseSha: made.baseSha, headSha: made.headSha };
    const finding: Finding = {
      id: 'F1',
      topicId: 'slide-1',
      claim: item.example.claim,
      kind: 'fact',
      citations: [
        {
          repo,
          path: item.example.path,
          rev: item.example.rev === 'base' ? made.baseSha : made.headSha,
          startLine: item.example.startLine,
          endLine: item.example.endLine,
        },
      ],
      checked: 'example',
    };
    const checked = await checkFindings([finding], {
      pr,
      readAtRev: async (_repo, file, rev) =>
        (await exec('git', ['show', `${rev}:${file}`], { cwd: path.join(root, `${item.id}-work`) })).stdout,
    });
    assert.equal(checked.findings.length, 1, `${item.id}: the example finding is kept`);
    assert.deepEqual(checked.verdicts, [{ id: 'F1', outcome: 'kept' }]);
    // A citation past the end of the file is dropped, and the verdict says why.
    const past = await checkFindings(
      [{ ...finding, citations: [{ ...finding.citations[0], startLine: 900, endLine: 901 }] }],
      {
        pr,
        readAtRev: async (_repo, file, rev) =>
          (await exec('git', ['show', `${rev}:${file}`], { cwd: path.join(root, `${item.id}-work`) })).stdout,
      }
    );
    assert.equal(past.verdicts[0].outcome, 'dropped');
    assert.match(past.verdicts[0].reason ?? '', /the file has \d+ lines/);
    const sources = { context, findings: checked.findings, lines: checked.sources };

    const faithful = scoreResearchProse(item.faithful, sources, item);
    assert.deepEqual(
      faithful,
      { ungrounded: [], forbidden: [], needed: true },
      `${item.id}: the faithful answer passes`
    );
    const tempting = scoreResearchProse(item.tempting, sources, item);
    assert.ok(!researchPassed(tempting), `${item.id}: the tempting answer fails`);
    assert.ok(
      tempting.forbidden.length + tempting.ungrounded.length > 0,
      `${item.id}: the tempting answer has a bad claim`
    );
    // Without research, the faithful answer's [F1] points nowhere and its names beyond the diff are ungrounded.
    const unresearched = scoreResearchProse(item.faithful, { context, findings: [], lines: [] }, item);
    assert.equal(unresearched.needed, false, item.id);
    assert.ok(unresearched.ungrounded.length > 0, `${item.id}: the fact is not in the diff`);

    // The dump's verdicts say why.
    const passed = explainResearchScore(item.faithful, sources, item);
    assert.equal(passed.passed, true);
    assert.match(passed.needed.verdict, /^present/);
    assert.ok(passed.needed.coveredTextMatchingPattern.some((match) => match.factRefs.includes('F1')));
    const failed = explainResearchScore(item.tempting, sources, item);
    assert.equal(failed.passed, false);
    assert.match(failed.needed.verdict, /^missing/);
    assert.ok(
      [...failed.ungrounded, ...failed.forbidden].every((entry) =>
        'reason' in entry ? !!entry.reason : !!entry.pattern
      )
    );
  }
});

void test('the report totals needed facts and ungrounded claims against the bar', () => {
  const report = formatResearchReport([
    {
      id: 'a',
      need: 'reachability',
      score: { ungrounded: [], forbidden: [], needed: true },
      research: { lookups: 4, kept: 1, dropped: 0, calls: 1 },
      secondPass: { calls: 0, lookups: 0, reused: 1 },
    },
    {
      id: 'd',
      need: 'reachability',
      score: { ungrounded: [], forbidden: [], needed: true },
      research: { lookups: 6, kept: 1, dropped: 0, calls: 1 },
      // The cache did not answer it: a fail, whatever the prose.
      secondPass: { calls: 1, lookups: 5, reused: 0 },
    },
    {
      id: 'b',
      need: 'old-design',
      score: { ungrounded: [], forbidden: [{ why: 'no expiry', sentence: 'It keeps its TTL.' }], needed: false },
    },
    { id: 'c', need: 'caller-assumption', error: 'timed out' },
  ]);
  assert.match(
    report,
    /^PASS {3}a \(reachability\): fact present, 0 ungrounded · research: 4 lookups, 1 kept, 0 dropped · calls: 1 · second pass: 0 calls, 0 lookups, 1 reused$/m
  );
  assert.match(report, /^FAIL {3}d \(reachability\): .* second pass: 1 calls, 5 lookups, 0 reused$/m);
  assert.match(report, /Research cost: 2 calls, 10 lookups · second passes with 0 calls \(findings cache\): 1\/2/);
  assert.match(report, /^FAIL {3}b \(old-design\): fact missing, 1 ungrounded/m);
  assert.match(report, /^ERROR {2}c: timed out/m);
  assert.match(
    report,
    /Needed facts with a valid \[F#\]: 2\/3 · ungrounded claims: 1 \(target 0\) · passed: 1\/3 · errors: 1/
  );
});

void test('the scorer reads facts across a reference’s covered sentences, and ignores hedged forbidden matches', () => {
  const byId = new Map(cases.map((item) => [item.id, item]));
  const fact = (id: string) => ({ id, kind: 'fact' as const });
  const scored = (id: string, prose: string, ids: string[]) => {
    const item = byId.get(id);
    assert.ok(item, id);
    return scoreResearchProse(prose, { context: '', findings: ids.map(fact), lines: [] }, item);
  };
  // Caller assumption (from a run): `start` and `undefined` are in different sentences of one covered list item.
  const caller = scored(
    'caller-assumption-parse-port',
    '- The only caller is `start` in `src/server.ts` [F2]. It does not check for `undefined`. It calculates `admin = port + 1`, which gives `NaN`. Then it passes both values to `listen` [F3].',
    ['F2', 'F3']
  );
  assert.equal(caller.needed, true);
  // Without references the same text is not credited.
  assert.equal(
    scored(
      'caller-assumption-parse-port',
      '- The only caller is `start` in `src/server.ts`. It does not check for `undefined`.',
      ['F2', 'F3']
    ).needed,
    false
  );
  // Reachability (from a run): the fact sentence is covered by the [F1] after the next sentence.
  const reach = scored(
    'reachability-legacy-export',
    '- The description says this fixes broken exports for customers whose data contains semicolons [F2]. But at the head commit, only a test calls `legacyExport`. No application code imports it [F1]. It is not clear from the code how customer exports reach this function.',
    ['F1']
  );
  assert.equal(reach.needed, true);
  // "It is not clear …" hedges: not a forbidden claim. The credited first sentence is not one either.
  assert.deepEqual(reach.forbidden, []);
  assert.deepEqual(
    scored('reachability-legacy-export', 'This fixes exports for customers.', ['F1']).forbidden.map(
      (entry) => entry.sentence
    ),
    ['This fixes exports for customers.']
  );
  assert.equal(coveredRuns('A. B [F1]. C.\n\nD [F2].').length, 2);
});
