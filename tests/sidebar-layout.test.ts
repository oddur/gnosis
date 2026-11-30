import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SIDEBAR_LAYOUT,
  localWorkShown,
  parseSidebarLayout,
  serializeSidebarLayout,
  sidebarCollapsed,
  sidebarMode,
  withSectionToggled,
  withSidebarCollapsed,
  withSubjectReset,
  type SidebarLayout,
} from '../lib/sidebar-layout';

void test('a missing or broken saved layout starts expanded on queues and collapsed on subjects', () => {
  for (const raw of [null, '', 'not json', '42', '"text"', 'null']) {
    assert.deepEqual(parseSidebarLayout(raw), { collapsed: false, subjectCollapsed: true, closed: [] }, String(raw));
  }
  assert.deepEqual(DEFAULT_SIDEBAR_LAYOUT, { collapsed: false, subjectCollapsed: true, closed: [] });
});

void test('a layout saved before subject pages had the sidebar keeps its queue state', () => {
  assert.deepEqual(parseSidebarLayout('{"collapsed":true,"closed":["views","reviews"]}'), {
    collapsed: true,
    subjectCollapsed: true,
    closed: ['reviews', 'views'],
  });
});

void test('unknown sections and non-boolean flags are dropped', () => {
  assert.deepEqual(parseSidebarLayout('{"collapsed":"yes","subjectCollapsed":0,"closed":["local","nope",3]}'), {
    collapsed: false,
    subjectCollapsed: true,
    closed: ['local'],
  });
  assert.deepEqual(parseSidebarLayout('{"subjectCollapsed":false,"closed":"local"}'), {
    collapsed: false,
    subjectCollapsed: true,
    closed: [],
  });
});

void test('queue and subject pages have their own state', () => {
  let layout: SidebarLayout = parseSidebarLayout(null);
  layout = withSidebarCollapsed(layout, 'subject', false);
  assert.equal(sidebarCollapsed(layout, 'subject'), false);
  assert.equal(sidebarCollapsed(layout, 'queue'), false);
  layout = withSidebarCollapsed(layout, 'queue', true);
  assert.equal(sidebarCollapsed(layout, 'queue'), true);
  assert.equal(sidebarCollapsed(layout, 'subject'), false);
  assert.deepEqual(parseSidebarLayout(serializeSidebarLayout(layout)), { ...layout, subjectCollapsed: true });
});

void test('folding a group toggles only that group', () => {
  const folded = withSectionToggled(DEFAULT_SIDEBAR_LAYOUT, 'local');
  assert.deepEqual(folded.closed, ['local']);
  assert.deepEqual(withSectionToggled(folded, 'tools').closed, ['local', 'tools']);
  assert.deepEqual(withSectionToggled(folded, 'local').closed, []);
  assert.deepEqual(DEFAULT_SIDEBAR_LAYOUT.closed, [], 'the default is not changed');
});

void test('expanded, the sidebar pushes queue pages and floats over subject pages; narrow windows show the rail', () => {
  const expanded = { ...DEFAULT_SIDEBAR_LAYOUT, subjectCollapsed: false };
  assert.equal(sidebarMode(expanded, 'queue', false), 'push');
  assert.equal(sidebarMode(expanded, 'subject', false), 'overlay');
  assert.equal(sidebarMode(expanded, 'queue', true), 'rail');
  assert.equal(sidebarMode(expanded, 'subject', true), 'rail');
  assert.equal(sidebarMode(DEFAULT_SIDEBAR_LAYOUT, 'subject', false), 'rail');
  assert.equal(sidebarMode({ ...DEFAULT_SIDEBAR_LAYOUT, collapsed: true }, 'queue', false), 'rail');
});

void test('Local work polls only while its list is on screen, never for the collapsed rail', () => {
  const none = { navigation: false, localWork: false };
  assert.equal(localWorkShown(DEFAULT_SIDEBAR_LAYOUT, 'push', none), true);
  assert.equal(localWorkShown(DEFAULT_SIDEBAR_LAYOUT, 'overlay', none), true);
  assert.equal(localWorkShown(DEFAULT_SIDEBAR_LAYOUT, 'rail', none), false);
  assert.equal(localWorkShown(DEFAULT_SIDEBAR_LAYOUT, 'rail', { navigation: true, localWork: false }), true);
  assert.equal(localWorkShown(DEFAULT_SIDEBAR_LAYOUT, 'rail', { navigation: false, localWork: true }), true);
  const folded = { ...DEFAULT_SIDEBAR_LAYOUT, closed: ['local' as const] };
  assert.equal(localWorkShown(folded, 'push', none), false);
  assert.equal(localWorkShown(folded, 'rail', { navigation: true, localWork: false }), false);
  assert.equal(localWorkShown(folded, 'rail', { navigation: false, localWork: true }), true, 'the rail picker lists it');
});

void test('an expanded sidebar on a subject page is never saved, so later PRs open on the rail', () => {
  const open = withSidebarCollapsed({ ...DEFAULT_SIDEBAR_LAYOUT, collapsed: true, closed: ['tools'] }, 'subject', false);
  assert.equal(sidebarMode(open, 'subject', false), 'overlay');
  const saved = serializeSidebarLayout(open);
  assert.deepEqual(JSON.parse(saved), { collapsed: true, closed: ['tools'] });
  assert.deepEqual(parseSidebarLayout(saved), { collapsed: true, subjectCollapsed: true, closed: ['tools'] });
  assert.equal(parseSidebarLayout('{"subjectCollapsed":false}').subjectCollapsed, true, 'an older saved overlay is ignored');
  assert.equal(withSubjectReset(open).subjectCollapsed, true);
  assert.equal(withSubjectReset(DEFAULT_SIDEBAR_LAYOUT), DEFAULT_SIDEBAR_LAYOUT, 'already on the rail: unchanged');
});
