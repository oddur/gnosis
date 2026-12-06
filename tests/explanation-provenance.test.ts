import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explanationProvenance, provenanceText } from '../lib/explanation-provenance';
import type { ReviewGuide } from '../lib/types';

const head = '1f3a9c2d4e5b6a7980f1e2d3c4b5a69788796a5b';
const base = '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d';
const when = (iso: string) => `at ${iso}`;

void test('the provenance line uses what the explanation saved', () => {
  const provenance = explanationProvenance({
    headSha: head,
    baseSha: base,
    generatedWith: { provider: 'claude', model: 'claude-opus-5-5' },
    generatedAt: '2026-12-03T14:02:00.000Z',
  } as Partial<ReviewGuide> as ReviewGuide);
  assert.deepEqual(provenance, { head, base, model: 'Opus 5.5', when: '2026-12-03T14:02:00.000Z' });
  assert.equal(provenanceText(provenance, when), 'Explains head 1f3a9c2 against base 9e8d7c6 · Opus 5.5 · at 2026-12-03T14:02:00.000Z');
});

void test('unknown values are left out, never invented', () => {
  assert.deepEqual(explanationProvenance({} as ReviewGuide), {});
  assert.equal(provenanceText({}, when), '');
  // Not revisions, not a time: omitted.
  const odd = explanationProvenance({ headSha: 'head-1', baseSha: '', generatedAt: 'yesterday' } as Partial<ReviewGuide> as ReviewGuide);
  assert.deepEqual(odd, {});
  // An older explanation: no generatedWith or generatedAt, but its options' model and its snapshot's time.
  const older = explanationProvenance({
    baseSha: base,
    explanationOptions: { model: 'claude-sonnet-5-5' },
    snapshot: { capturedAt: '2026-11-01T09:00:00.000Z' },
  } as unknown as ReviewGuide);
  assert.deepEqual(older, { base, model: 'Sonnet 5.5', when: '2026-11-01T09:00:00.000Z' });
  assert.equal(provenanceText(older, when), 'Explains changes against base 9e8d7c6 · Sonnet 5.5 · at 2026-11-01T09:00:00.000Z');
  // A model this build does not know shows as saved.
  assert.equal(explanationProvenance({ generatedWith: { provider: 'claude', model: 'claude-next' } } as unknown as ReviewGuide).model, 'claude-next');
});

void test('a working-tree explanation never shows its synthetic head', () => {
  const worktree = explanationProvenance({
    prUrl: 'local:/Users/me/repo#worktree',
    headSha: head,
    baseSha: base,
  } as Partial<ReviewGuide> as ReviewGuide);
  assert.deepEqual(worktree, { worktree: true, base });
  assert.equal(provenanceText(worktree, when), 'Explains the working tree against base 9e8d7c6');
  // A committed local range keeps its head.
  assert.equal(explanationProvenance({ prUrl: 'local:/Users/me/repo#a..b', headSha: head } as ReviewGuide).head, head);
});
