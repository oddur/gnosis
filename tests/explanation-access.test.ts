import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explanationAccess } from '../lib/explanation-access';

// The Explanation tab of a GitHub PR without a sign-in (lib/explanation-access.ts, used by components/PrSummary.tsx).
function setup(signedOut: boolean, saved: boolean) {
  const calls: string[] = [];
  const access = explanationAccess({
    signedOut,
    saved,
    onGenerate: (previousReviewId?: string) => calls.push(`generate:${previousReviewId ?? ''}`),
    onSignIn: () => calls.push('sign-in'),
  });
  return { access, calls };
}

void test('signed in, the tab shows the reader and generates', () => {
  const { access, calls } = setup(false, false);
  assert.equal(access.view, 'reader');
  assert.equal(access.setup, true);
  access.onGenerate('saved');
  assert.deepEqual(calls, ['generate:saved']);
});

void test('signed out with a saved explanation, the reader stays and Regenerate asks for sign-in', () => {
  const { access, calls } = setup(true, true);
  assert.equal(access.view, 'reader');
  assert.equal(access.setup, false);
  access.onGenerate('saved');
  assert.deepEqual(calls, ['sign-in']);
});

void test('signed out with nothing saved, the tab shows the sign-in screen', () => {
  const { access, calls } = setup(true, false);
  assert.equal(access.view, 'sign-in');
  access.onGenerate();
  assert.deepEqual(calls, ['sign-in']);
});

void test('losing the sign-in mid-read keeps the reader', () => {
  assert.equal(setup(false, true).access.view, setup(true, true).access.view);
});
