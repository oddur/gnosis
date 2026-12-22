import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SecureStoreLockedError, allowsPlaintextStore, createSecureJsonStore, isUnsignedBuild, unsignedPath } from '../src/secure-json-store';

/**
 * The secure JSON store (src/secure-json-store.ts): a signed build keeps the value encrypted with the keychain and fails
 * closed without it. An unsigned build keeps plaintext (0600) in its own file and never touches the signed build's.
 */

/** A keychain stand-in that records every call; the file holds a reversed, not plain, form of the text. */
function keychain(allowPlaintext: boolean, available = true) {
  const calls: string[] = [];
  return {
    calls,
    encryption: {
      allowPlaintext,
      available: () => (calls.push('available'), available),
      encrypt: (text: string) => (calls.push('encrypt'), Buffer.from(text.split('').reverse().join(''), 'utf8')),
      decrypt: (data: Buffer) => (calls.push('decrypt'), data.toString('utf8').split('').reverse().join('')),
    },
  };
}

function files(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-secure-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'share-session.enc');
  return { dir, file, unsigned: unsignedPath(file) };
}

const options = { empty: () => ({ login: '' }), parse: (value: unknown) => value as { login: string }, what: 'test value' };

void test('only development runs and local builds count as unsigned', () => {
  assert.equal(isUnsignedBuild(false, '0.1.2'), true, 'a development run');
  assert.equal(isUnsignedBuild(true, '0.43.0-local.7'), true, 'a packaged local test build');
  assert.equal(isUnsignedBuild(true, '0.42.0-beta.20'), false, 'a beta');
  assert.equal(isUnsignedBuild(true, '0.42.0'), false, 'a release');
  assert.equal(isUnsignedBuild(true, '0.42.0-localized.1'), false, 'only the -local tag');
  assert.equal(unsignedPath('/data/share-links.enc'), '/data/share-links.unsigned.json');
});

void test('plaintext is allowed only for unsigned macOS builds', () => {
  assert.equal(allowsPlaintextStore('darwin', false, '0.1.2'), true, 'a macOS development run');
  assert.equal(allowsPlaintextStore('darwin', true, '0.43.0-local.7'), true, 'a macOS local build');
  assert.equal(allowsPlaintextStore('darwin', true, '0.42.0'), false, 'a signed macOS release');
  assert.equal(allowsPlaintextStore('linux', false, '0.1.2'), false, 'a Linux development run');
  assert.equal(allowsPlaintextStore('win32', true, '0.43.0-local.7'), false, 'a Windows local build');
});

void test('a signed build without the keychain fails closed and writes nothing', async (t) => {
  const { dir, file } = files(t);
  const store = createSecureJsonStore(file, keychain(false, false).encryption, options);
  await assert.rejects(store.update(() => ({ login: 'octo' }), { readCurrent: false }), { message: 'Secure storage is unavailable. Unlock your system keychain, then try again.' });
  assert.deepEqual(fs.readdirSync(dir), []);
});

void test('a signed build never touches the unsigned file', async (t) => {
  const { file, unsigned } = files(t);
  fs.writeFileSync(unsigned, JSON.stringify({ login: 'unsigned' }));
  const store = createSecureJsonStore(file, keychain(false).encryption, options);
  assert.deepEqual(await store.load(), { login: '' }, 'the unsigned file is not read');
  await store.update(() => ({ login: 'signed' }));
  assert.notEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ login: 'signed' }), 'encrypted');
  await store.setAside();
  await store.clear();
  assert.deepEqual(JSON.parse(fs.readFileSync(unsigned, 'utf8')), { login: 'unsigned' }, 'the unsigned file is untouched');
});

void test('an unsigned build keeps a 0600 plaintext file of its own, without the keychain or the signed file', async (t) => {
  const { dir, file, unsigned } = files(t);
  const signed = Buffer.from('signed build data');
  fs.writeFileSync(file, signed);
  const { encryption, calls } = keychain(true);
  const store = createSecureJsonStore(file, encryption, options);
  assert.deepEqual(await store.load(), { login: '' }, 'the signed file is not read');
  await store.update(() => ({ login: 'octo' }), { readCurrent: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(unsigned, 'utf8')), { login: 'octo' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(unsigned).mode & 0o777, 0o600);
  assert.deepEqual(await createSecureJsonStore(file, encryption, options).load(), { login: 'octo' });
  await store.clear();
  assert.equal(fs.existsSync(unsigned), false);
  assert.deepEqual(calls, [], 'safeStorage is never asked');
  assert.deepEqual(fs.readFileSync(file), signed, 'the signed file is untouched');
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
});

void test('setAside in an unsigned build moves only its own unreadable file', async (t) => {
  const { dir, file, unsigned } = files(t);
  fs.writeFileSync(file, 'signed build data');
  fs.writeFileSync(unsigned, 'not json');
  const store = createSecureJsonStore(file, keychain(true).encryption, options);
  await assert.rejects(store.load(), SecureStoreLockedError);
  await store.setAside();
  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 2);
  assert.equal(names[0], path.basename(file));
  assert.match(names[1], /^share-session\.unsigned\.json\.unreadable-\d+$/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'signed build data');
  assert.deepEqual(await store.load(), { login: '' });
});
