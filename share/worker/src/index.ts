import { handle } from './app';
import { cleanup } from './cleanup';
import type { Context, Env } from './env';

/** The share-link Worker (README.md). Routes: gnosis.to/e/*, gnosis.to/api/*, and the content origin. */

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const context = (env: Env, executionContext?: ExecutionContext): Context => ({
  env,
  now: () => Date.now(),
  fetch: (input, init) => fetch(input, init),
  ...(executionContext ? { waitUntil: (promise: Promise<unknown>) => executionContext.waitUntil(promise) } : {}),
});

export default {
  fetch(request: Request, env: Env, executionContext: ExecutionContext): Promise<Response> {
    return handle(context(env, executionContext), request);
  },
  scheduled(_controller: unknown, env: Env, executionContext: ExecutionContext): void {
    executionContext.waitUntil(cleanup(context(env)));
  },
};
