import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_EXPLANATION_PREFERENCES } from '../lib/explanation-options';
import {
  explanationStyleChanged,
  normalizeStyleDefault,
  sameStyle,
  savedExplanationStyle,
  styleChangeText,
  styleDefault,
} from '../lib/explanation-style';

/** Regenerate when the explanation style changes (#480), as Reduce noise does (#479). */
const concise = { style: 'concise' as const, customInstructions: '' };
const inDepth = { style: 'in-depth' as const, customInstructions: '' };

void test('An explanation that used the repository style is out of date when that style changes', () => {
  const saved = styleDefault(concise, 'klang/engine');
  assert.deepEqual(saved, { style: 'concise', repository: 'klang/engine' });
  assert.equal(explanationStyleChanged(concise, saved, inDepth), true);
  assert.equal(explanationStyleChanged(concise, saved, concise), false, 'Unchanged');
});

void test('A style chosen for the explanation alone keeps it; older explanations are never flagged', () => {
  assert.equal(explanationStyleChanged(concise, styleDefault({ style: 'educational', customInstructions: '' }, 'r'), inDepth), false);
  assert.equal(explanationStyleChanged(concise, undefined, inDepth), false);
  assert.equal(explanationStyleChanged(undefined, styleDefault(concise, 'r'), inDepth), false);
  assert.equal(explanationStyleChanged(concise, styleDefault(concise, 'r'), undefined), false, 'Preferences not loaded yet');
});

void test('Custom counts its instructions', () => {
  const custom = (customInstructions: string) => ({ style: 'custom' as const, customInstructions });
  assert.equal(sameStyle(custom('Be brief.'), custom(' Be brief. ')), true);
  assert.equal(sameStyle(custom('Be brief.'), custom('Explain tests.')), false);
  assert.equal(sameStyle(concise, { ...concise, customInstructions: 'ignored' }), true, 'Instructions only matter for Custom');
  assert.equal(explanationStyleChanged(custom('Be brief.'), styleDefault(custom('Be brief.'), 'r'), custom('Explain tests.')), true);
  assert.match(styleChangeText(custom('a'), custom('b')), /Custom explanation instructions changed/);
  assert.equal(styleChangeText(concise, inDepth), 'Explanation style is now In Depth for this repository. This explanation used Concise.');
});

void test('The saved style is read the way main reads repository defaults, and checked when loaded', () => {
  const preferences = {
    repositorySettings: { 'klang/engine': { explanation: { ...DEFAULT_EXPLANATION_PREFERENCES, style: 'educational' as const } } },
    localExplanationPreferences: { 'local:/tmp/project': { style: 'in-depth' as const } },
  };
  assert.equal(savedExplanationStyle(preferences, 'klang/engine').style, 'educational');
  assert.equal(savedExplanationStyle(preferences, 'local:/tmp/project').style, 'in-depth');
  assert.equal(savedExplanationStyle(preferences, 'other/repo').style, 'concise', 'The default');
  assert.deepEqual(normalizeStyleDefault({ style: 'custom', customInstructions: 'x', repository: 'r' }), { style: 'custom', customInstructions: 'x', repository: 'r' });
  assert.deepEqual(normalizeStyleDefault({ style: 'concise', customInstructions: 'x', repository: 'r' }), { style: 'concise', repository: 'r' });
  assert.equal(normalizeStyleDefault({ style: 'odd', repository: 'r' }), undefined);
  assert.equal(normalizeStyleDefault({ style: 'concise' }), undefined);
});
