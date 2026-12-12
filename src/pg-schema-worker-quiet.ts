/**
 * Imported before libpg-query by src/pg-schema-worker.ts. On import, libpg-query starts loading its WebAssembly from
 * beside the script, where the app does not ship it (the worker loads it from Resources instead), and Emscripten logs
 * that failure. Those two lines are dropped until the worker has loaded the parser; every other line still logs.
 */
const original = console.error;
const EXPECTED = /^(?:failed to asynchronously prepare wasm|Aborted\().*libpg-query\.wasm/;
console.error = (...args: unknown[]) => {
  if (args.length && EXPECTED.test(String(args[0]))) return;
  original(...args);
};
/** Restores console.error once the parser has loaded. */
export const restoreConsole = () => {
  console.error = original;
};
