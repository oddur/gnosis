import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  terminalAppCandidates,
  terminalAppLaunch,
  terminalAppPreference,
  terminalRefreshesChanges,
} from '../lib/terminal-apps';
import { TERMINAL_WRITE_LIMIT } from '../lib/terminal-sessions';
import { createSizeSender, isTerminalToggle, withoutTerminal, writeTerminal } from '../lib/terminal-client';
import { copyNodePty, finishNodePty } from '../lib/node-pty-packaging';

void test('Open terminal starts the app with an argument list: the folder is one argument, whatever it holds', () => {
  const folder = '/Users/me/src/wt; rm -rf ~ $(whoami) "quoted"';
  assert.deepEqual(terminalAppLaunch('ghostty', '/Applications/Ghostty.app', folder, 'darwin'), {
    file: '/usr/bin/open',
    args: ['-a', '/Applications/Ghostty.app', folder],
  });
  assert.deepEqual(
    terminalAppLaunch(
      'windows-terminal',
      'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
      'C:\\src\\a;b',
      'win32'
    ),
    {
      file: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
      args: ['-d', 'C:\\src\\a\\;b'],
    }
  );
  assert.deepEqual(terminalAppLaunch('x-terminal-emulator', '/usr/bin/x-terminal-emulator', folder, 'linux'), {
    file: '/usr/bin/x-terminal-emulator',
    args: [],
    cwd: folder,
  });
  assert.deepEqual(terminalAppLaunch('ghostty', '/usr/bin/ghostty', folder, 'linux').args, [
    `--working-directory=${folder}`,
  ]);
});

void test('each platform lists only its own apps', () => {
  const kinds = (platform: NodeJS.Platform) =>
    terminalAppCandidates(platform, { home: '/Users/me', localAppData: 'C:\\Users\\me\\AppData\\Local' }).map(
      (entry) => entry.kind
    );
  assert.deepEqual(kinds('darwin'), ['ghostty', 'iterm', 'terminal', 'warp']);
  assert.deepEqual(kinds('win32'), ['windows-terminal']);
  assert.deepEqual(kinds('linux'), ['ghostty', 'x-terminal-emulator']);
  assert.ok(
    terminalAppCandidates('darwin', { home: '/Users/me' })[0].paths.includes('/Users/me/Applications/Ghostty.app')
  );
});

void test('the saved app and the refresh setting read safely from preferences', () => {
  assert.equal(terminalAppPreference({ terminalApp: 'warp' }), 'warp');
  assert.equal(terminalAppPreference({ terminalApp: 'bash -c evil' }), undefined);
  assert.equal(terminalAppPreference(null), undefined);
  assert.equal(terminalRefreshesChanges({}), true, 'on by default');
  assert.equal(terminalRefreshesChanges({ terminalRefresh: false }), false);
  assert.equal(terminalRefreshesChanges(undefined), true);
});

void test('a paste over 64 KiB goes in pieces main accepts, never splitting a character', () => {
  const sent: string[] = [];
  const paste = 'a'.repeat(TERMINAL_WRITE_LIMIT - 1) + '😀' + 'b'.repeat(10);
  writeTerminal('t1', paste, (_id, data) => sent.push(data));
  assert.equal(sent.join(''), paste);
  assert.ok(sent.every((piece) => piece.length <= TERMINAL_WRITE_LIMIT));
  assert.ok(!/[\ud800-\udbff]$/.test(sent[0]), 'no piece ends on half an emoji');
  writeTerminal('t1', '', (_id, data) => sent.push(data));
  assert.equal(sent.length, 2, 'nothing to write, nothing sent');
});

void test('closing a tab works from the current list: a tab opened meanwhile stays, and the shown tab moves next door', () => {
  const tab = (id: string) => ({ id, title: id });
  const current = [tab('a'), tab('b'), tab('c'), tab('d')];
  assert.deepEqual(withoutTerminal(current, 'b', 'b'), { rest: [tab('a'), tab('c'), tab('d')], next: 'c' });
  assert.equal(withoutTerminal(current, 'd', 'd').next, 'c', 'the last tab: the one before it');
  assert.equal(withoutTerminal(current, 'a', 'c').next, 'c', 'another tab shown: it stays');
  assert.deepEqual(withoutTerminal([tab('a')], 'a', 'a'), { rest: [], next: undefined });
  assert.deepEqual(withoutTerminal(undefined, 'a', undefined), { rest: [], next: undefined });
});

void test('a terminal sends its size only once attached, then at once, and only when it changes', () => {
  const sent: string[] = [];
  const sizes = createSizeSender((cols, rows) => sent.push(`${cols}x${rows}`));
  sizes.update({ cols: 100, rows: 30 });
  assert.deepEqual(sent, [], 'main would refuse it before the attach');
  sizes.attached({ cols: 100, rows: 30 });
  assert.deepEqual(sent, ['100x30'], 'the same size goes once attached: it was never recorded as sent');
  sizes.update({ cols: 100, rows: 30 });
  sizes.update(undefined);
  sizes.update({ cols: 120, rows: 30 });
  assert.deepEqual(sent, ['100x30', '120x30']);
});

void test('⌃` is the drawer toggle; ⌘` and plain ` are not', () => {
  const key = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, code: 'Backquote', key: '`' };
  assert.equal(isTerminalToggle(key), true);
  assert.equal(isTerminalToggle({ ...key, metaKey: true }), false);
  assert.equal(isTerminalToggle({ ...key, ctrlKey: false }), false);
  assert.equal(isTerminalToggle({ ...key, code: 'IntlBackslash', key: '`' }), true, 'a layout that types ` elsewhere');
});

void test('packaging copies node-pty for one platform: prebuilds on macOS and Windows, sources to build on Linux', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-pty-packaging-'));
  try {
    const pty = path.join(root, 'project', 'node_modules', 'node-pty');
    const write = (file: string, mode = 0o644) => {
      fs.mkdirSync(path.dirname(path.join(pty, file)), { recursive: true });
      fs.writeFileSync(path.join(pty, file), file, { mode });
    };
    for (const file of [
      'package.json',
      'LICENSE',
      'lib/index.js',
      'lib/index.js.map',
      'lib/terminal.test.js',
      'binding.gyp',
      'src/unix/pty.cc',
    ])
      write(file);
    for (const file of ['pty.node', 'spawn-helper']) write(`prebuilds/darwin-arm64/${file}`);
    write('prebuilds/darwin-x64/pty.node');
    for (const file of ['conpty.node', 'conpty.pdb', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'])
      write(`prebuilds/win32-x64/${file}`);
    fs.mkdirSync(path.join(root, 'project', 'node_modules', 'node-addon-api'), { recursive: true });
    fs.writeFileSync(path.join(root, 'project', 'node_modules', 'node-addon-api', 'napi.h'), '');

    const mac = path.join(root, 'mac');
    copyNodePty(path.join(root, 'project'), mac, 'darwin', 'arm64');
    finishNodePty(mac, 'darwin', 'arm64');
    const shipped = (build: string) =>
      fs
        .readdirSync(path.join(build, 'node_modules', 'node-pty'), { recursive: true, encoding: 'utf8' })
        .map((file) => file.replaceAll('\\', '/'))
        .filter((file) => fs.statSync(path.join(build, 'node_modules', 'node-pty', file)).isFile())
        .sort();
    assert.deepEqual(shipped(mac), [
      'LICENSE',
      'lib/index.js',
      'package.json',
      'prebuilds/darwin-arm64/pty.node',
      'prebuilds/darwin-arm64/spawn-helper',
    ]);
    if (process.platform !== 'win32')
      assert.ok(
        fs.statSync(path.join(mac, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper')).mode & 0o111,
        'spawn-helper can run'
      );

    const windows = path.join(root, 'windows');
    copyNodePty(path.join(root, 'project'), windows, 'win32', 'x64');
    finishNodePty(windows, 'win32', 'x64');
    assert.ok(shipped(windows).includes('prebuilds/win32-x64/conpty/OpenConsole.exe'));
    assert.ok(!shipped(windows).some((file) => file.endsWith('.pdb')));

    const linux = path.join(root, 'linux');
    copyNodePty(path.join(root, 'project'), linux, 'linux', 'x64');
    assert.ok(
      shipped(linux).includes('binding.gyp') && fs.existsSync(path.join(linux, 'node_modules', 'node-addon-api'))
    );
    assert.throws(
      () => finishNodePty(linux, 'linux', 'x64'),
      /build\/Release\/pty\.node missing/,
      'not built: the package fails'
    );
    fs.mkdirSync(path.join(linux, 'node_modules/node-pty/build/Release/obj.target'), { recursive: true });
    fs.writeFileSync(path.join(linux, 'node_modules/node-pty/build/Release/pty.node'), 'built');
    finishNodePty(linux, 'linux', 'x64');
    assert.deepEqual(shipped(linux), ['LICENSE', 'build/Release/pty.node', 'lib/index.js', 'package.json']);
    assert.equal(fs.existsSync(path.join(linux, 'node_modules', 'node-addon-api')), false);
    assert.throws(
      () => copyNodePty(path.join(root, 'project'), path.join(root, 'other'), 'darwin', 'riscv64'),
      /no prebuilt binary/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
