import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aptabaseEventUrl } from '../src/usage';
import { CONTENT, envelope, harness, type Harness } from './fakes';

const KEY = 'A-EU-0000000000';
const HOUR = 60 * 60 * 1000;
const READER_IP = '198.51.100.23';
const READER_AGENT = 'Mozilla/5.0 (Reader Test Browser)';
const REFERRER = 'https://example.com/where-the-reader-came-from';

async function link(h: Harness, versions = 1) {
  const session = await h.signIn();
  const created = await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: envelope() } });
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: string };
  for (let n = 2; n <= versions; n++)
    assert.equal(
      (await h.call('PUT', `/api/links/${id}/versions`, { token: session.accessToken, json: { envelope: envelope() } })).status,
      201
    );
  return id;
}

const read = (h: Harness, id: string, n: number) =>
  h.call('GET', `/api/links/${id}/versions/${n}`, {
    origin: CONTENT,
    headers: { 'CF-Connecting-IP': READER_IP, 'User-Agent': READER_AGENT, Referer: REFERRER },
  });

const events = (h: Harness) => h.aptabase.calls.map((call) => JSON.parse(call.body) as Record<string, unknown>);

void test('a blob fetch sends one share_view to Aptabase with only coarse props', async () => {
  const h = harness({ APTABASE_APP_KEY: KEY });
  const id = await link(h);
  const response = await read(h, id, 1);
  assert.equal(response.status, 200);
  await h.settle();

  assert.equal(h.aptabase.calls.length, 1);
  const [call] = h.aptabase.calls;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://eu.aptabase.com/api/v0/event');
  assert.equal(call.headers.get('App-Key'), KEY);
  const [event] = events(h);
  assert.equal(event.eventName, 'share_view');
  assert.deepEqual(event.props, { version: 'latest', first: true });
  assert.equal(typeof event.sessionId, 'string');
  assert.ok((event.systemProps as { sdkVersion?: string }).sdkVersion, 'Aptabase requires an SDK version');
  // Creating and reading the link's metadata sent nothing: only the envelope fetch counts.
  assert.equal((await h.call('GET', `/api/links/${id}`, { origin: CONTENT })).status, 200);
  await h.settle();
  assert.equal(h.aptabase.calls.length, 1);
});

void test('later views and older versions are told apart, each with a new session id', async () => {
  const h = harness({ APTABASE_APP_KEY: KEY });
  const id = await link(h, 2);
  await read(h, id, 2);
  h.clock.now += HOUR;
  await read(h, id, 2);
  h.clock.now += HOUR;
  await read(h, id, 1);
  await h.settle();
  const sent = events(h);
  assert.deepEqual(
    sent.map((event) => event.props),
    [
      { version: 'latest', first: true },
      { version: 'latest', first: false },
      { version: 'pinned', first: false },
    ]
  );
  assert.equal(new Set(sent.map((event) => event.sessionId)).size, 3);
});

void test('a script looping on a link sends one event per link per hour; the owner still sees every view', async () => {
  const h = harness({ APTABASE_APP_KEY: KEY });
  const id = await link(h);
  const other = await link(h);
  for (let i = 0; i < 10; i++) assert.equal((await read(h, id, 1)).status, 200);
  await h.settle();
  assert.equal(h.aptabase.calls.length, 1);
  assert.deepEqual(events(h)[0].props, { version: 'latest', first: true });
  assert.equal(h.db.row<{ view_count: number }>('SELECT view_count FROM links WHERE id = ?', id)?.view_count, 10);
  // Another link has its own hour.
  await read(h, other, 1);
  await h.settle();
  assert.equal(h.aptabase.calls.length, 2);
  // The next hour sends again: not a first view.
  h.clock.now += HOUR;
  await read(h, id, 1);
  await h.settle();
  assert.equal(h.aptabase.calls.length, 3);
  assert.deepEqual(events(h)[2].props, { version: 'latest', first: false });
});

void test('nothing about the reader or the link is sent', async () => {
  const h = harness({ APTABASE_APP_KEY: KEY });
  const id = await link(h);
  await read(h, id, 1);
  await h.settle();
  const [call] = h.aptabase.calls;
  const sent = `${call.url} ${JSON.stringify([...call.headers])} ${call.body}`;
  for (const secret of [READER_IP, READER_AGENT, REFERRER, id, 'octo'])
    assert.ok(!sent.includes(secret), `the event must not carry ${secret}`);
  assert.deepEqual([...call.headers.keys()].sort(), ['app-key', 'content-type']);
});

void test('with no app key, or one of no known region, nothing is claimed or sent', async () => {
  for (const key of [undefined, '', '  ', 'A-SH-123']) {
    const h = harness({ APTABASE_APP_KEY: key });
    const id = await link(h);
    assert.equal((await read(h, id, 1)).status, 200);
    await h.settle();
    assert.equal(h.aptabase.calls.length, 0);
    assert.equal(h.db.row<{ n: number }>("SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'view-event:%'")?.n, 0);
    assert.equal(h.db.row<{ view_count: number }>('SELECT view_count FROM links WHERE id = ?', id)?.view_count, 1);
  }
});

void test('the hour’s claim never stores the link id', async () => {
  const h = harness({ APTABASE_APP_KEY: KEY });
  const id = await link(h);
  await read(h, id, 1);
  const claims = h.db.db.prepare("SELECT key FROM rate_limits WHERE key LIKE 'view-event:%'").all() as { key: string }[];
  assert.equal(claims.length, 1);
  assert.ok(!claims[0].key.includes(id));
});

void test('an Aptabase failure never changes the response', async () => {
  for (const fail of ['reject', 'status'] as const) {
    const h = harness({ APTABASE_APP_KEY: KEY });
    h.aptabase.fail = fail;
    const id = await link(h);
    const response = await read(h, id, 1);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), envelope());
    await h.settle();
    assert.equal(h.aptabase.calls.length, 1);
    // The view is still counted for the owner.
    assert.equal(h.db.row<{ view_count: number }>('SELECT view_count FROM links WHERE id = ?', id)?.view_count, 1);
  }
});

void test('the region comes from the app key', () => {
  assert.equal(aptabaseEventUrl('A-EU-123'), 'https://eu.aptabase.com/api/v0/event');
  assert.equal(aptabaseEventUrl('A-US-123'), 'https://us.aptabase.com/api/v0/event');
  assert.equal(aptabaseEventUrl('A-SH-123'), null);
  assert.equal(aptabaseEventUrl('nonsense'), null);
});
