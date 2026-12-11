import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SECURE_STORAGE_UNAVAILABLE, SecureStoreLockedError, createSecureJsonStore, isUnsignedBuild, plaintextPath } from '../src/secure-json-store';

/**
 * The secure JSON store (src/secure-json-store.ts): encrypted with the keychain, and in an unsigned build only, a 0600
 * plaintext file when the keychain can't encrypt. A signed build still fails closed.
 */

/** A keychain stand-in whose availability a test switches; the file holds a reversed, not plain, form of the text. */
function keychain(allowPlaintext: boolean, available = false) {
  const state = { available };
  return {
    state,
    encryption: {
      allowPlaintext,
      available: () => state.available,
      encrypt: (text: string) => {
        if (!state.available) throw new Error('no keychain');
        return Buffer.from(text.split('').reverse().join(''), 'utf8');
      },
      decrypt: (data: Buffer) => {
        if (!state.available) throw new Error('no keychain');
        return data.toString('utf8').split('').reverse().join('');
      },
    },
  };
}

function files() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-secure-store-'));
  const file = path.join(dir, 'share-session.enc');
  return { dir, file, plain: plaintextPath(file) };
}

const options = { empty: () => ({ login: '' }), parse: (value: unknown) => value as { login: string }, what: 'test value' };

void test('only development runs and local builds count as unsigned', () => {
  assert.equal(isUnsignedBuild(false, '0.1.2'), true, 'a development run');
  assert.equal(isUnsignedBuild(true, '0.43.0-local.7'), true, 'a packaged local test build');
  assert.equal(isUnsignedBuild(true, '0.42.0-beta.20'), false, 'a beta');
  assert.equal(isUnsignedBuild(true, '0.42.0'), false, 'a release');
  assert.equal(isUnsignedBuild(true, '0.42.0-localized.1'), false, 'only the -local tag');
});

void test('a signed build without the keychain fails closed and writes nothing', async () => {
  const { dir, file, plain } = files();
  const { encryption } = keychain(false);
  const store = createSecureJsonStore(file, encryption, options);
  await assert.rejects(store.update(() => ({ login: 'octo' }), { readCurrent: false }), { message: SECURE_STORAGE_UNAVAILABLE });
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(store.plaintext(), false);
  // A plaintext file left by an unsigned build is never read here.
  fs.writeFileSync(plain, JSON.stringify({ login: 'octo' }));
  assert.deepEqual(await createSecureJsonStore(file, encryption, options).load(), { login: '' });
});

void test('an unsigned build without the keychain saves a 0600 plaintext file, and says so', async () => {
  const { file, plain } = files();
  const { encryption } = keychain(true);
  const store = createSecureJsonStore(file, encryption, options);
  assert.equal(store.plaintext(), true, 'the next save goes to plaintext');
  await store.update(() => ({ login: 'octo' }), { readCurrent: false });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(plain, 'utf8')), { login: 'octo' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(plain).mode & 0o777, 0o600);
  assert.deepEqual(await createSecureJsonStore(file, encryption, options).load(), { login: 'octo' });
  await store.clear();
  assert.equal(fs.existsSync(plain), false);
});

void test('reads prefer the encrypted file, then the plaintext one', async () => {
  const { file, plain } = files();
  const { encryption, state } = keychain(true, true);
  fs.writeFileSync(file, encryption.encrypt(JSON.stringify({ login: 'encrypted' })));
  fs.writeFileSync(plain, JSON.stringify({ login: 'plain' }));
  const store = createSecureJsonStore(file, encryption, options);
  assert.deepEqual(await store.load(), { login: 'encrypted' });
  assert.equal(store.plaintext(), false);
  // Without the keychain the encrypted file (perhaps a signed build's) is left alone, and the plaintext one is read.
  state.available = false;
  const unsigned = createSecureJsonStore(file, encryption, options);
  assert.deepEqual(await unsigned.load(), { login: 'plain' });
  assert.equal(unsigned.plaintext(), true);
  await unsigned.update(() => ({ login: 'newer' }));
  assert.equal(fs.existsSync(file), true, 'the encrypted file stays');
  await unsigned.clear();
  assert.equal(fs.existsSync(file), true, 'clearing leaves the file this build cannot open');
  assert.equal(fs.existsSync(plain), false);
});

void test('a keychain that refuses in an unsigned build that can encrypt still reads as locked', async () => {
  const { file, plain } = files();
  const { encryption } = keychain(true, true);
  fs.writeFileSync(file, 'not ours');
  fs.writeFileSync(plain, JSON.stringify({ login: 'plain' }));
  await assert.rejects(createSecureJsonStore(file, encryption, options).load(), SecureStoreLockedError);
});

void test('once the keychain works, the next save is encrypted and the plaintext file goes', async () => {
  const { file, plain } = files();
  const { encryption, state } = keychain(true);
  const store = createSecureJsonStore(file, encryption, options);
  await store.update(() => ({ login: 'octo' }), { readCurrent: false });
  assert.equal(fs.existsSync(plain), true);
  state.available = true;
  const later = createSecureJsonStore(file, encryption, options);
  assert.deepEqual(await later.load(), { login: 'octo' }, 'read from plaintext before the move');
  await later.update((current) => ({ login: `${current.login}!` }));
  assert.equal(fs.existsSync(plain), false);
  assert.notEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ login: 'octo!' }), 'the file is encrypted');
  assert.equal(later.plaintext(), false);
  assert.deepEqual(await createSecureJsonStore(file, encryption, options).load(), { login: 'octo!' });
});
