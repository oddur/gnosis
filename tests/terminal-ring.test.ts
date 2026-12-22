import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TERMINAL_RING_BYTES, createOutputRing } from '../lib/terminal-ring';

void test('the ring keeps the newest output up to its size, in whole chunks', () => {
  const ring = createOutputRing(10);
  assert.equal(ring.push('abcd'), 4);
  assert.equal(ring.push('efgh'), 8);
  assert.equal(ring.push(''), 8, 'nothing pushed, nothing counted');
  assert.equal(ring.push('ijkl'), 12);
  assert.deepEqual(ring.snapshot(), { data: 'efghijkl', end: 12 }, 'the oldest chunk went');
  assert.equal(ring.bytes(), 8);
});

void test('a chunk larger than the ring keeps its tail, by UTF-8 bytes, never half a character', () => {
  const ring = createOutputRing(8);
  ring.push('0123456789abcdef');
  assert.deepEqual(ring.snapshot(), { data: '89abcdef', end: 16 });
  const wide = createOutputRing(8);
  // Each "é" is 2 bytes, the emoji 4 (two UTF-16 units).
  wide.push('ééééé😀😀');
  const kept = wide.snapshot().data;
  assert.equal(kept, '😀😀');
  assert.ok(Buffer.byteLength(kept) <= 8);
  const odd = createOutputRing(5);
  odd.push('ab😀😀');
  assert.equal(odd.snapshot().data, '😀', 'not a lone half of the first emoji');
});

void test('the default ring holds 512 KB', () => {
  const ring = createOutputRing();
  const line = 'x'.repeat(1023) + '\n';
  for (let i = 0; i < 600; i++) ring.push(line);
  assert.equal(TERMINAL_RING_BYTES, 512 * 1024);
  assert.equal(ring.bytes(), 512 * 1024);
  assert.equal(ring.snapshot().end, 600 * 1024, 'end counts everything ever pushed');
  assert.equal(ring.end(), ring.snapshot().end, 'end() reads it without copying the output');
});
