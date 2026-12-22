// The sample stack's first change: `dispatch` in src/command-queue.ts takes a queue slot. One source for the
// workbench fixture's first explanation section (tests/fixtures/workbench.tsx), the docs screenshot scenes that serve
// the file's contents (scripts/docs-screenshot-steps.ts) and the screenshot Brief's unit test.

export const COMMAND_QUEUE_BEFORE = 'export async function dispatch(command) {\n  return worker.run(command);\n}\n';
export const COMMAND_QUEUE_AFTER =
  'export async function dispatch(command) {\n  const slot = await queue.acquire();\n  try {\n    return await worker.run(command);\n  } finally {\n    slot.release();\n  }\n}\n';
/** The whole change as one hunk: lines 1-3 before, 1-8 after. */
export const COMMAND_QUEUE_HUNK = {
  hunkHeader: '@@ -1,3 +1,8 @@',
  content:
    ' export async function dispatch(command) {\n-  return worker.run(command);\n+  const slot = await queue.acquire();\n+  try {\n+    return await worker.run(command);\n+  } finally {\n+    slot.release();\n+  }\n }',
};
