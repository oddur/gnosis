import test from 'node:test';
import assert from 'node:assert/strict';
import { groupSubjects, type GroupingOverride, type ReviewMember, type ReviewSubject, type StackEdge } from '../lib/workbench';
import { ancestryRequests, type AncestryAnswer } from '../lib/stack-ancestry';
import { mergedParent } from '../lib/stack-conflict-plan';

/** The grouping before #345 made it linear, kept to check the new one returns the same subjects. */
function quadraticGroupSubjects(members: ReviewMember[], overrides: GroupingOverride[] = [], previous: ReviewSubject[] = []): ReviewSubject[] {
  const byUrl = new Map(members.map((m) => [m.url, m]));
  const edges: StackEdge[] = [];
  const warnings = new Map<string, string[]>();
  const warn = (url: string, text: string) => warnings.set(url, [...(warnings.get(url) ?? []), text]);
  for (const child of members) {
    const candidates = members.filter((p) => p.url !== child.url && p.headRepo === child.baseRepo && p.headBranch === child.baseBranch);
    if (candidates.length === 1) edges.push({ parent: candidates[0].url, child: child.url, evidence: 'branch' });
    else if (candidates.length > 1) warn(child.url, 'Multiple possible parents. Confirm the stack relationship.');
  }
  const retained: StackEdge[] = [];
  for (const old of previous)
    for (const edge of old.edges) {
      const parent = byUrl.get(edge.parent);
      if (parent?.merged && byUrl.has(edge.child) && !edges.some((e) => e.child === edge.child)) {
        edges.push(edge);
        retained.push(edge);
      }
    }
  for (const override of overrides) {
    for (let i = edges.length - 1; i >= 0; i--) {
      if (edges[i].child === override.child && (override.action === 'link' || edges[i].parent === override.parent)) edges.splice(i, 1);
    }
    if (override.action === 'link' && byUrl.has(override.parent) && byUrl.has(override.child) && override.parent !== override.child)
      edges.push({ parent: override.parent, child: override.child, evidence: 'manual' });
  }
  const closure = (start: string, over: StackEdge[]) => {
    const component = new Set([start]);
    for (let changed = true; changed; ) {
      changed = false;
      for (const edge of over)
        if (component.has(edge.parent) || component.has(edge.child)) {
          for (const url of [edge.parent, edge.child])
            if (!component.has(url)) {
              component.add(url);
              changed = true;
            }
        }
    }
    return component;
  };
  // A merged parent whose retained children and own group hold open PRs in more than one group joins none of them.
  const live = edges.filter((e) => edges.includes(e) && !retained.includes(e));
  const openGroupOf = (url: string) => {
    const group = closure(url, live);
    return [...group].some((u) => byUrl.get(u)?.state === 'open' && !byUrl.get(u)?.merged) ? [...group].sort()[0] : undefined;
  };
  // Merged parents linked by retained edges count together.
  const kept = retained.filter((e) => edges.includes(e));
  const retainedParents = new Set(kept.map((e) => e.parent));
  const chainLinks = kept.filter((e) => retainedParents.has(e.child));
  const spanning = new Set(
    [...retainedParents].filter((parent) => {
      const chained = [...closure(parent, chainLinks)];
      const reached = [...chained, ...kept.filter((e) => chained.includes(e.parent)).map((e) => e.child)];
      return new Set(reached.map(openGroupOf).filter(Boolean)).size > 1;
    })
  );
  const joining = edges.filter((e) => !(retained.includes(e) && spanning.has(e.parent)));
  const result: ReviewSubject[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    if (seen.has(member.url)) continue;
    const native = closure(member.url, joining);
    for (const url of native) seen.add(url);
    const nativeOpen = [...native].some((u) => byUrl.get(u)?.state === 'open' && !byUrl.get(u)?.merged);
    const extra = new Set(edges.filter((e) => nativeOpen && spanning.has(e.parent) && native.has(e.child) && !native.has(e.parent)).map((e) => e.parent));
    if (!nativeOpen && [...native].some((u) => spanning.has(u))) continue;
    const component = new Set([...native, ...extra]);
    const relevant = edges.filter((e) => native.has(e.child));
    const ordered: ReviewMember[] = [];
    const pending = new Set(component);
    while (pending.size) {
      const ready = [...pending].filter((url) => !relevant.some((e) => e.child === url && pending.has(e.parent))).sort();
      if (!ready.length) break;
      for (const url of ready) {
        const item = byUrl.get(url);
        if (item) ordered.push(item);
        pending.delete(url);
      }
    }
    if (pending.size) {
      for (const url of closure(member.url, relevant)) {
        const m = byUrl.get(url);
        if (!m || extra.has(url)) continue;
        result.push({ id: m.url, kind: 'pr', title: m.title, members: [m], edges: [], warnings: ['Conflicting stack dependencies. Correct the grouping before reviewing together.'] });
      }
      continue;
    }
    // A split stack keeps its identity only in the group with its first PR, while that PR is still here.
    const anchors = (url: string) => {
      const group = closure(url, joining);
      const groupOpen = [...group].some((u) => byUrl.get(u)?.state === 'open' && !byUrl.get(u)?.merged);
      return !!byUrl.get(url)?.merged || group.size > 1 || (groupOpen && edges.some((e) => spanning.has(e.parent) && group.has(e.child) && !group.has(e.parent)));
    };
    const isOpenUrl = (u: string) => byUrl.get(u)?.state === 'open' && !byUrl.get(u)?.merged;
    const keeps = (p: ReviewSubject) =>
      !(![...native].some(isOpenUrl) && p.members.some((m) => !native.has(m.url) && isOpenUrl(m.url))) &&
      (!p.members.length || native.has(p.members[0].url) || !byUrl.has(p.members[0].url) || !anchors(p.members[0].url) ||
      p.members.every((m) => native.has(m.url) || !(byUrl.get(m.url)?.state === 'open' && !byUrl.get(m.url)?.merged)));
    const old = previous
      .filter((p) => p.kind === 'stack' && !result.some((s) => s.id === p.id) && keeps(p) && p.members.some((m) => component.has(m.url)))
      .sort((a, b) => b.members.filter((m) => component.has(m.url)).length - a.members.filter((m) => component.has(m.url)).length)
      .at(0);
    const start = ordered.find((m) => !extra.has(m.url)) ?? ordered[0];
    const stack = ordered.length > 1 || (!!old && old.members.filter((m) => component.has(m.url) || (byUrl.has(m.url) && !byUrl.get(m.url)?.merged)).length === 1);
    const id = stack ? (old?.id ?? `stack:${start.url}`) : start.url;
    const uniqueId = result.some((s) => s.id === id) ? `stack:${start.url}` : id;
    result.push({
      id: uniqueId,
      kind: stack ? 'stack' : 'pr',
      title: stack && old?.name ? old.name : start.title,
      ...(stack && old?.name ? { name: old.name } : {}),
      members: ordered,
      edges: relevant,
      warnings: ordered.flatMap((m) => (extra.has(m.url) ? [] : (warnings.get(m.url) ?? []))),
    });
  }
  for (const url of spanning) {
    const m = byUrl.get(url);
    if (m && !result.some((subject) => subject.members.some((x) => x.url === url)))
      result.push({ id: m.url, kind: 'pr', title: m.title, members: [m], edges: [], warnings: warnings.get(m.url) ?? [] });
  }
  return result;
}

/** A deterministic generator, so a failure names a reproducible seed. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return (n: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % n;
  };
}
const member = (n: number, base: string, head: string, repo = 'o/r', merged = false): ReviewMember => ({
  number: n, repo, baseRepo: repo, headRepo: repo, url: `https://github.com/${repo}/pull/${n}`, title: `PR ${n}`, description: '',
  author: 'a', role: 'watched', baseBranch: base, headBranch: head, baseSha: 'b', headSha: `h${n}`, merged, state: merged ? 'closed' : 'open',
  createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', labels: [], mergeable: null, isDraft: false, commitCount: 1,
  requestedReviewers: [], requestedTeams: [], mergeableState: null, autoMerge: null, milestone: null,
});

void test('linear grouping returns exactly what the quadratic grouping returned', () => {
  const covered = { cycles: 0, ambiguous: 0, named: 0, deep: 0, manual: 0, sharedParent: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const pick = random(seed);
    const count = 1 + pick(40);
    const branches = Array.from({ length: 2 + pick(12) }, (_, i) => (i === 0 ? 'main' : `b${i}`));
    const members = Array.from({ length: count }, (_, i) =>
      member(i + 1, branches[pick(branches.length)], branches[1 + pick(branches.length - 1)] ?? 'x', pick(5) ? 'o/r' : 'o/s', !pick(6)));
    // Duplicate URLs, as a merge of saved and fresh members can hold.
    if (!pick(4) && members.length > 1) members.push({ ...members[pick(members.length)], title: 'Duplicate' });
    const urls = members.map((m) => m.url);
    const overrides: GroupingOverride[] = Array.from({ length: pick(4) }, () => ({
      parent: urls[pick(urls.length)], child: urls[pick(urls.length)], action: pick(2) ? 'link' : 'unlink',
    }));
    // Earlier groupings, renamed and regrouped, keep their identity; their merged parents keep their children.
    const previous = quadraticGroupSubjects(
      members.map((m) => (pick(3) ? m : { ...m, baseBranch: branches[pick(branches.length)] })),
      overrides.slice(0, pick(overrides.length + 1))
    ).map((subject) => (subject.kind === 'stack' && pick(2) ? { ...subject, name: `Named ${subject.id}` } : subject));
    if (!pick(3)) previous.push({ id: 'stack:old', kind: 'stack', title: 'Old', name: 'Old', members: members.slice(0, 2), edges: [], warnings: [] });
    const expected = quadraticGroupSubjects(members, overrides, previous);
    assert.deepEqual(groupSubjects(members, overrides, previous), expected, `seed ${seed}`);
    const placed = expected.flatMap((subject) => subject.members.map((m) => m.url));
    if (new Set(placed).size < placed.length) covered.sharedParent++;
    for (const subject of expected) {
      if (subject.warnings.some((text) => text.startsWith('Conflicting'))) covered.cycles++;
      if (subject.warnings.some((text) => text.startsWith('Multiple'))) covered.ambiguous++;
      if (subject.name) covered.named++;
      if (subject.kind === 'stack' && subject.members.length > 2) covered.deep++;
      if (subject.edges.some((edge) => edge.evidence === 'manual')) covered.manual++;
    }
  }
  assert.ok(Object.values(covered).every((n) => n > 0), `The cases cover each rule: ${JSON.stringify(covered)}`);
});

/** A merged parent P whose three child trees were retargeted onto develop: A1 → A2, A3; B1 → B2; C1 → … → C6. */
function retargetedTrees() {
  const parent = member(10, 'develop', 'p-head');
  const trees = [
    member(20, 'p-head', 'a1'), member(21, 'a1', 'a2'), member(22, 'a1', 'a3'),
    member(30, 'p-head', 'b1'), member(31, 'b1', 'b2'),
    member(40, 'p-head', 'c1'), member(41, 'c1', 'c2'), member(42, 'c2', 'c3'), member(43, 'c3', 'c4'), member(44, 'c4', 'c5'), member(45, 'c5', 'c6'),
  ];
  const previous = groupSubjects([parent, ...trees]).map((subject) => ({ ...subject, name: 'Saved name' }));
  const merged = { ...parent, merged: true, state: 'closed' as const };
  const rootNumbers = new Set([20, 30, 40]);
  const current = [merged, ...trees.map((m) => (rootNumbers.has(m.number) ? { ...m, baseBranch: 'develop' } : m))];
  const left = (m: ReviewMember): AncestryAnswer => ({ headSha: m.headSha, baseBranch: 'develop', parentHeadSha: merged.headSha, contains: false });
  return { merged, current, previous, roots: current.filter((m) => rootNumbers.has(m.number)), left };
}
const openNumbers = (subject: ReviewSubject) => subject.members.filter((m) => !m.merged).map((m) => m.number);

void test('a merged parent does not join the independent trees retargeted off it', () => {
  const { merged, current, previous, roots, left } = retargetedTrees();
  assert.equal(previous.length, 1);
  // Unknown ancestry: three groups, each keeping the merged parent above its root, so "Needs to move" can still ask.
  const unknown = groupSubjects(current, [], previous);
  assert.deepEqual(unknown.map(openNumbers), [[20, 21, 22], [30, 31], [40, 41, 42, 43, 44, 45]]);
  for (const subject of unknown) assert.equal(subject.members[0].url, merged.url);
  assert.deepEqual(ancestryRequests(unknown).map((r) => r.url).sort(), roots.map((m) => m.url).sort());
  // Their saved stack started from the merged parent, which is only context here: none keeps its identity or name.
  for (const subject of unknown) {
    assert.notEqual(subject.id, previous[0].id);
    assert.equal(subject.name, undefined);
  }
  assert.equal(new Set(unknown.map((subject) => subject.id)).size, 3);
  // Once each root is known to have left the parent's commits: three stacks of their own, C in chain order.
  const ancestry = Object.fromEntries(roots.map((m) => [m.url, left(m)]));
  const known = groupSubjects(current, [], previous, ancestry);
  const open = known.filter((subject) => subject.members.some((m) => !m.merged));
  assert.equal(open.length, 3);
  for (const subject of open) assert.ok(subject.members.every((m) => !m.merged));
  const chain = open.find((subject) => subject.members.some((m) => m.number === 40));
  assert.equal(chain?.kind, 'stack');
  assert.deepEqual(chain.members.map((m) => m.number), [40, 41, 42, 43, 44, 45]);
  // The saved stack started from the merged parent, which none of them holds: none keeps its identity or name.
  for (const subject of open) {
    assert.notEqual(subject.id, previous[0].id);
    assert.equal(subject.name, undefined);
  }
});

void test('sibling PRs that still carry their merged parent split, and each keeps it as the PR to move off', () => {
  const parent = member(1, 'main', 'p-head');
  const x = member(2, 'p-head', 'x'), y = member(3, 'p-head', 'y');
  const previous = groupSubjects([parent, x, y]);
  const merged = { ...parent, merged: true, state: 'closed' as const };
  const carries = (m: ReviewMember): ReviewMember => ({
    ...m,
    baseBranch: 'main',
    parentHeadInPr: { headSha: m.headSha, baseBranch: 'main', parentHeadSha: merged.headSha },
  });
  const subjects = groupSubjects([merged, carries(x), carries(y)], [], previous);
  assert.equal(subjects.length, 2);
  for (const subject of subjects) {
    const [first, child, ...more] = subject.members;
    assert.equal(more.length, 0);
    assert.equal(first.url, merged.url);
    assert.equal(mergedParent(subject, child)?.parent.url, merged.url);
  }
});

void test('a child retargeted after its parent merges keeps the parent while it carries its commits', () => {
  const parent = member(1, 'main', 'p-head');
  const child = member(2, 'p-head', 'c1'), grandchild = member(3, 'c1', 'c2');
  const previous = groupSubjects([parent, child, grandchild]).map((subject) => ({ ...subject, name: 'Saved name' }));
  const merged = { ...parent, merged: true, state: 'closed' as const };
  const moved = { ...child, baseBranch: 'main', parentHeadInPr: { headSha: child.headSha, baseBranch: 'main', parentHeadSha: merged.headSha } };
  const [subject, ...rest] = groupSubjects([merged, moved, grandchild], [], previous);
  assert.equal(rest.length, 0);
  assert.equal(subject.id, previous[0].id);
  assert.deepEqual(subject.members.map((m) => m.number), [1, 2, 3]);
  assert.equal(mergedParent(subject, moved)?.parent.url, merged.url);
  // Known to have left the parent's commits: the parent drops out, and the stack keeps its identity and name.
  const left: AncestryAnswer = { headSha: moved.headSha, baseBranch: 'main', parentHeadSha: merged.headSha, contains: false };
  const after = groupSubjects([merged, { ...child, baseBranch: 'main' }, grandchild], [], previous, { [moved.url]: left });
  const stack = after.find((s) => s.kind === 'stack');
  assert.deepEqual(stack?.members.map((m) => m.number), [2, 3]);
  assert.equal(stack.id, previous[0].id);
  assert.equal(stack.name, previous[0].name);
  // An answer for another head is not this head's: the parent stays.
  const stale = groupSubjects([merged, moved, grandchild], [], previous, { [moved.url]: { ...left, headSha: 'older' } });
  assert.equal(stale.length, 1);
});

void test('a stack whose first PR is split off on its own keeps its identity with the rest', () => {
  const a = member(1, 'main', 'a'), b = member(2, 'a', 'b'), c = member(3, 'b', 'c');
  const previous = groupSubjects([a, b, c]).map((subject) => ({ ...subject, name: 'Saved name' }));
  const split = groupSubjects([a, b, c], [{ parent: a.url, child: b.url, action: 'unlink' }], previous);
  const rest = split.find((subject) => subject.members.some((m) => m.url === b.url));
  assert.deepEqual(rest?.members.map((m) => m.number), [2, 3]);
  assert.equal(rest.id, previous[0].id);
  assert.equal(rest.name, previous[0].name);
});

void test('a two-PR stack keeps its identity when its child leaves the merged parent', () => {
  const parent = member(1, 'main', 'p-head'), child = member(2, 'p-head', 'c1');
  const previous = groupSubjects([parent, child]).map((subject) => ({ ...subject, name: 'Saved name' }));
  const merged = { ...parent, merged: true, state: 'closed' as const };
  const moved = { ...child, baseBranch: 'main' };
  const left: AncestryAnswer = { headSha: moved.headSha, baseBranch: 'main', parentHeadSha: merged.headSha, contains: false };
  const subjects = groupSubjects([merged, moved], [], previous, { [moved.url]: left });
  const kept = subjects.find((subject) => subject.members.some((m) => m.url === moved.url));
  assert.deepEqual(kept?.members.map((m) => m.number), [2]);
  assert.equal(kept.id, previous[0].id);
  assert.equal(kept.name, previous[0].name);
});

void test('merged parents merged from the bottom up do not join the trees retargeted off them', () => {
  // main ← P ← Q ← B1, with A1 on P. P merges, then Q, and each child is moved onto main.
  const p = member(1, 'main', 'p'), q = member(2, 'p', 'q'), a1 = member(3, 'p', 'a1'), b1 = member(4, 'q', 'b1');
  const previous = groupSubjects([p, q, a1, b1]).map((subject) => ({ ...subject, name: 'Saved name' }));
  const done = (m: ReviewMember): ReviewMember => ({ ...m, baseBranch: 'main', merged: true, state: 'closed' });
  const subjects = groupSubjects([done(p), done(q), { ...a1, baseBranch: 'main' }, { ...b1, baseBranch: 'main' }], [], previous);
  assert.deepEqual(subjects.map((subject) => subject.members.map((m) => m.number)), [[1, 3], [2, 4]]);
  for (const subject of subjects) {
    assert.notEqual(subject.id, previous[0].id);
    assert.equal(subject.name, undefined);
  }
});

void test('a group of merged PRs only does not keep the stack its open PRs left', () => {
  // main ← Q ← P, with A and B on P. Q and P merge; A and B move onto main, P still targets Q.
  const q = member(1, 'main', 'q'), p = member(2, 'q', 'p'), a = member(3, 'p', 'a'), b = member(4, 'p', 'b');
  const previous = groupSubjects([q, p, a, b]).map((subject) => ({ ...subject, name: 'Feature' }));
  const done = (m: ReviewMember): ReviewMember => ({ ...m, merged: true, state: 'closed' });
  const subjects = groupSubjects([done(q), done(p), { ...a, baseBranch: 'main' }, { ...b, baseBranch: 'main' }], [], previous);
  assert.equal(subjects.filter((subject) => subject.members.some((m) => !m.merged)).length, 2);
  for (const subject of subjects) {
    assert.notEqual(subject.id, previous[0].id);
    assert.equal(subject.name, undefined);
  }
});
