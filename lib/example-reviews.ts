/** Local examples only. These never enter the user's queue, history or GitHub actions. */
export interface ExampleFile {
  label: string;
  path: string;
  content: string;
  line: number;
  text: string;
}

export interface QuickExample {
  number: number;
  repo: string;
  author: string;
  title: string;
  branch: string;
  summary: string;
  topic: string;
  explanation: string;
  check: string;
  files: ExampleFile[];
}

const zeroRetries: QuickExample = {
  number: 500,
  repo: 'sample/engine',
  author: 'mira',
  title: 'Respect a retry limit of zero',
  branch: 'zero-retries',
  summary: 'A caller sets the retry limit to zero. Why does the client still send three more requests?',
  topic: 'Keep zero distinct from a missing limit',
  explanation: 'The client now respects an explicit zero and keeps the default for callers that omit the limit. Compare the fix with the regression test.',
  check: 'Check the return values for zero, a positive limit and an omitted limit.',
  files: [
    {
      label: 'Fix',
      path: 'retries.ts',
      content: ' function retries(limit?: number) {\n-  return limit || 3;\n+  return limit ?? 3;\n }',
      line: 2,
      text: 'The old `||` treated `0` as missing. With `??`, zero disables retries and an omitted limit still defaults to three.',
    },
    {
      label: 'Test',
      path: 'retries.test.ts',
      content: " test('retry limits', () => {\n+  expect(retries(0)).toBe(0);\n   expect(retries()).toBe(3);\n });",
      line: 2,
      text: 'This assertion fails with the old fallback. The next one checks that callers who omit the limit still get three retries.',
    },
  ],
};

// Only the listing ships at startup. The full diff and guide load with StackSampleReview.
export const practiceReview = {
  repo: 'oddur/gnosis',
  number: 591,
  author: 'oddur',
  title: 'Find stacked PRs that still need to move after a squash merge',
  additions: 367,
  deletions: 23,
  fileCount: 7,
  diagramCount: 3,
} as const;

export type Example = QuickExample | typeof practiceReview;

export const exampleReviews: Example[] = [
  practiceReview,
  {
    number: 428,
    repo: 'sample/engine',
    author: 'maya',
    title: 'Keep command processing responsive under load',
    branch: 'worker-pool',
    summary: 'The worker runs at most eight commands at once. New commands wait for a free slot, and cancelled commands leave the queue.',
    topic: 'Limit concurrent commands',
    explanation: 'A burst of requests used to start a worker for every command immediately. The semaphore makes the ninth request wait until one of the first eight finishes.',
    check: 'Cancel a queued command and check that the next command still runs.',
    files: [{
      label: 'Worker',
      path: 'src/dispatch.ts',
      content: [
        '+const slots = new Semaphore(8);',
        ' async function dispatch(cmd: Command) {',
        '-  return handle(cmd);',
        '+  const release = await slots.acquire(cmd.signal);',
        '+  try {',
        '+    return await handle(cmd);',
        '+  } finally {',
        '+    release();',
        '+  }',
        ' }',
      ].join('\n'),
      line: 7,
      text: 'The `finally` block releases the slot even when a command fails. Without `await`, it would release the slot before the command finished.',
    }],
  },
  {
    number: 314,
    repo: 'sample/desktop',
    author: 'theo',
    title: 'Keep the selected file after a refresh',
    branch: 'restore-selection',
    summary: 'Refreshing the tree used to move the selection to the first file. Now the selected file stays open even when new files appear above it.',
    topic: 'Match the selected path',
    explanation: 'The selection follows the file path. If someone removed the file, the next render falls back to the first available file.',
    check: 'Remove the selected file, then refresh both a populated tree and an empty one.',
    files: [{
      label: 'Selection',
      path: 'src/file-tree.ts',
      content: [
        ' function refresh(files: FileEntry[]) {',
        '-  select(files[0]);',
        '+  const path = selected?.path;',
        '+  const match = files.find(f => f.path === path);',
        '+  select(match ?? files[0]);',
        ' }',
      ].join('\n'),
      line: 4,
      text: 'When the tree is empty, both values are `undefined`. The selection clears.',
    }],
  },
  {
    number: 498,
    repo: 'sample/engine',
    author: 'jin',
    title: 'Keep the original deadline when a socket reconnects',
    branch: 'retry-deadline',
    summary: 'Each retry used to reset the timeout. A slow connection could keep a request alive indefinitely. All attempts now share one deadline.',
    topic: 'Reuse the request deadline',
    explanation: 'The deadline is calculated before the first attempt. Each connection receives only the time left in the original budget.',
    check: 'Simulate a timeout followed by a reconnect at the deadline.',
    files: [{
      label: 'Connection',
      path: 'src/connect.ts',
      content: [
        ' async function request(timeout: number) {',
        '+  const deadline = now() + timeout;',
        '   while (canRetry()) {',
        '-    await connect(timeout);',
        '+    const left = deadline - now();',
        '+    if (left <= 0) throw new Timeout();',
        '+    await connect(left);',
        '   }',
        ' }',
      ].join('\n'),
      line: 5,
      text: 'A retry stops immediately when the deadline has passed.',
    }],
  },
  zeroRetries,
];

export function examplePatch(file: ExampleFile) {
  const lines = file.content.split('\n');
  const after = lines.filter(line => !line.startsWith('-'));
  const added = lines.filter(line => line.startsWith('+')).length;
  return {
    added,
    removed: lines.length - after.length,
    hunkHeader: `@@ -1,${lines.length - added} +1,${after.length} @@`,
    code: after[file.line - 1].slice(1),
  };
}
