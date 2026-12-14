import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overviewInspection, overviewMembers, type Inspection } from '../lib/overview-inspector';
import type { QueueItem } from '../lib/workbench';
import { member } from './notification-fixtures';

const base = member(1);
const tip = member(2);
const stack: QueueItem = {
  subject: {
    id: 'stack', kind: 'stack', title: 'Billing', members: [tip, base],
    edges: [{ parent: base.url, child: tip.url, evidence: 'branch' }], warnings: [],
  },
  attention: 'other',
};
const rows = new Map<string, { inspect?: Inspection }>([
  ['heading', {}],
  ['stack', { inspect: { item: stack, url: tip.url } }],
  ['base', { inspect: { item: stack, url: base.url } }],
]);

void test('Overview skips headings and previews the step that needs attention in base-first order', () => {
  const selection = overviewInspection(rows, undefined);
  assert.equal(selection?.id, 'stack');
  assert.equal(selection.member.url, tip.url);
  assert.deepEqual(selection.members, [base, tip]);
  assert.equal(overviewInspection(rows, { id: 'base' })?.member.url, base.url);
  assert.equal(overviewInspection(rows, { id: 'stack', url: base.url })?.member.url, base.url);
});

void test('refresh, collapsing a section or hiding a member cannot leave a stale inspector action', () => {
  const choice = { id: 'stack', url: base.url };
  assert.equal(overviewInspection(rows, choice, new Set([base.url]))?.member.url, tip.url);
  assert.equal(overviewInspection(rows, { id: 'gone', url: base.url })?.member.url, tip.url);
  assert.equal(overviewInspection(rows, choice, new Set([base.url]), new Set([tip.url])), undefined);
  assert.equal(overviewInspection(new Map(), choice), undefined);
  assert.deepEqual(overviewMembers({ ...stack, snoozedUrls: [tip.url] }), [base]);
  assert.deepEqual(overviewMembers({ ...stack, subject: { ...stack.subject, members: [{ ...tip, merged: true }, base] } }), [base]);
});

void test('an unavailable selection falls through to the next visible subject', () => {
  const other = member(3);
  const item: QueueItem = { ...stack, subject: { ...stack.subject, kind: 'pr', members: [other], edges: [] } };
  const page = new Map(rows);
  page.set('other', { inspect: { item, url: other.url } });
  assert.equal(overviewInspection(page, { id: 'stack' }, new Set([base.url, tip.url]))?.member.url, other.url);
});
