import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGroundingMaterial,
  checkGrounding,
  fencedBlocks,
  removeUngroundedSentences,
  splitSentences,
  ungroundedInSpan,
} from '../lib/explanation-grounding';

const QUEUE_DIFF = `--- src/queue/retry-queue.ts (modified) [h1]
@@ -10,12 +10,16 @@ export class RetryQueue {
 export class RetryQueue {
-  private static readonly MAX_ATTEMPTS = 3;
+  private static readonly MAX_ATTEMPTS = 5;
+  private readonly timeoutMs = 30 * 1000;
   constructor(private readonly store: JobStore) {}
-  enqueue(job: Job) {
+  async enqueue(job: Job, options?: { delayMs?: number }) {
+    const limit = 64;
     if (this.store.size() >= limit) throw new QueueFullError('queue is full');
+    await this.store.put(job.id, { status: 'pending', attempts: 0 });
   }
 }
--- src/queue/job-store.ts (added) [h2]
@@ -0,0 +1,8 @@
+export interface JobStore {
+  size(): number;
+  put(id: string, record: JobRecord): Promise<void>;
+}
+export function createMemoryStore(): JobStore {
+  return { size: () => 0, put: async () => {} };
+}
`;

const CONTEXT = `<story_arc>The queue now retries jobs through a PlannerInventedHelper.</story_arc>
<narrative_brief>Explain describeBackoff and the jitter.</narrative_brief>
<author_claims>
The PR description says this adds exponentialBackoff via computeBackoff().
</author_claims>
<file_contents_after>
  <file path="src/queue/errors.ts">
export class QueueFullError extends Error {}
export const QUEUE_DOCS_URL = 'https://example.invalid/queue';
  </file>
</file_contents_after>`;

const material = buildGroundingMaterial({ diff: [QUEUE_DIFF], context: [CONTEXT] });
const texts = (markdown: string) => checkGrounding(markdown, material).map((item) => item.text);
const grounded = (markdown: string) => assert.deepEqual(texts(markdown), [], markdown);
const flags = (markdown: string, expected: string[]) => assert.deepEqual(texts(markdown), expected, markdown);

void test('identifiers in the material are grounded; invented ones are reported with their sentence', () => {
  grounded('`RetryQueue` stores jobs through `JobStore`.');
  const items = checkGrounding('The queue is bounded. `RetryQueue` now calls `drainBacklog` first.', material);
  assert.deepEqual(items, [
    { text: 'drainBacklog', kind: 'identifier', sentence: '`RetryQueue` now calls `drainBacklog` first.' },
  ]);
});

void test('name() and name(args) read as name; generics and array suffixes are dropped', () => {
  grounded('`createMemoryStore()` returns a store, and `enqueue(job)` awaits `put`.');
  grounded('`Promise<void>` and `JobStore[]` are fine.');
  flags('`flushAll()` empties it.', ['flushAll']);
});

void test('Foo.bar: literal, or the member in the file that defines Foo', () => {
  grounded('`RetryQueue.MAX_ATTEMPTS` is now 5.'); // MAX_ATTEMPTS is in the file that defines RetryQueue
  grounded('`RetryQueue.enqueue` takes an options object.');
  grounded('`JobStore.put` stores the record.'); // put is in job-store.ts, which defines JobStore
  grounded('`this.store.put()` runs after the size check.');
  grounded('`job.id` keys the record.'); // a parameter: both names in one file
  flags('`JobStore.enqueue` is new.', ['JobStore.enqueue']); // enqueue exists, but not in the file that defines JobStore
  flags('`RetryQueue.drain` is new.', ['RetryQueue.drain']); // the member is nowhere
  grounded('`Promise.all` and `Math.ceil` are language names.');
  grounded('`RetryQueue::enqueue` and `RetryQueue#enqueue` resolve the same way.');
});

void test('paths pass on a suffix match, with or without a line number', () => {
  grounded('See `src/queue/retry-queue.ts`, `retry-queue.ts`, `queue/job-store.ts:3` and `errors.ts`.');
  grounded('Everything is under `src/queue/`.');
  grounded('`retry-queue.ts:12-14` holds the limit.');
  flags('The old code lived in `src/queue/legacy-queue.ts`.', ['src/queue/legacy-queue.ts']);
  flags('`lib/retry-queue.ts` changed.', ['lib/retry-queue.ts']);
  flags('`x.ts` changed.', ['x.ts']); // not a match inside another name
  grounded('`queue/errors.ts` is imported.');
});

void test('backticked numbers must be in the code; units and simple products are understood', () => {
  grounded('The limit is `64`.');
  grounded('`MAX_ATTEMPTS` goes from `3` to `5`.');
  grounded('It times out after `30s`, that is `30000` ms.'); // 30 * 1000 in the code
  flags('The limit is `128`.', ['128']);
  flags('It times out after `45s`.', ['45s']);
  grounded('`limit = 64` is checked first.');
  flags('`limit = 100` is checked first.', ['100']);
});

void test('string literals must be in the code', () => {
  grounded("New records start as `'pending'`.");
  grounded('The error says `"queue is full"`.');
  flags("New records start as `'queued-v2'`.", ["'queued-v2'"]);
});

void test('false alarms: keywords, primitive types and builtins are never reported', () => {
  grounded('It returns `null`, `undefined`, `true` or `false`, typed `string`, `number`, `boolean` or `void`.');
  grounded('`async` and `await` keep `Promise` order; `Map`, `Set`, `JSON` and `console` are builtins.');
  grounded('The SQL uses `SELECT`, `WHERE` and `JOIN`; Python uses `None` and `self`.');
});

void test('false alarms: common English in backticks is not reported, but invented compound names are', () => {
  grounded('The state moves to `pending`, then `done` or `failed`.');
  grounded('`status` is set before the `put`.');
  flags('It calls `rehydrate` on start.', ['rehydrate']);
  flags('It calls `queueRehydrate` on start.', ['queueRehydrate']);
});

void test('false alarms: numbers in prose that are not code facts are never checked', () => {
  grounded('This touches 2 files and 3 functions. Step 1 adds a limit; 40 lines change.');
  grounded('About 90% of callers need no change.');
});

void test('operators, punctuation and empty spans are ignored; flags and kebab names are literal text', () => {
  grounded('It uses `>=` and `?.` and `=>`.');
  grounded('The `retry-queue` file matters.');
  flags('Run it with `--force-drain`.', ['--force-drain']);
});

void test('prose the writer was given never grounds a name; author text grounds only when credited', () => {
  flags('`PlannerInventedHelper` retries jobs.', ['PlannerInventedHelper']); // from the story arc
  flags('`describeBackoff` adds jitter.', ['describeBackoff']); // from the narrative brief
  flags('`computeBackoff` doubles the delay.', ['computeBackoff']); // the author's claim, stated as fact
  grounded('The description says `computeBackoff` doubles the delay; the diff does not show it.');
  grounded('According to the PR, `exponentialBackoff` is added.');
});

void test('fenced blocks are not prose; headings, list items and table rows are checked', () => {
  grounded('```excerpt\nsrc/queue/retry-queue.ts:12-14\n```\n\n```ts\nimaginaryCall();\n```');
  flags('## How `drainBacklog` works\n\nIt runs.', ['drainBacklog']);
  flags('- `enqueue` waits\n- `drainBacklog` runs', ['drainBacklog']);
  flags('| Name | Role |\n|---|---|\n| `JobStore` | store |\n| `GhostStore` | none |', ['GhostStore']);
});

void test('findings are code material too (step B): their cited lines ground a name', () => {
  const withFindings = buildGroundingMaterial({
    diff: [QUEUE_DIFF],
    findings: [{ path: 'src/worker/drain.ts', text: 'export function drainBacklog(queue: RetryQueue) {}' }],
  });
  assert.deepEqual(checkGrounding('`drainBacklog` runs in `src/worker/drain.ts`.', withFindings), []);
});

void test('sentences split on sentence ends, never inside inline code or after an abbreviation', () => {
  assert.deepEqual(splitSentences('It calls `a.b. c` first. Then it stops, e.g. on `x`. Done!'), [
    'It calls `a.b. c` first.',
    'Then it stops, e.g. on `x`.',
    'Done!',
  ]);
  assert.deepEqual(ungroundedInSpan('  ', material), []);
});

void test('removal drops only the sentences with ungrounded items and keeps Markdown valid', () => {
  const removed = removeUngroundedSentences(
    'The queue is bounded. It calls `drainBacklog` first. `enqueue` waits for `put`.\n\n```excerpt\nsrc/queue/retry-queue.ts:12-14\n```',
    material
  );
  assert.equal(removed.removed, 1);
  assert.equal(
    removed.text,
    'The queue is bounded. `enqueue` waits for `put`.\n\n```excerpt\nsrc/queue/retry-queue.ts:12-14\n```'
  );
});

void test('removal: an emptied list item goes with its marker, and its nested items move up', () => {
  const { text, removed } = removeUngroundedSentences(
    '- `enqueue` waits.\n- `drainBacklog` runs.\n  - `put` stores the record.\n- `JobStore` is new.',
    material
  );
  assert.equal(removed, 1);
  assert.equal(text, '- `enqueue` waits.\n\n- `put` stores the record.\n- `JobStore` is new.');
  assert.deepEqual(checkGrounding(text, material), []);
});

void test('removal: a heading with an ungrounded name goes; a heading whose section empties goes too', () => {
  const { text, removed } = removeUngroundedSentences(
    '## Records start pending\n\nThe store sets `status`.\n\n## Draining\n\nIt calls `drainBacklog`.\n\n## Limits\n\nThe limit is `64`.',
    material
  );
  assert.equal(removed, 2);
  assert.equal(text, '## Records start pending\n\nThe store sets `status`.\n\n## Limits\n\nThe limit is `64`.');
  const heading = removeUngroundedSentences('## How `drainBacklog` works\n\nThe limit is `64`.', material);
  assert.equal(heading.text, 'The limit is `64`.');
});

void test('removal: table rows, quotes and indented paragraphs stay valid', () => {
  const table = removeUngroundedSentences(
    '| Name | Role |\n|---|---|\n| `JobStore` | store |\n| `GhostStore` | none |',
    material
  );
  assert.equal(table.text, '| Name | Role |\n|---|---|\n| `JobStore` | store |');
  const quote = removeUngroundedSentences('> The limit is `64`. It calls `drainBacklog`.', material);
  assert.equal(quote.text, '> The limit is `64`.');
  const nested = removeUngroundedSentences(
    '- `enqueue` waits.\n\n  It calls `drainBacklog`. The limit is `64`.',
    material
  );
  assert.equal(nested.text, '- `enqueue` waits.\n\n  The limit is `64`.');
  const all = removeUngroundedSentences('It calls `drainBacklog`.', material);
  assert.deepEqual(all, { text: '', removed: 1 });
});

void test('a fence indented inside a list item is code: never checked, always kept', () => {
  const markdown =
    '- `enqueue` waits for `put`.\n\n    ```excerpt\n    src/queue/retry-queue.ts:12-14\n    ```\n\n    ```ts\n    imaginaryCall();\n    ```';
  assert.deepEqual(checkGrounding(markdown, material), []);
  const { text, removed } = removeUngroundedSentences(`${markdown}\n- It calls \`drainBacklog\`.`, material);
  assert.equal(removed, 1);
  assert.equal(text, markdown);
});

void test('repository guidance (project instructions, custom commands, agents, skills) never grounds a name', () => {
  const withGuidance = buildGroundingMaterial({
    diff: [QUEUE_DIFF],
    context: [
      '<project_claude_context>\n<project_instructions source="CLAUDE.md">Always call `auditQueue` after a change.</project_instructions>\n<custom_commands>\n- /flushQueues — flushes\n</custom_commands>\n</project_claude_context>',
      '<custom_agents>\n- queueAuditor — reviews\n</custom_agents>',
    ],
  });
  assert.deepEqual(
    checkGrounding('It calls `auditQueue`, `flushQueues` and `queueAuditor`.', withGuidance).map((item) => item.text),
    ['auditQueue', 'flushQueues', 'queueAuditor']
  );
});

void test('floats compare as written: units and products are rounded before comparing', () => {
  const floats = buildGroundingMaterial({ diff: ['--- src/a.ts\n+const delayMs = 2300;\n+const share = 0.1 * 3;\n'] });
  assert.deepEqual(checkGrounding('It waits `2.3s`, and the share is `0.3`.', floats), []);
  assert.deepEqual(
    checkGrounding('It waits `2.4s`.', floats).map((item) => item.text),
    ['2.4s']
  );
});

void test('a heading left over a table that loses its header goes with it', () => {
  const { text, removed } = removeUngroundedSentences(
    '## Stores\n\n| `GhostStore` | role |\n|---|---|\n| a | b |\n\n## Limits\n\nThe limit is `64`.',
    material
  );
  assert.equal(text, '## Limits\n\nThe limit is `64`.');
  assert.equal(removed, 2);
});

void test('an opener with no closing fence is prose: the lines after it are still checked', () => {
  assert.deepEqual(
    checkGrounding('```\nIt calls `drainBacklog`.', material).map((item) => item.text),
    ['drainBacklog']
  );
});

void test('fenced blocks keep their relative indentation, dedented by the opener only', () => {
  assert.deepEqual(fencedBlocks('- a\n\n    ```ts\n    if (x) {\n      y();\n    }\n    ```'), [
    '```ts\nif (x) {\n  y();\n}\n```',
  ]);
});

void test('large integers compare exactly, without rounding', () => {
  const big = buildGroundingMaterial({ diff: ['--- src/a.ts\n+const id = 1234567890123456;\n'] });
  assert.deepEqual(checkGrounding('It is `1234567890123456`.', big), []);
  assert.deepEqual(
    checkGrounding('It is `1234567890123999`.', big).map((item) => item.text),
    ['1234567890123999']
  );
});

void test('standard-library exceptions and types of each language are never reported', () => {
  grounded('Any code that still calls `enqueue` with two arguments will raise `NoMethodError`.');
  grounded('Python raises `KeyError` or `ValueError`; Java throws `NullPointerException`.');
  grounded('C# throws `ArgumentException`; Go returns `io.EOF` or calls `panic`; Rust returns `Err`.');
  flags('It raises `QueueDrainedError`.', ['QueueDrainedError']);
});

void test('an explicit absence claim about a name is allowed; any other claim about it is not', () => {
  grounded('The diff has no `backoffDelay`, no growth and no cap.');
  grounded('There is no `drainBacklog`.');
  grounded('It does not call `drainBacklog`.');
  grounded("It doesn't define a `drainBacklog`.");
  grounded('`drainBacklog` is not defined anywhere.');
  grounded('It runs without `drainBacklog`.');
  // A list ending in the span, and "nothing calls" (research eval: "no URL and no `connect()` call").
  grounded('The client gets no URL and no `connect()` call.');
  grounded('There is no URL or `connect()` call.');
  grounded('It has neither a timeout nor `drainBacklog`.');
  grounded('Nothing calls `drainBacklog`.');
  grounded('The diff never calls `client.connect()`.');
  grounded('It never awaits `drainBacklog`.');
  grounded('`drainBacklog` is never called.');
  flags('It never fails, so `drainBacklog` runs.', ['drainBacklog']);
  flags('No retry is needed, or `drainBacklog` runs.', ['drainBacklog']);
  flags('`drainBacklog` now runs.', ['drainBacklog']);
  flags('It now calls `drainBacklog`, so nothing is lost.', ['drainBacklog']);
  flags('No retry is needed because `drainBacklog` runs.', ['drainBacklog']);
});

void test('values marked as examples may be illustrations; names in such a sentence are still checked', () => {
  grounded("For example, `'  ab-12 '` and `'AB-12'` give the same query.");
  grounded('A limit, e.g. `128`, would be safer.');
  flags("So `'  ab-12 '` and `'AB-12'` give the same query.", ["'  ab-12 '", "'AB-12'"]);
  flags('For example, `drainBacklog()` could run first.', ['drainBacklog']);
  flags('For example, see `src/queue/legacy-queue.ts`.', ['src/queue/legacy-queue.ts']);
});
