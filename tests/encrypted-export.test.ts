import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pbkdf2Sync } from 'node:crypto';
import {
  DEFAULT_PBKDF2_ITERATIONS,
  ENCRYPTED_EXPORT_FORMAT,
  MAX_PBKDF2_ITERATIONS,
  PassphraseCryptoError,
  checkEncryptedExport,
  decryptWithPassphrase,
  encryptWithPassphrase,
  isEncryptedExport,
  passFragment,
  takePassFragment,
  type EncryptedExport,
} from '../lib/passphrase-crypto';
import { decryptPayload, fromBase64Url, toBase64Url } from '../lib/share-crypto';
import { GENERATED_WORD_COUNT, PASSPHRASE_WORDS, generatePassphrase, generatedEntropyBits } from '../lib/passphrase-words';
import { MIN_PASSPHRASE_LENGTH, passphraseStrength } from '../lib/passphrase-strength';
import { explanationExportHtml, readerTemplate } from '../lib/explanation-export-html';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { exportFileName, validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';
import { ENCRYPTED_EXPORT_FILE_NAME, registerExplanationExport } from '../src/explanation-export';
import { CODE_MARKER, exportFixtureReview } from './fixtures/explanation-export';

/** Tests use a low work factor; the app's default is checked once, on a tiny payload. */
const FAST = { iterations: 1000 };
const PASSPHRASE = 'orbit maple sincere unwind gravy tadpole';

const renderers: SnapshotRenderers = {
  mermaid: (_source, dark) => Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"><g class="node"></g></svg>`),
  theme: () => 'gnosis-github-dark',
  diff: (file) => Promise.resolve(file.hunks.map((hunk) => `<pre data-diff=""><code>${hunk.rows.map((row) => `<div data-line-type="${row.type}">${row.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div>`).join('')}</code></pre>`)),
};
const snapshot = () => buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: '0.43.0', now: new Date('2026-11-20T12:00:00Z') }, renderers);
const reason = (expected: string) => (error: unknown) => error instanceof PassphraseCryptoError && error.reason === expected;

void test('a snapshot round-trips under a passphrase, with PBKDF2-SHA256 over the stated salt and work factor', async () => {
  const value = await snapshot();
  const file = await encryptWithPassphrase(value, PASSPHRASE, FAST);
  assert.equal(file.format, ENCRYPTED_EXPORT_FORMAT);
  assert.equal(file.v, 1);
  assert.deepEqual({ name: file.kdf.name, hash: file.kdf.hash, iterations: file.kdf.iterations }, { name: 'PBKDF2', hash: 'SHA-256', iterations: 1000 });
  assert.equal(fromBase64Url(file.kdf.salt).length, 16);
  assert.deepEqual(await decryptWithPassphrase(JSON.parse(JSON.stringify(file)), PASSPHRASE), value);
  // The key is exactly PBKDF2-HMAC-SHA256(passphrase, salt, iterations) to 256 bits: Node's own PBKDF2 opens it.
  const raw = pbkdf2Sync(PASSPHRASE, fromBase64Url(file.kdf.salt), 1000, 32, 'sha256');
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
  assert.deepEqual(await decryptPayload(file.envelope, key), value);
  // A fresh salt and IV each time.
  const again = await encryptWithPassphrase(value, PASSPHRASE, FAST);
  assert.notEqual(again.kdf.salt, file.kdf.salt);
  assert.notEqual(again.envelope.iv, file.envelope.iv);
});

void test('the app’s default work factor is at least 600k iterations, and is what a file records', async () => {
  assert.ok(DEFAULT_PBKDF2_ITERATIONS >= 600_000);
  const file = await encryptWithPassphrase({ a: 1 }, PASSPHRASE);
  assert.equal(file.kdf.iterations, DEFAULT_PBKDF2_ITERATIONS);
  assert.deepEqual(await decryptWithPassphrase(file, PASSPHRASE), { a: 1 });
});

void test('a wrong passphrase, or any change to the file, fails cleanly', async () => {
  const file = await encryptWithPassphrase({ title: 'secret' }, PASSPHRASE, FAST);
  await assert.rejects(decryptWithPassphrase(file, 'orbit maple sincere unwind gravy tadpoles'), reason('passphrase'));
  await assert.rejects(decryptWithPassphrase(file, ''), reason('passphrase'));
  // GCM authenticates the ciphertext; a changed salt or work factor derives another key.
  const ct = fromBase64Url(file.envelope.ct);
  ct[0] ^= 1;
  await assert.rejects(decryptWithPassphrase({ ...file, envelope: { ...file.envelope, ct: toBase64Url(ct) } }, PASSPHRASE), reason('passphrase'));
  const salt = fromBase64Url(file.kdf.salt);
  salt[0] ^= 1;
  await assert.rejects(decryptWithPassphrase({ ...file, kdf: { ...file.kdf, salt: toBase64Url(salt) } }, PASSPHRASE), reason('passphrase'));
  await assert.rejects(decryptWithPassphrase({ ...file, kdf: { ...file.kdf, iterations: 1001 } }, PASSPHRASE), reason('passphrase'));
  // The same words typed in another Unicode form, or with a stray space from a copy, still open it.
  const accented = await encryptWithPassphrase({ a: 1 }, 'café crème brûlée soufflé', FAST);
  assert.deepEqual(await decryptWithPassphrase(accented, ' café crème brûlée soufflé\n'), { a: 1 });
});

void test('the format is versioned, and its settings are checked before any work', async () => {
  const file = await encryptWithPassphrase({ a: 1 }, PASSPHRASE, FAST);
  assert.equal(isEncryptedExport(file), true);
  assert.equal(isEncryptedExport(await snapshot()), false, 'a plain snapshot is not encrypted');
  assert.equal(checkEncryptedExport(file), file);
  // A later version is refused as such, not as a wrong passphrase.
  await assert.rejects(decryptWithPassphrase({ ...file, v: 2 }, PASSPHRASE), reason('version'));
  const broken: [string, unknown][] = [
    ['another KDF', { ...file, kdf: { ...file.kdf, name: 'scrypt' } }],
    ['another hash', { ...file, kdf: { ...file.kdf, hash: 'SHA-1' } }],
    ['too much work', { ...file, kdf: { ...file.kdf, iterations: MAX_PBKDF2_ITERATIONS + 1 } }],
    ['no work', { ...file, kdf: { ...file.kdf, iterations: 0 } }],
    ['a short salt', { ...file, kdf: { ...file.kdf, salt: toBase64Url(new Uint8Array(8)) } }],
    ['a salt that is not base64url', { ...file, kdf: { ...file.kdf, salt: '!!!' } }],
    ['no envelope', { ...file, envelope: undefined }],
    ['an envelope of another version', { ...file, envelope: { ...file.envelope, v: 2 } }],
  ];
  for (const [name, value] of broken) await assert.rejects(decryptWithPassphrase(value, PASSPHRASE), reason('damaged'), name);
  await assert.rejects(encryptWithPassphrase({ a: 1 }, '   ', FAST), reason('passphrase'), 'no empty passphrase');
});

void test('an encrypted file holds no title, repository, PR, file name, code or prose in the clear', async () => {
  const value = await snapshot();
  const template = readerTemplate('/* reader */', '/* styles */');
  const plain = explanationExportHtml(template, value);
  const html = explanationExportHtml(template, await encryptWithPassphrase(value, PASSPHRASE, FAST));
  const paths = [...new Set(value.sections.flatMap((section) => section.files.map((file) => file.path)))];
  const visible = [value.meta.title, value.meta.repo, ...paths, ...paths.map((p) => p.split('/').pop() ?? p), CODE_MARKER, value.sections[0].title, ...value.meta.prs.map((pr) => pr.url)];
  assert.ok(paths.length > 1);
  for (const text of visible) {
    assert.ok(plain.includes(text.replace(/</g, '\\u003c')), `the plain file has ${text}`);
    assert.ok(!html.includes(text), `the encrypted file does not have ${text}`);
  }
  assert.ok(html.includes(ENCRYPTED_EXPORT_FORMAT));
  // The same page and the same policy around it.
  assert.equal(/<meta http-equiv="Content-Security-Policy" content="[^"]*connect-src 'none'/.test(html), true);
});

void test('generated passphrases: six words from the EFF list, over 64 bits, drawn with the system’s CSPRNG', () => {
  assert.equal(PASSPHRASE_WORDS.length, 7776);
  assert.equal(new Set(PASSPHRASE_WORDS).size, PASSPHRASE_WORDS.length, 'no duplicates');
  assert.ok(PASSPHRASE_WORDS.every((word) => /^[a-z]+(?:-[a-z]+)?$/.test(word)), 'plain lowercase words');
  assert.ok(generatedEntropyBits() >= 64, `${generatedEntropyBits()} bits`);
  const spy = mock.method(globalThis.crypto, 'getRandomValues');
  try {
    const phrase = generatePassphrase();
    assert.ok(spy.mock.callCount() >= 1, 'crypto.getRandomValues is the source');
    const words = phrase.split(' ');
    assert.equal(words.length, GENERATED_WORD_COUNT);
    assert.ok(words.every((word) => PASSPHRASE_WORDS.includes(word)));
  } finally {
    spy.mock.restore();
  }
  // Values past the last whole multiple of 7776 are drawn again, so every word is equally likely.
  const limit = Math.floor(2 ** 32 / 7776) * 7776;
  const draws = [limit, limit + 5, 0, 1, 7776 + 2];
  const scripted = (array: Uint32Array<ArrayBuffer>) => {
    for (let i = 0; i < array.length; i++) array[i] = draws.shift() ?? 3;
    return array;
  };
  assert.deepEqual(generatePassphrase(3, scripted).split(' '), [PASSPHRASE_WORDS[0], PASSPHRASE_WORDS[1], PASSPHRASE_WORDS[2]]);
  assert.equal(passphraseStrength(generatePassphrase()).level, 'strong');
});

void test('the strength hint: a minimum length, and weak for runs, repeats and well-known passwords', () => {
  assert.equal(passphraseStrength('short').level, 'too-short');
  assert.equal(passphraseStrength('a'.repeat(MIN_PASSPHRASE_LENGTH - 1)).level, 'too-short');
  // The trim both sides apply counts: padding does not reach the minimum.
  assert.equal(passphraseStrength('  elevenchars  ').level, 'too-short');
  for (const weak of ['aaaaaaaaaaaa', 'password1234', 'abcdefghijklmnop', 'qwertyqwerty', 'abcabcabcabc', 'password password1', 'Password1PASSWORD'])
    assert.equal(passphraseStrength(weak).level, 'weak', weak);
  assert.equal(passphraseStrength('Tq7#vL9!xR2@mK').level, 'strong');
  // Characters whose lower case is longer ('İ' is two units) neither hang the check nor hide the common word.
  assert.equal(passphraseStrength('İİİİİadmin').level, 'too-short');
  assert.notEqual(passphraseStrength('İİİİİİİadmin').level, 'too-short');
  assert.equal(passphraseStrength('İİİİİİİadmin').bits < passphraseStrength('İİİİİİİqzxvw').bits, true, 'the common word still counts as one guess');
  assert.notEqual(passphraseStrength('lantern quietly orbits').level, 'weak');
});

void test('the main process: Encrypt off writes the plain file as before; a passphrase encrypts it; a short one is refused', async () => {
  const value = await snapshot();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-encrypted-export-'));
  try {
    const template = readerTemplate('/* reader */', '/* styles */');
    fs.writeFileSync(path.join(dir, 'explanation-reader.html'), template);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const asked: { defaultPath?: string }[] = [];
    let n = 0;
    registerExplanationExport({
      ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) } as never,
      dialog: {
        showSaveDialog: (options: { defaultPath?: string }) => {
          asked.push(options);
          return Promise.resolve({ canceled: false, filePath: path.join(dir, `out-${++n}.html`) });
        },
      } as never,
      windowOf: () => null,
      readerDir: dir,
      version: '9.9.9',
      isPrivateRepo: () => Promise.resolve(true),
      kdfIterations: FAST.iterations,
    });
    const exportHtml = handlers.get('export-explanation-html');
    assert.ok(exportHtml);
    const stamped: ExplanationSnapshot = { ...value, meta: { ...value.meta, gnosisVersion: '9.9.9' } };
    const checked = validateExplanationSnapshot(stamped);
    assert.ok(checked.ok);

    // Encrypt off: no options, as the dialog sends it. The same file as before this feature, under the usual name.
    const plainPath = (await exportHtml({ sender: {} }, value)) as string;
    assert.equal(fs.readFileSync(plainPath, 'utf8'), explanationExportHtml(template, checked.snapshot));
    assert.equal(asked[0].defaultPath, exportFileName(value.meta));
    assert.equal(fs.readFileSync(plainPath, 'utf8').includes(ENCRYPTED_EXPORT_FORMAT), false);

    // A passphrase: an encrypted file under a name that does not give the repository away; it opens to the same snapshot.
    const encryptedPath = (await exportHtml({ sender: {} }, value, { passphrase: PASSPHRASE })) as string;
    const html = fs.readFileSync(encryptedPath, 'utf8');
    assert.equal(asked[1].defaultPath, ENCRYPTED_EXPORT_FILE_NAME);
    assert.ok(!html.includes(value.meta.title));
    const slot = /window\.GNOSIS_SNAPSHOT=(.*?);<\/script>/.exec(html)?.[1] ?? '';
    const file = JSON.parse(slot) as EncryptedExport;
    assert.deepEqual(await decryptWithPassphrase(file, PASSPHRASE), checked.snapshot);

    // Fail closed: a passphrase that is there but unusable is an error, never a plain file.
    for (const options of [{ passphrase: 'too short' }, { passphrase: 42 }, { passphrase: '            ' }, PASSPHRASE, {}, { secret: PASSPHRASE }, 1, true])
      await assert.rejects(exportHtml({ sender: {} }, value, options), /passphrase/, JSON.stringify(options));
    assert.equal(asked.length, 2, 'no save dialog for a refused passphrase');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['explanation-reader.html', 'out-1.html', 'out-2.html'], 'no plain file for a refused passphrase');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('a link ending carries any passphrase, and taking it out keeps the other keys as written', () => {
  for (const passphrase of [PASSPHRASE, 'Tom & Jerry #42 = ok', 'a+b%20c?d/e', 'ünïcode 日本語 🔑', '&&##==']) {
    const ending = passFragment(passphrase);
    assert.match(ending, /^#pass=[^&#\s]+$/, ending);
    assert.deepEqual(takePassFragment(ending), { passphrase, hash: '' });
    assert.deepEqual(takePassFragment(`${ending}&s=3`), { passphrase, hash: '#s=3' });
    assert.deepEqual(takePassFragment(`#s=3&${ending.slice(1)}&line=R1&path=src%2Fa.ts`), { passphrase, hash: '#s=3&line=R1&path=src%2Fa.ts' });
  }
  // Trailing punctuation is escaped, so an autolinker can't trim it off.
  for (const passphrase of ['wow such secret!', 'ends with a dot.', "it's (all) *fine* ~ok"]) {
    const ending = passFragment(passphrase);
    assert.match(ending, /^#pass=[A-Za-z0-9%_-]+$/, ending);
    assert.equal(takePassFragment(ending).passphrase, passphrase);
  }
  assert.equal(passFragment('hi!.'), '#pass=hi%21%2E');
  // Added after a URL that already had a fragment: still found, and every other key kept.
  assert.deepEqual(takePassFragment(`#s=3${passFragment('a & b')}`), { passphrase: 'a & b', hash: '#s=3' });
  assert.deepEqual(takePassFragment(`#s=3${passFragment('a & b')}&line=R1`), { passphrase: 'a & b', hash: '#s=3&line=R1' });
  assert.deepEqual(takePassFragment(`#key=abc&s=2#pass=x#line=R4`), { passphrase: 'x', hash: '#key=abc&s=2&line=R4' });
  // More than one: the first non-empty counts, and all are removed.
  assert.deepEqual(takePassFragment('#pass=&s=1&pass=first&pass=second'), { passphrase: 'first', hash: '#s=1' });
  // No pass anywhere: the fragment is not rewritten, a `#` in it included.
  assert.deepEqual(takePassFragment('#s=3#note'), { hash: '#s=3#note' });
  // The ending holds the passphrase as both sides use it: NFC, trimmed.
  assert.equal(passFragment('  cafe\u0301 spaces  '), `#pass=${encodeURIComponent('caf\u00e9 spaces')}`);
  // No passphrase: the fragment is unchanged. An empty one carries none but is still removed.
  assert.deepEqual(takePassFragment('#s=3&key=abc'), { hash: '#s=3&key=abc' });
  assert.deepEqual(takePassFragment(''), { hash: '' });
  assert.deepEqual(takePassFragment('#pass=&s=2'), { hash: '#s=2' });
  assert.deepEqual(takePassFragment('#pass&s=2'), { hash: '#s=2' });
  // A browser may leave spaces encoded or not; a malformed escape is read as written.
  assert.equal(takePassFragment('#pass=two%20words').passphrase, 'two words');
  assert.equal(takePassFragment('#pass=100%').passphrase, '100%');
});

void test('a passphrase back from its link ending opens the file', async () => {
  const passphrase = 'Tom & Jerry #42 = ünïcode';
  const file = await encryptWithPassphrase({ hello: 'world' }, passphrase, FAST);
  const taken = takePassFragment(`${passFragment(passphrase.normalize('NFD'))}&s=3`);
  assert.equal(taken.hash, '#s=3');
  assert.deepEqual(await decryptWithPassphrase(file, taken.passphrase ?? ''), { hello: 'world' });
  await assert.rejects(decryptWithPassphrase(file, takePassFragment('#pass=Tom%20%26%20Jerry').passphrase ?? ''), reason('passphrase'));
});
