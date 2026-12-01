import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markSessionFinished, openedFromTriage, peekSessionState, publishSession, requestSession } from '../lib/session-store';
import { readTriage, resetTriageStore, triageKey, updateTriage } from '../lib/triage-store';
import { mergeTriage, parseTriage, seeTriage } from '../lib/triage';
import type { SessionStep } from '../lib/guided-session';

/** Triage as a PR page sees it (lib/session-store.ts): its bar, Back and Next, and finished PRs. */

const step = (n: number, open = true) => ({ id: `s${n}`, url: `https://github.com/o/r/pull/${n}`, number: n, title: `PR ${n}`, why: '', open });

void test('a PR of the list is marked finished once; others are not Triage’s', () => {
  publishSession({ account: 'me', steps: [step(1), step(2)] });
  markSessionFinished(step(2).url);
  markSessionFinished('https://github.com/o/r/pull/99');
  assert.deepEqual([...(peekSessionState()?.finished ?? [])], [step(2).url]);
  // Publishing the same list again keeps what was finished; a PR that left the list drops out.
  publishSession({ account: 'me', steps: [step(1), step(2)] });
  assert.equal(peekSessionState()?.finished.has(step(2).url), true);
  publishSession({ account: 'me', steps: [step(1)] });
  assert.equal(peekSessionState()?.finished.size, 0);
  publishSession(null);
  assert.equal(peekSessionState(), null);
});

void test('Back keeps the PR’s step selected; Next selects the next open step and marks a finished PR reviewed', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  resetTriageStore();
  try {
    // The day lists the three steps, as Triage's page merged them in.
    const live = [1, 2, 3].map((n) => ({ id: `s${n}`, source: 'next', kind: 'review', title: `PR ${n}`, why: '', member: { url: step(n).url, repo: 'o/r', number: n, author: 'sam' } }) as unknown as SessionStep);
    updateTriage('me', (day) => seeTriage(mergeTriage(day, live)));
    publishSession({ account: 'me', steps: [step(1), step(2, false), step(3)] });
    openedFromTriage(step(1).url);
    assert.equal(peekSessionState()?.opened, step(1).url, 'The bar shows on the PR Triage opened');
    assert.equal(requestSession('back', step(1).url), true);
    assert.equal(readTriage('me').selected, 's1');
    assert.equal(peekSessionState()?.opened, undefined, 'Back in Triage: no bar until it opens a PR again');
    markSessionFinished(step(1).url);
    requestSession('next', step(1).url);
    const day = parseTriage(saved.get(triageKey('me')), Date.now());
    assert.equal(day.selected, 's3', 'Past the handled step to the next open one');
    assert.deepEqual([day.marks.s1?.outcome, day.marks.s1?.act], ['done', 'reviewed']);
    assert.equal(requestSession('next', 'https://github.com/o/r/pull/99'), false, 'Not Triage’s PR');
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = previous;
    resetTriageStore();
    publishSession(null);
  }
});
