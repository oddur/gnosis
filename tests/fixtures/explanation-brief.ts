import type { ExplanationBrief } from '../../lib/explanation-brief';

/** A Brief that passes every check: about 220 words, two code names, ideas in sections 1 and 2. */
export function fixtureBrief(overrides: Partial<ExplanationBrief> = {}): ExplanationBrief {
  const sentence = 'The queue now waits for a free slot before it sends a command to the worker, so bursts no longer pile up.';
  return {
    headline: 'Commands now wait for a free queue slot before they run',
    lede: `${sentence} Reviewers can read this change as a capacity limit, not a new feature.`,
    whatChanged: [
      { title: 'A bounded queue', text: `${sentence} The \`dispatch\` path takes a slot first and gives it back when the command ends.`, section: 1 },
      { title: 'Batches adapt', text: `${sentence} A slow dispatch makes the next batch smaller, and a fast one lets it grow again.`, section: 2 },
    ],
    why: `According to the description, bursts of commands overloaded the worker. ${sentence}`,
    whatItMeans: `Operators see fewer timeouts during bursts. ${sentence} Nothing changes for a caller that sends one command at a time, and the order of commands stays the same.`,
    takeaways: [
      'Every command waits for a slot from `queue.acquire` before it runs.',
      'The slot is released when the command ends, also when it fails.',
      'A slow dispatch shrinks the next batch.',
    ],
    ...overrides,
  };
}
