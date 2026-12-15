import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sectionIds, settingsMatches } from '../lib/settings-search';
import { workspaceListingRequest } from '../lib/workspace-listings';
import { initialWorkspaceTabs, newWorkspaceTab, reduceWorkspaceTabs } from '../lib/workspace-tabs';

void test('settings search reaches each section and finds a field by multiple words', () => {
  assert.deepEqual(settingsMatches('').map(group => group.section), sectionIds);
  const hits = settingsMatches('  LIMIT  repository  daily  ');
  assert.deepEqual(hits.map(group => group.section), ['queue']);
  assert.ok(hits[0].rows.some(([, keys]) => keys.includes('repositoryBriefingDailyLimit')));
  assert.deepEqual(settingsMatches('absent-query'), []);
});

void test('changes group related fields and omit repository edits', () => {
  const hits = settingsMatches('', new Set(['proactiveModel', 'proactiveEffort', 'codeTheme', 'repositorySettings']));
  assert.deepEqual(hits.map(group => [group.section, group.rows.length]), [['appearance', 1], ['queue', 1]]);
  assert.deepEqual(settingsMatches('theme', new Set(['instructions'])), []);
});

void test('a settings tab never subscribes to a queue listing or unread count', () => {
  const state = reduceWorkspaceTabs(initialWorkspaceTabs(newWorkspaceTab('a')), { type: 'settings' });
  assert.equal(workspaceListingRequest(state.tabs[1]), undefined);
});
