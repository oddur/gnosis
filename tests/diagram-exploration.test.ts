import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diagramFocus,
  nextEntityBounds,
  normalizeDiagramExploration,
  usableEntityBounds,
  type DiagramExploration,
} from '../lib/diagram-exploration';
import { normalizeSvgIllustration } from '../lib/svg-illustration';
import { EXPLORATION_FIXTURE } from './fixtures/diagram-exploration';

void test('exploration preserves identities and evidence without prescribing geometry', () => {
  assert.deepEqual(normalizeSvgIllustration(EXPLORATION_FIXTURE), EXPLORATION_FIXTURE);
  assert.ok(EXPLORATION_FIXTURE.exploration);
  const diagram = structuredClone(EXPLORATION_FIXTURE.exploration);
  assert.deepEqual(diagramFocus(diagram, 'review'), ['review', 'review-read', 'cache']);
  assert.deepEqual(diagramFocus(diagram, 'preload-read'), ['preload-read', 'preload', 'cache']);
  assert.deepEqual(diagramFocus(diagram, 'missing'), []);
  assert.deepEqual(diagramFocus(diagram, null), []);
});
void test('untrusted exploration rejects broken endpoints, duplicate IDs, invalid evidence and oversized metadata', () => {
  const source = EXPLORATION_FIXTURE.exploration;
  assert.ok(source);
  for (const mutate of [
    (d: DiagramExploration) => {
      d.relationships[0].to = 'missing';
    },
    (d: DiagramExploration) => {
      d.relationships[0].id = d.entities[0].id;
    },
    (d: DiagramExploration) => {
      d.entities[0].id = '<script>';
    },
    (d: DiagramExploration) => {
      d.entities[0].evidence = { filePath: 'fixture.ts', startLine: -1 };
    },
    (d: DiagramExploration) => {
      d.entities[0].summary = 'x'.repeat(501);
    },
  ]) {
    const copy: DiagramExploration = structuredClone(source);
    mutate(copy);
    assert.equal(normalizeDiagramExploration(copy), null);
    assert.equal(normalizeSvgIllustration({ ...EXPLORATION_FIXTURE, exploration: copy }), null);
  }
});

void test('a drawing report without usable bounds keeps the last usable targets; a usable one replaces them', () => {
  const good = [
    { id: 'review', x: 10, y: 20, width: 120, height: 60 },
    { id: 'cache', x: 200, y: 20, width: 120, height: 60 },
  ];
  // Measured before the frame had a size: NaN boxes, or only empty ones.
  const unlaid = good.map((b) => ({ ...b, x: NaN, y: NaN, width: NaN, height: NaN }));
  const empty = good.map((b) => ({ ...b, x: 0, y: 0, width: 0, height: 0 }));
  for (const report of [unlaid, empty, [], undefined, 'bounds', [null], [{ ...good[0], x: Infinity }, good[1]]])
    assert.equal(nextEntityBounds(good, report), good, JSON.stringify(report));
  assert.equal(usableEntityBounds(unlaid), null);
  // The same bounds keep their identity, so the targets do not redraw.
  assert.equal(nextEntityBounds(good, structuredClone(good)), good);
  const moved = [{ ...good[0], x: 14 }, good[1]];
  assert.deepEqual(nextEntityBounds(good, moved), moved);
  // The first usable report replaces none.
  assert.deepEqual(nextEntityBounds([], good), good);
  // A group that draws nothing gets no target; the others still do.
  assert.deepEqual(nextEntityBounds([], [good[0], { id: 'cache', x: 5, y: 5, width: 0, height: 0 }]), [good[0]]);
  // Only the box: other fields a drawing sends are not kept.
  assert.deepEqual(usableEntityBounds([{ ...good[0], extra: 1 }]), [good[0]]);
});
