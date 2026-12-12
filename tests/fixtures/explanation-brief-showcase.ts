import type { ExplanationBrief } from '../../lib/explanation-brief';

/**
 * The Brief that the docs and gnosis.to screenshots show (recipe "explanation-brief" in scripts/docs-screenshots.json).
 * Every sentence is different and true to the workbench fixture's stack (tests/fixtures/workbench.tsx): the bounded
 * queue in section 1, adaptive batches in section 2, tests in section 3. The browser suites use fixtureBrief() instead.
 */
export function showcaseBrief(): ExplanationBrief {
  return {
    headline: 'Commands now wait for a free queue slot before they run',
    lede: 'This stack puts a limit on how many commands can wait for the worker. When the queue is full, a busy producer waits for room instead of growing memory, and commands still run in the order they arrive.',
    whatChanged: [
      {
        title: 'Dispatch takes a slot',
        text: '`dispatch` calls `queue.acquire` before it gives a command to the worker. A `finally` block calls `slot.release`, so a command that fails also frees its place.',
        section: 1,
      },
      {
        title: 'Batches follow latency',
        text: 'The scheduler sets the size of the next batch from how long the last dispatch took. Slow dispatches make batches smaller, and the dispatcher drains each batch before it accepts the next.',
        section: 2,
      },
    ],
    why: 'The description asks to keep command processing responsive under load. Before this stack, one producer could queue commands without limit and keep the worker busy while other producers waited.',
    whatItMeans:
      'During a burst, producers slow down and memory stays flat. A caller that sends one command at a time sees no change. The risk is in cancellation: a command cancelled in the middle of a batch must still give back its slot, which the tests in section 3 check.',
    takeaways: [
      'A command waits for a queue slot before the worker runs it.',
      'The slot goes back when the command ends, fails or is cancelled.',
      'Batch size follows dispatch latency; command order does not change.',
    ],
  };
}
