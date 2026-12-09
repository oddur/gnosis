import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalEnvironment, terminalShell } from '../lib/terminal-env';

void test("the terminal gets the user's environment without Electron's, Gnosis's and Vite's variables", () => {
  const env = terminalEnvironment(
    {
      PATH: '/opt/homebrew/bin:/usr/bin',
      HOME: '/Users/me',
      SHELL: '/bin/zsh',
      LANG: 'en_GB.UTF-8',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
      GNOSIS_TERMINAL_SMOKE: '/tmp/x',
      GNOSIS_FIXTURE_CLOCK_OFFSET: '5',
      VITE_DEV_SERVER_URL: 'http://localhost:5173',
      vite_lowercase: 'x',
      MY_GNOSIS_NOTE: 'kept: it only contains the word',
      TERM_PROGRAM: 'iTerm.app',
      TERM_PROGRAM_VERSION: '3.5',
      UNSET: undefined,
    },
    { platform: 'darwin', version: '0.43.0' }
  );
  assert.deepEqual(env, {
    PATH: '/opt/homebrew/bin:/usr/bin',
    HOME: '/Users/me',
    SHELL: '/bin/zsh',
    LANG: 'en_GB.UTF-8',
    MY_GNOSIS_NOTE: 'kept: it only contains the word',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'gnosis',
    TERM_PROGRAM_VERSION: '0.43.0',
  });
});

void test('an app opened from the Finder gets a UTF-8 locale; Windows keeps its own TERM', () => {
  assert.equal(terminalEnvironment({ PATH: '/usr/bin' }, { platform: 'darwin' }).LANG, 'en_US.UTF-8');
  assert.equal(terminalEnvironment({ LC_ALL: 'C' }, { platform: 'darwin' }).LANG, undefined);
  assert.equal(terminalEnvironment({ PATH: '/usr/bin' }, { platform: 'linux' }).LANG, undefined);
  const windows = terminalEnvironment(
    { Path: 'C:\\Windows', Electron_Run_As_Node: '1', TERM_PROGRAM_VERSION: '1' },
    { platform: 'win32' }
  );
  assert.deepEqual(windows, { Path: 'C:\\Windows', COLORTERM: 'truecolor', TERM_PROGRAM: 'gnosis' });
});

void test('the shell is the login shell: $SHELL -l, the account shell, or PowerShell on Windows', () => {
  assert.deepEqual(terminalShell({ SHELL: '/opt/homebrew/bin/fish' }, { platform: 'darwin' }), {
    file: '/opt/homebrew/bin/fish',
    args: ['-l'],
  });
  assert.deepEqual(terminalShell({ SHELL: 'zsh' }, { platform: 'linux', accountShell: '/usr/bin/bash' }), {
    file: '/usr/bin/bash',
    args: ['-l'],
  });
  assert.deepEqual(terminalShell({}, { platform: 'darwin', accountShell: null }), { file: '/bin/zsh', args: ['-l'] });
  assert.deepEqual(terminalShell({}, { platform: 'linux' }), { file: '/bin/sh', args: ['-l'] });
  assert.deepEqual(terminalShell({ SHELL: '/bin/bash' }, { platform: 'win32' }), {
    file: 'powershell.exe',
    args: ['-NoLogo'],
  });
});
