import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseShareSignInLink } from '../lib/deep-link';
import { createShareClient } from '../lib/share-client';
import { WEB_SIGNIN_MS, createShareService } from '../src/share-service';

/**
 * The browser sign-in in the main process (src/share-service.ts): PKCE and state kept here, the system browser, the
 * `gnosis://share-signin` link matched to the pending sign-in, and the 10-minute wait with Cancel. The fake gnosis.to
 * checks the verifier against the challenge the browser carried, as share/worker/src/web-signin.ts does.
 */
const ORIGIN = 'https://share.test';
const CODE = 'c'.repeat(43);
const OTHER_CODE = 'd'.repeat(43);

const encryption = {
  available: () => true,
  encrypt: (text: string) => Buffer.from(Buffer.from(text, 'utf8').toString('base64').split('').reverse().join(''), 'utf8'),
  decrypt: (data: Buffer) => Buffer.from(data.toString('utf8').split('').reverse().join(''), 'base64').toString('utf8'),
};

function setup(options: { browser?: boolean } = {}) {
  const hooks: { onSave?: () => void } = {};
  const methods = { web: true };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-web-'));
  const clock = { now: Date.UTC(2026, 11, 12, 12) };
  const opened: string[] = [];
  /** Handoff codes gnosis.to issued, each bound to the challenge of the sign-in it came from. */
  const issued = new Map<string, string>();
  const exchanges: { code: string; verifier: string }[] = [];
  const timers: { ms: number; fire: () => void }[] = [];
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/api/auth/methods') return Promise.resolve(json(methods));
    if (url.pathname !== '/api/auth/web/exchange' || init?.method !== 'POST') return Promise.resolve(json({ error: 'not_found', message: 'x' }, 404));
    const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as { code: string; verifier: string };
    exchanges.push(body);
    const challenge = issued.get(body.code);
    issued.delete(body.code);
    if (!challenge || createHash('sha256').update(body.verifier).digest('base64url') !== challenge)
      return Promise.resolve(json({ error: 'invalid_code', message: 'x' }, 400));
    return Promise.resolve(
      json({
        status: 'signed_in',
        accessToken: 'access-web',
        accessTokenExpiresAt: new Date(clock.now + 3600_000).toISOString(),
        refreshToken: 'refresh-web',
        account: { id: 7, login: 'octo' },
      })
    );
  };
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: fetcher }),
    linkOrigin: ORIGIN,
    // Saving runs `onSave` first: a test can act while the session is being saved.
    encryption: {
      ...encryption,
      encrypt: (text: string) => {
        hooks.onSave?.();
        return encryption.encrypt(text);
      },
    },
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => clock.now,
    openBrowser:
      options.browser === false
        ? undefined
        : (url) => {
            opened.push(url);
            return Promise.resolve();
          },
    // A timer the test fires: no real time passes.
    wait: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        timers.push({ ms, fire: resolve });
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  });
  /** What the browser carried to gnosis.to for the latest sign-in. */
  const started = () => {
    const url = new URL(opened.at(-1) ?? '');
    return { url, challenge: url.searchParams.get('challenge') ?? '', state: url.searchParams.get('state') ?? '' };
  };
  /** gnosis.to finished the sign-in in the browser: a handoff code for the latest challenge. */
  const issue = (code = CODE) => {
    issued.set(code, started().challenge);
    return code;
  };
  return { dir, clock, opened, exchanges, timers, service, started, issue, hooks, methods };
}

void test('the browser sign-in sends only a PKCE challenge and state, and redeems the returned code with the verifier', async () => {
  const context = setup();
  const pending = await context.service.beginWebSignIn();
  assert.equal(pending.expiresAt, context.clock.now + WEB_SIGNIN_MS);
  const { url, challenge, state } = context.started();
  assert.equal(`${url.origin}${url.pathname}`, `${ORIGIN}/api/auth/web/start`);
  assert.equal(url.searchParams.get('redirect'), 'gnosis');
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.match(state, /^[A-Za-z0-9_-]{16,128}$/);
  // The renderer gets an id, never the state or the verifier.
  assert.deepEqual(Object.keys(pending).sort(), ['expiresAt', 'id']);
  const completion = context.service.completeWebSignIn(pending.id);
  assert.equal(context.service.receiveWebSignIn({ state, code: context.issue() }), true);
  assert.deepEqual(await completion, { signedIn: true, login: 'octo' });
  const [exchange] = context.exchanges;
  assert.equal(exchange.code, CODE);
  assert.equal(createHash('sha256').update(exchange.verifier).digest('base64url'), challenge, 'the verifier matches the challenge');
  assert.ok(!url.href.includes(exchange.verifier), 'the verifier never went to the browser');
  assert.deepEqual(await context.service.status(), { signedIn: true, login: 'octo' });
  const stored = fs.readFileSync(path.join(context.dir, 'share-session.enc'), 'utf8');
  assert.equal(stored.includes('access-web') || stored.includes('refresh-web'), false, 'the session is saved encrypted');
});

void test('a return is used only when its state matches the pending sign-in, and only once', async () => {
  const context = setup();
  assert.equal(context.service.receiveWebSignIn({ state: 'x'.repeat(43), code: CODE }), false, 'nothing pending');
  const pending = await context.service.beginWebSignIn();
  const { state } = context.started();
  const completion = context.service.completeWebSignIn(pending.id);
  const wrong = `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}`;
  assert.equal(context.service.receiveWebSignIn({ state: wrong, code: OTHER_CODE }), false, 'another state is ignored');
  assert.equal(context.service.receiveWebSignIn({ state: state.slice(1), code: OTHER_CODE }), false);
  assert.equal(context.service.receiveWebSignIn({ state, code: context.issue() }), true);
  assert.equal(context.service.receiveWebSignIn({ state, code: OTHER_CODE }), false, 'a second return is ignored');
  await completion;
  assert.deepEqual(context.exchanges.map((exchange) => exchange.code), [CODE], 'only the matching code was exchanged');
});

void test('the wait ends after 10 minutes, on Cancel, or when GitHub says no; a late return is ignored', async () => {
  const timedOut = setup();
  const first = await timedOut.service.beginWebSignIn();
  const waiting = timedOut.service.completeWebSignIn(first.id);
  await Promise.resolve();
  assert.deepEqual(timedOut.timers.map((timer) => timer.ms), [WEB_SIGNIN_MS]);
  timedOut.clock.now += WEB_SIGNIN_MS;
  timedOut.timers[0].fire();
  await assert.rejects(waiting, (error: Error & { code?: string }) => error.code === 'expired');
  assert.equal(timedOut.service.receiveWebSignIn({ state: timedOut.started().state, code: timedOut.issue() }), false);
  assert.equal(timedOut.exchanges.length, 0);
  assert.equal((await timedOut.service.status()).signedIn, false);

  const cancelled = setup();
  const second = await cancelled.service.beginWebSignIn();
  const pending = cancelled.service.completeWebSignIn(second.id);
  cancelled.service.cancelSignIn(second.id);
  await assert.rejects(pending, /cancelled/);
  assert.equal(cancelled.service.receiveWebSignIn({ state: cancelled.started().state, code: cancelled.issue() }), false);
  assert.equal(cancelled.exchanges.length, 0);

  const denied = setup();
  const third = await denied.service.beginWebSignIn();
  const refused = denied.service.completeWebSignIn(third.id);
  assert.equal(denied.service.receiveWebSignIn({ state: denied.started().state, error: 'denied' }), true);
  await assert.rejects(refused, (error: Error & { code?: string }) => error.code === 'denied');
  assert.equal(denied.exchanges.length, 0);
});

void test('a new sign-in replaces the last, and a code gnosis.to refuses signs nobody in', async () => {
  const context = setup();
  const first = await context.service.beginWebSignIn();
  const firstState = context.started().state;
  const replaced = context.service.completeWebSignIn(first.id);
  const second = await context.service.beginWebSignIn();
  await assert.rejects(replaced, /cancelled/);
  assert.notEqual(context.started().state, firstState, 'a new state each time');
  assert.equal(context.service.receiveWebSignIn({ state: firstState, code: CODE }), false, 'the old state is dead');
  const completion = context.service.completeWebSignIn(second.id);
  // A code that isn't bound to this sign-in's challenge: gnosis.to refuses it.
  assert.equal(context.service.receiveWebSignIn({ state: context.started().state, code: OTHER_CODE }), true);
  await assert.rejects(completion, (error: Error & { code?: string }) => error.code === 'invalid_code');
  assert.equal((await context.service.status()).signedIn, false);
});

void test('a browser that can’t be opened ends the sign-in at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-web-'));
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: () => Promise.reject(new Error('no network in this test')) }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    openBrowser: () => Promise.reject(new Error('no browser')),
  });
  await assert.rejects(service.beginWebSignIn(), /no browser/);
  assert.equal(service.receiveWebSignIn({ state: 'x'.repeat(43), code: CODE }), false);
});

void test('gnosis://share-signin is read strictly', () => {
  const state = 's'.repeat(43);
  const schemes = ['gnosis'];
  assert.deepEqual(parseShareSignInLink(`gnosis://share-signin?code=${CODE}&state=${state}`, schemes), { state, code: CODE });
  assert.deepEqual(parseShareSignInLink(`GNOSIS://share-signin/?state=${state}&code=${CODE}`, schemes), { state, code: CODE });
  assert.deepEqual(parseShareSignInLink(`gnosis://share-signin?error=denied&state=${state}`, schemes), { state, error: 'denied' });
  assert.deepEqual(parseShareSignInLink(`gnosis://share-signin?error=rate_limited&state=${state}`, schemes), { state, error: 'rate_limited' });
  for (const raw of [
    `gnosis-dev://share-signin?code=${CODE}&state=${state}`,
    `gnosis://share-signin/extra?code=${CODE}&state=${state}`,
    `gnosis://share-signin?code=${CODE}&state=${state}#frag`,
    `gnosis://share-signin?code=${CODE}&code=${CODE}&state=${state}`,
    `gnosis://share-signin?code=${CODE}`,
    `gnosis://share-signin?code=short&state=${state}`,
    `gnosis://share-signin?code=${CODE}&state=short`,
    `gnosis://share-signin?code=${CODE}&error=denied&state=${state}`,
    `gnosis://share-signin?error=other&state=${state}`,
    `gnosis://pr/o/r/1?code=${CODE}&state=${state}`,
    `https://share-signin?code=${CODE}&state=${state}`,
  ])
    assert.equal(parseShareSignInLink(raw, schemes), null, raw);
  assert.equal(parseShareSignInLink(42, schemes), null);
});

void test('Sign in with GitHub uses the browser only when this build and gnosis.to can do it', async () => {
  const ready = setup();
  assert.equal(await ready.service.signInMethod(), 'web');
  ready.methods.web = false;
  assert.equal(await ready.service.signInMethod(), 'code', 'no client secret on gnosis.to yet');
  ready.methods.web = true;
  assert.equal(await ready.service.signInMethod(), 'web', 'asked again each time');
  assert.equal(await setup({ browser: false }).service.signInMethod(), 'code', 'a development build');
});

void test('an error sent back from gnosis.to ends the wait at once, with its reason', async () => {
  const context = setup();
  const pending = await context.service.beginWebSignIn();
  const waiting = context.service.completeWebSignIn(pending.id);
  assert.equal(context.service.receiveWebSignIn({ state: context.started().state, error: 'rate_limited' }), true);
  await assert.rejects(waiting, (error: Error & { code?: string }) => error.code === 'rate_limited');
  assert.equal(context.exchanges.length, 0);
});

void test('a sign-in cancelled while it saves is not kept', async () => {
  const context = setup();
  const pending = await context.service.beginWebSignIn();
  const completion = context.service.completeWebSignIn(pending.id);
  context.hooks.onSave = () => {
    context.hooks.onSave = undefined;
    context.service.cancelSignIn(pending.id);
  };
  assert.equal(context.service.receiveWebSignIn({ state: context.started().state, code: context.issue() }), true);
  await assert.rejects(completion, /cancelled/);
  assert.deepEqual(await context.service.status(), { signedIn: false, login: null });
});
