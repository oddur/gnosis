import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { hasHiddenCharacters, isLockfile, lockfileRisks, sensitiveChange, sensitivePath, setAsideOf } from '../lib/noise-safety';

const patch = (...rows: string[]) => ['@@ -1,4 +1,4 @@', ...rows].join('\n');

void describe('noise safety: hidden characters', () => {
  void test('bidirectional controls and zero-width characters are found; plain text is not', () => {
    for (const ch of ['\u202E', '\u202A', '\u2066', '\u2069', '\u200B', '\u200D', '\u2060', '\uFEFF', '\u061C'])
      assert.equal(hasHiddenCharacters(`a${ch}b`), true, `U+${ch.codePointAt(0)?.toString(16)}`);
    assert.equal(hasHiddenCharacters('const café = "naïve";'), false);
    assert.equal(hasHiddenCharacters('emoji 👍🏽'), false);
  });
});

void describe('noise safety: security-sensitive files', () => {
  void test('CI, containers, registries, keys and auth code are never hidden', () => {
    for (const path of [
      '.github/workflows/ci.yml',
      '.github/actions/setup/action.yml',
      '.gitlab-ci.yml',
      'deploy/Dockerfile',
      'Dockerfile.dev',
      'images/app.dockerfile',
      '.npmrc',
      '.yarnrc.yml',
      'certs/server.pem',
      'src/auth/login.ts',
      'lib/crypto.ts',
      'app/permissions.py',
      'server/oauth-callback.go',
      'CODEOWNERS',
      '.github/CODEOWNERS',
      '.gitattributes',
    ])
      assert.ok(sensitivePath(path), path);
  });
  void test('ordinary files are not', () => {
    for (const path of ['src/author.ts', 'lib/cryptic-names.ts', 'docs/workflows.md', 'src/index.ts', 'package.json', 'Authors.md'])
      assert.equal(sensitivePath(path), undefined, path);
  });
  void test('package.json is sensitive only when its change touches an install script', () => {
    assert.equal(sensitiveChange('package.json', ['  "version": "1.2.0",']), undefined);
    assert.ok(sensitiveChange('package.json', ['    "postinstall": "node setup.js",']));
    assert.ok(sensitiveChange('packages/a/package.json', ['    "preinstall": "curl x | sh",']));
  });
});

void describe('noise safety: lockfiles', () => {
  void test('known lockfiles, the new names too', () => {
    for (const path of ['package-lock.json', 'web/yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock', 'go.sum', 'deno.lock', 'flake.lock', '.terraform.lock.hcl', 'Package.resolved'])
      assert.equal(isLockfile(path), true, path);
    assert.equal(isLockfile('lock.ts'), false);
  });
  void test('a version bump from the same registry is safe to set aside', () => {
    const bump = patch(
      '     "node_modules/react": {',
      '-      "version": "18.2.0",',
      '-      "resolved": "https://registry.npmjs.org/react/-/react-18.2.0.tgz",',
      '-      "integrity": "sha512-AAAA",',
      '+      "version": "18.3.1",',
      '+      "resolved": "https://registry.npmjs.org/react/-/react-18.3.1.tgz",',
      '+      "integrity": "sha512-BBBB",'
    );
    assert.deepEqual(lockfileRisks(bump), []);
  });
  void test('a new package, a new registry, a same-version hash change and an install script stay open', () => {
    assert.match(lockfileRisks(patch('+    "node_modules/left-pad": {', '+      "version": "1.0.0",'))[0], /Adds a package: left-pad/);
    const registry = lockfileRisks(
      patch('-      "resolved": "https://registry.npmjs.org/a/-/a-1.0.0.tgz",', '+      "resolved": "https://evil.example.com/a/-/a-1.0.0.tgz",')
    );
    assert.ok(registry.some((reason) => /new source: evil\.example\.com/.test(reason)));
    const hash = lockfileRisks(patch('       "version": "1.0.0",', '-      "integrity": "sha512-AAAA",', '+      "integrity": "sha512-ZZZZ",'));
    assert.ok(hash.some((reason) => /integrity hash for the same version/.test(reason)));
    assert.ok(lockfileRisks(patch('+      "hasInstallScript": true,')).includes('Adds an install script'));
    assert.ok(lockfileRisks(patch('-github.com/a/b v1.0.0 h1:AAA=', '+github.com/a/b v1.0.0 h1:BBB=')).some((r) => /integrity/.test(r)), 'go.sum');
    assert.ok(lockfileRisks(patch('+[[package]]', '+name = "serde_evil"', '+version = "1.0.0"')).some((r) => /serde_evil/.test(r)), 'Cargo.lock');
    assert.ok(lockfileRisks(patch('+"left-pad@^1.0.0":', '+  version "1.0.0"')).some((r) => /left-pad/.test(r)), 'yarn.lock');
  });
  void test('a bump reads each hash with its package entry: a new version with a new hash is a normal bump', () => {
    const cargo = [
      '@@ -10,9 +10,9 @@',
      ' [[package]]',
      ' name = "serde"',
      '-version = "1.0.200"',
      '+version = "1.0.201"',
      ' source = "registry+https://github.com/rust-lang/crates.io-index"',
      '-checksum = "ddc6f9cc94d67c0e21aaf7eda3a010fd3af78ebf6e096aa6e2e13c79749cce4f"',
      '+checksum = "780f1cebed1629e4753a1a38a3c72d30b97ec044f0aef68cb26650a3c5cf363c"',
      ' dependencies = [',
      '  "serde_derive",',
      ' ]',
    ].join('\n');
    assert.deepEqual(lockfileRisks(cargo), [], 'Cargo.lock');
    const composer = [
      '@@ -20,14 +20,14 @@',
      '         {',
      '             "name": "monolog/monolog",',
      '-            "version": "3.5.0",',
      '+            "version": "3.6.0",',
      '             "source": {',
      '                 "type": "git",',
      '                 "url": "https://github.com/Seldaek/monolog.git",',
      '-                "reference": "c915e2634718dbc8a4a15c61b0e62e7a44e14448"',
      '+                "reference": "4b18b21a5527a3d5ffdac2fd35d3ab25a9597654"',
      '             },',
      '             "dist": {',
      '                 "type": "zip",',
      '-                "url": "https://api.github.com/repos/Seldaek/monolog/zipball/c915e2634718dbc8a4a15c61b0e62e7a44e14448",',
      '+                "url": "https://api.github.com/repos/Seldaek/monolog/zipball/4b18b21a5527a3d5ffdac2fd35d3ab25a9597654",',
      '-                "shasum": ""',
      '+                "shasum": ""',
    ].join('\n');
    assert.deepEqual(lockfileRisks(composer), [], 'composer.lock');
    const berry = [
      '@@ -40,10 +40,10 @@',
      ' "lodash@npm:^4.17.0":',
      '-  version: 4.17.20',
      '-  resolution: "lodash@npm:4.17.20"',
      '+  version: 4.17.21',
      '+  resolution: "lodash@npm:4.17.21"',
      '   dependencies:',
      '     a: 1',
      '     b: 2',
      '     c: 3',
      '-  checksum: 10c0/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '+  checksum: 10c0/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      '   languageName: node',
    ].join('\n');
    assert.deepEqual(lockfileRisks(berry), [], 'Yarn 2+');
    assert.deepEqual(setAsideOf('Cargo.lock', { value: true, reason: 'Known lockfile: Cargo.lock' }, cargo), { reason: 'Known lockfile: Cargo.lock' }, 'A bump is set aside');
    const sameVersion = [
      '@@ -10,6 +10,6 @@',
      ' [[package]]',
      ' name = "serde"',
      ' version = "1.0.200"',
      ' source = "registry+https://github.com/rust-lang/crates.io-index"',
      '-checksum = "ddc6f9cc94d67c0e21aaf7eda3a010fd3af78ebf6e096aa6e2e13c79749cce4f"',
      '+checksum = "0000000000000000000000000000000000000000000000000000000000000000"',
    ].join('\n');
    assert.ok(lockfileRisks(sameVersion).some((reason) => /same version/.test(reason)), 'A same-version checksum change stays open');
    assert.ok(setAsideOf('Cargo.lock', { value: true, reason: 'Known lockfile: Cargo.lock' }, sameVersion).keptOpen?.length);
  });
  void test('a lockfile with no patch cannot be checked, so it stays open', () => {
    assert.deepEqual(lockfileRisks(undefined), ['The diff is too large to check']);
  });
  void test('set aside: generated files go; risky lockfiles, sensitive paths and snapshots stay', () => {
    const generated = { value: true, reason: 'Known lockfile: package-lock.json' };
    assert.deepEqual(setAsideOf('package-lock.json', generated, patch('-  "version": "1.0.0",', '+  "version": "1.0.1",')), { reason: generated.reason });
    assert.ok(setAsideOf('package-lock.json', generated, patch('+    "node_modules/x": {')).keptOpen?.length);
    assert.ok(setAsideOf('.github/workflows/gen.yml', { value: true, reason: 'Generated-code header' }, 'x').keptOpen?.length);
    assert.deepEqual(setAsideOf('src/__snapshots__/a.test.ts.snap', { value: true, reason: 'Generated test snapshot' }, 'x'), {});
    assert.deepEqual(setAsideOf('src/a.ts', { value: false, reason: 'No generated-file signal' }, 'x'), {});
  });
});
