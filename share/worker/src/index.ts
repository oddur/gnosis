import { handle } from './app';
import { cleanup } from './cleanup';
import type { Context, Env } from './env';

/** The share-link Worker (README.md). Routes: gnosis.to/e/*, gnosis.to/api/*, and the content origin. */

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const context = (env: Env): Context => ({ env, now: () => Date.now(), fetch: (input, init) => fetch(input, init) });

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(context(env), request);
  },
  scheduled(_controller: unknown, env: Env, executionContext: ExecutionContext): void {
    executionContext.waitUntil(cleanup(context(env)));
  },
};
