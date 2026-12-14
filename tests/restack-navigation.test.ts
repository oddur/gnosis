import test from 'node:test';
import assert from 'node:assert/strict';
import { restackNodes } from '../lib/restack-navigation';
import type { ConflictSession } from '../lib/conflict-resolution';

const url = (i: number) => `https://github.com/example/project/pull/${i}`;
function session() {
  return {
    url: url(1), headBranch: 'branch1', baseBranch: 'main', title: 'Fix', dependents: [url(2), url(3), url(4)],
    restack: {
      rootSha: 'pushed', status: 'blocked', token: 'plan',
      expected: [2,3,4].map(i => ({
        url: url(i), headSha: `old${i}`, baseSha: `old${(i - 1)}`, headBranch: `branch${i}`, baseBranch: `branch${(i - 1)}`,
      })),
      branches: [{ url: url(2), title: 'Child', oldSha: 'old2', newSha: 'new2' }],
      blocked: { url: url(3), title: 'Grandchild', head: 'temporary', commit: 'replay' },
    },
  } as ConflictSession;
}

void test('replay graph distinguishes the pushed fix, local commits, pause and waiting PRs', () => {
  const state = session();
  const nodes = restackNodes(state, [], false);
  assert.deepEqual(nodes.map(n => [n.number, n.head, n.replay?.sha, n.status]), [
    [4, 'old4', undefined, 'Waiting on #3'],
    [3, 'old3', undefined, 'Needs resolution'],
    [2, 'old2', 'new2', 'Replayed'],
    [1, 'pushed', undefined, 'Fix pushed'],
  ]);
  assert.equal(nodes.at(-1)?.replay, undefined);
  assert.equal(restackNodes(state, [], true)[1].status, 'Ready to continue');
});

void test('older plans without an explicit review flag require a decision', () => {
  const state = session();
  const plan = state.restack!;
  plan.status = 'prepared';
  plan.blocked = undefined;
  state.dependents = [url(2)];
  plan.expected.length = 1;
  assert.equal(restackNodes(state, [], false)[0].status, 'Review update');
  assert.equal(restackNodes(state, [url(2)], false)[0].status, 'Reviewed');
  plan.branches[0].review = false;
  assert.equal(restackNodes(state, [], false)[0].status, 'Replayed');
});
