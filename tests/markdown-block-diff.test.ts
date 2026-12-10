import test from 'node:test';
import assert from 'node:assert/strict';
import { isMarkdownDiffStyle, prefersWholeBlock, wordChangeStats } from '../lib/markdown-block-diff';

// Synthetic examples, tuned so a reader sees words where few changed, and blocks where most did.
const rewritten = [
  'The worker rejects every job with a stale lease token because the scheduler marks them expired, so the queue retries them (for example `nightly-export`) from the start of the batch.',
  'The worker accepts jobs with lease tokens it can renew and forwards them to the scheduler, so the queue keeps the original order (for example `nightly-export`) and skips nothing.',
] as const;
const light = [
  'The client retries a request three times before it returns an error. The delay increases after each attempt, and the request ID stays the same between attempts.',
  'The client retries a request five times before it returns an error. The delay increases after each attempt, and the request ID stays the same between attempts.',
] as const;

void test('word change stats count changed words and separate runs of change', () => {
  const stats = wordChangeStats('a b c d', 'a x c y z');
  assert.deepEqual(stats, { words: 9, removed: 2, added: 3, runs: 2, ratio: 5 / 9 });
  assert.deepEqual(wordChangeStats('same words', 'same  words'), { words: 4, removed: 0, added: 0, runs: 0, ratio: 0 });
  assert.equal(wordChangeStats('', '').ratio, 0);
});

void test('a heavily rewritten bullet with inline code shows as whole blocks', () => {
  const stats = wordChangeStats(...rewritten);
  assert.ok(stats.ratio > 0.5, `ratio ${stats.ratio}`);
  assert.equal(prefersWholeBlock(stats), true);
});

void test('a few words changed in a long paragraph keep the word view', () => {
  assert.equal(prefersWholeBlock(wordChangeStats(...light)), false);
  // Short blocks: one or two changed words read well inline even when they are most of the block.
  assert.equal(prefersWholeBlock(wordChangeStats('Stop after three attempts.', 'Stop after five tries.')), false);
  assert.equal(prefersWholeBlock(wordChangeStats('Before', 'After')), false);
  // A clause added to a short item is still readable as an insertion.
  assert.equal(
    prefersWholeBlock(wordChangeStats('Keep the request ID between attempts.', 'Keep the request ID between attempts, and log it.')),
    false
  );
});

void test('many scattered edits switch to whole blocks below the ratio threshold', () => {
  const stats = wordChangeStats(
    'Open the file, read the header, check the version, then parse the body and close the file when done today.',
    'Open the stream, read the preamble, check the checksum, then decode the body and close the stream when done today.'
  );
  assert.ok(stats.ratio < 0.4 && stats.runs >= 4, JSON.stringify(stats));
  assert.equal(prefersWholeBlock(stats), true);
  assert.equal(prefersWholeBlock(wordChangeStats('Retry policy', 'Backoff and cancellation rules')), true);
});

void test('the chosen style overrides the threshold, and unchanged text never splits', () => {
  assert.equal(prefersWholeBlock(wordChangeStats(...light), 'blocks'), true);
  assert.equal(prefersWholeBlock(wordChangeStats(...rewritten), 'words'), false);
  assert.equal(prefersWholeBlock(wordChangeStats('Same text.', 'Same text.'), 'blocks'), false);
  assert.equal(isMarkdownDiffStyle('blocks'), true);
  assert.equal(isMarkdownDiffStyle('lines'), false);
  assert.equal(isMarkdownDiffStyle(undefined), false);
});
