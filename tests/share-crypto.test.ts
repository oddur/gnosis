import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SHARE_PLAINTEXT_BYTES,
  ShareCryptoError,
  decryptPayload,
  encryptPayload,
  exportShareKey,
  formatShareFragment,
  fromBase64Url,
  generateShareKey,
  importShareKey,
  parseShareFragment,
  shareLinkUrl,
  toBase64Url,
  type ShareEnvelope,
} from '../lib/share-crypto';

const payload = {
  format: 'gnosis-explanation',
  version: 1,
  meta: { title: 'Move the queue to SQLite ✓', repo: 'oddur/gnosis' },
  sections: Array.from({ length: 40 }, (_, index) => ({
    title: `Section ${index}`,
    prose: 'The same words again. '.repeat(50),
  })),
};

void test('a payload round-trips through an envelope, and the key through its fragment text', async () => {
  const key = await generateShareKey();
  const text = await exportShareKey(key);
  assert.match(text, /^[A-Za-z0-9_-]{43}$/);
  const envelope = await encryptPayload(payload, key);
  assert.equal(envelope.v, 1);
  assert.equal(fromBase64Url(envelope.iv).length, 12);
  // Gzip runs before encryption: the repeated prose shrinks.
  assert.ok(fromBase64Url(envelope.ct).length < JSON.stringify(payload).length / 4);
  assert.deepEqual(await decryptPayload(envelope, await importShareKey(text)), payload);
  // A JSON round trip of the envelope (as the server stores it) changes nothing.
  assert.deepEqual(await decryptPayload(JSON.parse(JSON.stringify(envelope)), key), payload);
});

void test('every envelope has its own IV', async () => {
  const key = await generateShareKey();
  const a = await encryptPayload(payload, key);
  const b = await encryptPayload(payload, key);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

void test('a wrong key fails', async () => {
  const envelope = await encryptPayload(payload, await generateShareKey());
  await assert.rejects(decryptPayload(envelope, await generateShareKey()), ShareCryptoError);
});

void test('a changed ciphertext, IV or version fails', async () => {
  const key = await generateShareKey();
  const envelope = await encryptPayload(payload, key);
  const flip = (text: string, at: number) => {
    const bytes = fromBase64Url(text);
    bytes[at] ^= 1;
    return toBase64Url(bytes);
  };
  const ct = fromBase64Url(envelope.ct);
  for (const changed of [
    { ...envelope, ct: flip(envelope.ct, 0) },
    { ...envelope, ct: flip(envelope.ct, ct.length - 1) },
    { ...envelope, ct: toBase64Url(ct.slice(0, -1)) },
    { ...envelope, iv: flip(envelope.iv, 3) },
  ] satisfies ShareEnvelope[])
    await assert.rejects(decryptPayload(changed, key), ShareCryptoError);
  for (const malformed of [
    null,
    'text',
    { ...envelope, v: 2 },
    { ...envelope, iv: 'not base64!' },
    { v: 1, iv: envelope.iv },
  ])
    await assert.rejects(decryptPayload(malformed, key), ShareCryptoError);
});

void test('a payload that inflates past the limit is refused', async () => {
  const key = await generateShareKey();
  const envelope = await encryptPayload({ text: 'a'.repeat(200_000) }, key);
  await assert.rejects(decryptPayload(envelope, key, 100_000), /too large/);
  assert.ok(MAX_SHARE_PLAINTEXT_BYTES >= 64 * 1024 * 1024);
});

void test('a key must be exactly 256 bits of base64url', async () => {
  await assert.rejects(importShareKey(toBase64Url(new Uint8Array(16))), ShareCryptoError);
  await assert.rejects(importShareKey('a+b/'), ShareCryptoError);
  await assert.rejects(importShareKey(''), ShareCryptoError);
  await importShareKey(toBase64Url(new Uint8Array(32)));
});

void test('base64url matches the platform and has one encoding per byte string', () => {
  for (let length = 0; length < 40; length++) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    const text = toBase64Url(bytes);
    assert.equal(text, Buffer.from(bytes).toString('base64url'));
    assert.deepEqual(fromBase64Url(text), bytes);
  }
  // `AB` and `AA` would both decode to one zero byte if leftover bits were ignored.
  assert.throws(() => fromBase64Url('AB'), ShareCryptoError);
  assert.throws(() => fromBase64Url('AAAAA'), ShareCryptoError);
  assert.throws(() => fromBase64Url('AA=='), ShareCryptoError);
});

void test('the fragment parses as key=value pairs and keeps the reader’s #s=', () => {
  const key = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const pairs = parseShareFragment(`#key=${key}&s=3`);
  assert.equal(pairs.get('key'), key);
  assert.equal(pairs.get('s'), '3');
  assert.deepEqual([...parseShareFragment('#s=2')], [['s', '2']]);
  assert.deepEqual([...parseShareFragment('')], []);
  assert.deepEqual(
    [...parseShareFragment('#&&s=1&flag&=x&bad=%E0%A4%A')],
    [
      ['s', '1'],
      ['flag', ''],
      ['bad', '%E0%A4%A'],
    ]
  );
  // The section changes; the key stays, and comes first.
  pairs.set('s', '4');
  pairs.set('v', '2');
  const text = formatShareFragment(new Map([['s', '4'], ...pairs]));
  assert.equal(text, `key=${key}&s=4&v=2`);
  assert.deepEqual(parseShareFragment(`#${text}`), pairs);
  assert.equal(
    shareLinkUrl('https://gnosis.to/', 'abc', key, new Map([['s', '1']])),
    `https://gnosis.to/e/abc#key=${key}&s=1`
  );
});
