import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changeSummary,
  defaultedText,
  explanationVersions,
  isRegenerateShortcut,
  regenerateChanges,
  savedExplanationSettings,
  setupSubmitLabel,
} from '../lib/explanation-regenerate';
import { explanationFile, normalizeExplanationOptions, type ExplanationOptions, type ReviewModel } from '../lib/explanation-options';

// Regenerate with different settings (lib/explanation-regenerate.ts): the setup opens on the explanation's own
// settings, says what a change does, and always reads Regenerate.

const defaults = normalizeExplanationOptions({ style: 'in-depth', reduceNoise: 'aggressive', focusedSections: true });
const reviewModel: ReviewModel = { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const files = ['src/queue.ts', 'src/queue.test.ts', 'generated/schema.ts', 'CHANGELOG.md'].map((path) =>
  explanationFile({ filename: path, status: 'modified', additions: 4, deletions: 1 }, path, '#1 Queue')
);
const saved: Partial<ExplanationOptions> = {
  style: 'custom',
  customInstructions: 'Focus on the retry path.',
  excludeGenerated: true,
  excludeTests: false,
  hiddenExtensions: ['.md'],
  reduceNoise: 'off',
  focusedSections: false,
  diagrams: 'off',
  shape: 'bugfix',
  provider: 'claude',
  model: 'claude-sonnet-5-5',
  effort: 'low',
  fileOverrides: { 'generated/schema.ts': true },
};

void test('pre-fills every setting from the saved explanation', () => {
  const { written, restored, defaulted } = savedExplanationSettings({ explanationOptions: saved }, defaults);
  assert.equal(restored, true);
  assert.equal(defaulted, undefined, 'Every setting was saved');
  assert.ok(written);
  assert.equal(written.style, 'custom');
  assert.equal(written.customInstructions, 'Focus on the retry path.');
  assert.equal(written.shape, 'bugfix');
  assert.equal(written.provider, 'claude');
  assert.equal(written.model, 'claude-sonnet-5-5');
  assert.equal(written.effort, 'low');
  assert.equal(written.diagrams, 'off');
  assert.equal(written.reduceNoise, 'off');
  assert.equal(written.focusedSections, false);
  assert.deepEqual(written.hiddenExtensions, ['.md']);
  assert.deepEqual(written.fileOverrides, { 'generated/schema.ts': true });
});

void test('written keeps its own noise and style where the options follow the repository', () => {
  const { options, written } = savedExplanationSettings(
    {
      explanationOptions: { ...saved, style: 'concise', customInstructions: '', reduceNoise: 'conservative' },
      noiseDefault: 'conservative',
      styleDefault: { style: 'concise', repository: 'org/repo' },
    },
    defaults
  );
  assert.equal(options.reduceNoise, 'aggressive', 'Regenerate after a level change follows the repository');
  assert.equal(options.style, 'in-depth');
  assert.ok(written);
  assert.equal(written.reduceNoise, 'conservative', 'The explanation’s own level');
  assert.equal(written.style, 'concise');
});

void test('settings the explanation never saved take the current defaults and are named', () => {
  const repository = { ...defaults, excludeTests: true, hiddenExtensions: ['.md'], diagrams: 'off' as const };
  const { written, defaulted } = savedExplanationSettings({ explanationOptions: { style: 'educational', fileOverrides: {} } }, repository);
  assert.deepEqual([...(defaulted ?? [])].sort(), ['files', 'focusedSections', 'model', 'noise', 'style']);
  assert.ok(written);
  assert.equal(written.excludeTests, true, 'Every missing setting takes the repository default');
  assert.deepEqual(written.hiddenExtensions, ['.md']);
  // Diagrams are saved only when not Automatic, so a missing value is Automatic, not the repository's Off.
  assert.equal(written.diagrams, undefined);
  assert.ok(!defaulted?.includes('diagrams'));
  assert.equal(written.reduceNoise, 'aggressive');
  assert.equal(written.focusedSections, true);
  assert.equal(written.style, 'educational');
  assert.match(defaultedText(defaulted), /model/);
  assert.match(defaultedText(defaulted), /Reduce noise/);
  const none = savedExplanationSettings({}, defaults);
  assert.equal(none.restored, false);
  assert.equal(none.written, undefined);
  assert.match(defaultedText(none.defaulted), /no settings/);
  // No explanation at all: nothing to mark.
  assert.equal(savedExplanationSettings(undefined, defaults).defaulted, undefined);
  assert.equal(defaultedText(undefined), '');
});

void test('the change summary names what changes, or says the same settings write a fresh version', () => {
  const before = normalizeExplanationOptions(saved);
  const same = regenerateChanges({ before, after: before, files, reviewModel, writtenShape: { shape: 'bugfix', source: 'user' } });
  assert.deepEqual(same, []);
  assert.match(changeSummary(same), /Same settings/);
  assert.match(changeSummary(same), /fresh version/);

  const after: ExplanationOptions = { ...before, shape: 'refactor', model: 'claude-opus-5-5', diagrams: undefined, reduceNoise: 'aggressive', hiddenExtensions: [] };
  const text = changeSummary(regenerateChanges({ before, after, files, reviewModel, writtenShape: { shape: 'bugfix', source: 'user' } }));
  assert.match(text, /^Changes:/);
  assert.match(text, /shape Bugfix → Refactor/);
  assert.match(text, /model Sonnet 5\.5 → Opus 5\.5/);
  assert.match(text, /diagrams Off → Automatic/);
  assert.match(text, /Reduce noise Off → Aggressive/);
  assert.match(text, /files 3 → 4 of 4/, 'Showing .md again includes CHANGELOG.md');
  assert.doesNotMatch(text, /style/);
});

void test('shape compares with how the explanation was written: Detect on a detected one is no change', () => {
  const before = normalizeExplanationOptions({});
  const detected = { shape: 'bugfix' as const, source: 'detected' as const };
  assert.deepEqual(regenerateChanges({ before, after: before, files, reviewModel, writtenShape: detected }), []);
  const general = regenerateChanges({ before, after: { ...before, shape: 'general' }, files, reviewModel, writtenShape: detected });
  assert.match(changeSummary(general), /shape Bugfix → General/);
  const toDetect = regenerateChanges({ before: { ...before, shape: 'ui' }, after: before, files, reviewModel, writtenShape: { shape: 'ui', source: 'user' } });
  assert.match(changeSummary(toDetect), /shape UI → Detect/);
});

void test('effort, instructions and file choices each read as a change', () => {
  const before = normalizeExplanationOptions(saved);
  const effort = changeSummary(regenerateChanges({ before, after: { ...before, effort: 'high' }, files, reviewModel }));
  assert.match(effort, /effort Low → High/);
  const instructions = changeSummary(regenerateChanges({ before, after: { ...before, customInstructions: 'Other.' }, files, reviewModel }));
  assert.match(instructions, /instructions/);
  const swapped = changeSummary(
    regenerateChanges({
      before,
      after: { ...before, fileOverrides: { 'generated/schema.ts': false, 'CHANGELOG.md': true } },
      files,
      reviewModel,
    })
  );
  assert.match(swapped, /file selection/);
});

void test('the submit button reads Regenerate for an existing explanation, whether or not anything changed', () => {
  const base = { busy: false, completed: 0, count: 1 };
  assert.equal(setupSubmitLabel({ ...base, regenerate: true }), 'Regenerate');
  assert.equal(setupSubmitLabel({ ...base, regenerate: false }), 'Generate explanation');
  assert.equal(setupSubmitLabel({ ...base, regenerate: false, count: 2 }), 'Generate 2 explanations');
  assert.equal(setupSubmitLabel({ ...base, regenerate: false, local: { update: true } }), 'Update explanation');
  assert.equal(setupSubmitLabel({ ...base, regenerate: false, local: {} }), 'Explain');
  assert.equal(setupSubmitLabel({ ...base, regenerate: true, busy: true }), 'Starting…');
  assert.equal(setupSubmitLabel({ ...base, regenerate: true, completed: 1 }), 'Retry remaining');
});

void test('the shortcut is Cmd+Shift+G on macOS and Ctrl+Shift+G elsewhere', () => {
  const key = { shiftKey: true, altKey: false, metaKey: true, ctrlKey: false, key: 'G' };
  assert.equal(isRegenerateShortcut(key, true), true);
  assert.equal(isRegenerateShortcut(key, false), false);
  assert.equal(isRegenerateShortcut({ ...key, metaKey: false, ctrlKey: true }, false), true);
  assert.equal(isRegenerateShortcut({ ...key, shiftKey: false }, true), false);
});

void test('versions number from the oldest by when each was saved, finished ones only', () => {
  const versions = explanationVersions([
    { id: 'b', savedAt: '2026-11-02T10:00:00Z' },
    { id: 'running', savedAt: '2026-11-04T10:00:00Z', status: 'generating' },
    { id: 'c', savedAt: '2026-11-03T10:00:00Z', status: 'completed' },
    { id: 'a', savedAt: '2026-11-01T10:00:00Z' },
    { id: 'failed', savedAt: '2026-11-05T10:00:00Z', status: 'failed' },
  ]);
  assert.deepEqual(versions?.map((v) => [v.id, v.number]), [['c', 3], ['b', 2], ['a', 1]]);
  assert.equal(explanationVersions([{ id: 'a', savedAt: '2026-11-01T10:00:00Z' }]), undefined, 'One version: no picker');
});
