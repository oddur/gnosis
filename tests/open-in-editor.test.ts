import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import nodePath from 'node:path';
import {
  contains,
  createOpenInEditor,
  customCommandArgs,
  customCommandProblem,
  editorUrl,
  createCommandApprovals,
  launchCommand,
  resolveInClone,
  createProgramResolver,
  lookupProgram,
  splitCommand,
  validateRequest,
  type OpenInEditorDeps,
} from '../src/open-in-editor';
import { editorName, editorPreference, type EditorPreference } from '../lib/editor-preference';

// The fake file system is POSIX on every platform, so the code under test gets POSIX path functions too.
const path = nodePath.posix;
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/**
 * A fake file system: `files` are real paths, `links` map a path (or a folder prefix) to where it points. `realpath`
 * follows links segment by segment, as the real one does, and fails for anything missing.
 */
function fakeFs(files: string[], links: Record<string, string> = {}) {
  const exists = new Set<string>();
  for (const file of files) {
    let current = file;
    while (current !== '/') {
      exists.add(current);
      current = path.dirname(current);
    }
  }
  exists.add('/');
  return (target: string) => {
    let resolved = '/';
    for (const segment of path.resolve(target).split('/').filter(Boolean)) {
      let next = path.join(resolved, segment);
      for (let hops = 0; next in links; hops++) {
        if (hops > 20) return Promise.reject(Object.assign(new Error('ELOOP'), { code: 'ELOOP' }));
        next = path.resolve(path.dirname(next), links[next]);
      }
      if (!exists.has(next)) return Promise.reject(Object.assign(new Error(`ENOENT ${target}`), { code: 'ENOENT' }));
      resolved = next;
    }
    return Promise.resolve(resolved);
  };
}

function setup(options: { approve?: boolean; preference?: EditorPreference; head?: { sha: string; branch?: string } | Error; files?: string[]; links?: Record<string, string>; clones?: Record<string, string> } = {}) {
  const opened: string[] = [];
  const runs: { file: string; args: string[] }[] = [];
  const heads: string[] = [];
  const approvals: string[] = [];
  const deps: OpenInEditorDeps = {
    clonePath: (repo) => (options.clones ?? { 'o/r': '/work/r' })[repo],
    preference: () => options.preference ?? { kind: 'vscode' },
    realpath: fakeFs(options.files ?? ['/work/r/src/a b.ts', '/work/r/README.md'], options.links),
    path,
    cloneHead: (clone) => {
      heads.push(clone);
      if (options.head instanceof Error) return Promise.reject(options.head);
      return Promise.resolve(options.head ?? { sha: HEAD, branch: 'feature' });
    },
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    run: (file, args) => {
      runs.push({ file, args });
      return Promise.resolve();
    },
    resolveProgram: (file) => Promise.resolve(file),
    approveCommand: (command) => {
      approvals.push(command);
      return Promise.resolve(options.approve ?? true);
    },
  };
  return { open: createOpenInEditor(deps), opened, runs, heads, approvals };
}

void test('opens the file at its line in VS Code through its documented URL', async () => {
  const { open, opened } = setup();
  assert.deepEqual(await open({ repo: 'o/r', path: 'src/a b.ts', line: 12, column: 3, headSha: HEAD }), { status: 'opened', editor: 'VS Code' });
  assert.deepEqual(opened, ['vscode://file/work/r/src/a%20b.ts:12:3']);
});

void test('Cursor and Zed use the same file URL under their own schemes', () => {
  const target = { absolute: '/work/r/src/x#y?.ts', relative: 'src/x#y?.ts', root: '/work/r', line: 4, column: 1 };
  assert.equal(editorUrl({ kind: 'cursor' }, target), 'cursor://file/work/r/src/x%23y%3F.ts:4:1');
  assert.equal(editorUrl({ kind: 'zed' }, target), 'zed://file/work/r/src/x%23y%3F.ts:4:1');
});

void test('JetBrains opens through Toolbox with the project name, the relative path and a zero-based line', () => {
  const target = { absolute: '/work/my repo/src/a.kt', relative: 'src/a.kt', root: '/work/my repo', line: 10, column: 2 };
  assert.equal(
    editorUrl({ kind: 'jetbrains', jetbrainsIde: 'web-storm' }, target, path),
    'jetbrains://web-storm/navigate/reference?project=my%20repo&path=src/a.kt:9:1'
  );
});

void test('a Windows path keeps its drive letter in the URL', () => {
  const target = { absolute: 'C:\\work\\r\\a.ts', relative: 'a.ts', root: 'C:\\work\\r', line: 1, column: 1 };
  assert.equal(editorUrl({ kind: 'vscode' }, target, path.win32), 'vscode://file/C:/work/r/a.ts:1:1');
});

void test('a clone on another commit is reported before anything opens, and Open anyway opens it', async () => {
  const { open, opened } = setup({ head: { sha: OTHER, branch: 'main' } });
  assert.deepEqual(await open({ repo: 'o/r', path: 'README.md', line: 1, headSha: HEAD }), {
    status: 'not-at-head',
    repo: 'o/r',
    branch: 'main',
    cloneHead: OTHER,
    headSha: HEAD,
  });
  assert.deepEqual(opened, []);
  assert.equal((await open({ repo: 'o/r', path: 'README.md', line: 1, headSha: HEAD, force: true })).status, 'opened');
  assert.equal(opened.length, 1);
});

void test('a clone whose HEAD cannot be read is not opened', async () => {
  const { open, opened } = setup({ head: new Error('not a git repository') });
  const result = await open({ repo: 'o/r', path: 'README.md', line: 1, headSha: HEAD });
  assert.equal(result.status, 'failed');
  assert.deepEqual(opened, []);
});

void test('without a linked clone it says so; a fork PR falls back to the head repository’s clone', async () => {
  const none = setup({ clones: {} });
  assert.deepEqual(await none.open({ repo: 'o/r', path: 'README.md', line: 1 }), { status: 'no-clone', repo: 'o/r' });
  const fork = setup({ clones: { 'fork/r': '/work/r' } });
  assert.equal((await fork.open({ repo: 'o/r', headRepo: 'fork/r', path: 'README.md', line: 1, headSha: HEAD })).status, 'opened');
  assert.deepEqual(fork.heads, ['/work/r']);
});

void test('containment: ../, absolute paths, NUL and missing files are refused', async () => {
  const { open, opened } = setup({ files: ['/work/r/README.md', '/etc/passwd'] });
  for (const bad of ['../../etc/passwd', 'src/../../../etc/passwd', '..', '/etc/passwd', 'C:\\Windows\\win.ini', 'c:/x', '..\\..\\etc\\passwd', 'README.md\0.png']) {
    const result = await open({ repo: 'o/r', path: bad, line: 1 });
    assert.equal(result.status, 'refused', `${JSON.stringify(bad)} is refused`);
  }
  const missing = await open({ repo: 'o/r', path: 'src/new.ts', line: 1 });
  assert.equal(missing.status, 'refused');
  assert.match((missing as { message: string }).message, /not in your clone/);
  assert.deepEqual(opened, []);
});

void test('containment: a symlink out of the clone is refused, one inside it is followed', async () => {
  const links = { '/work/r/escape.ts': '/etc/passwd', '/work/r/dir': '/tmp/outside', '/work/r/inside.ts': 'README.md' };
  const { open, opened } = setup({ files: ['/work/r/README.md', '/etc/passwd', '/tmp/outside/x.ts'], links });
  assert.equal((await open({ repo: 'o/r', path: 'escape.ts', line: 1 })).status, 'refused');
  assert.equal((await open({ repo: 'o/r', path: 'dir/x.ts', line: 1 })).status, 'refused');
  assert.equal((await open({ repo: 'o/r', path: 'inside.ts', line: 1 })).status, 'opened');
  assert.deepEqual(opened, ['vscode://file/work/r/README.md:1:1']);
});

void test('containment: a clone that is itself a symlink resolves on both sides', async () => {
  const realpath = fakeFs(['/Volumes/data/r/a.ts'], { '/work': '/Volumes/data' });
  assert.deepEqual(await resolveInClone('/work/r', 'a.ts', realpath, path), { absolute: '/Volumes/data/r/a.ts', relative: 'a.ts', root: '/Volumes/data/r' });
  // A sibling whose name starts with the clone's is outside it.
  const sibling = fakeFs(['/work/r/a', '/work/r-evil/a.ts'], { '/work/r/a': '/work/r-evil/a.ts' });
  await assert.rejects(resolveInClone('/work/r', 'a', sibling, path), /outside your clone/);
  assert.equal(contains('/work/r', '/work/r-evil/a.ts', path), false);
  assert.equal(contains('/work/r', '/work/r/..a/b', path), true, 'a name starting with dots is still inside');
});

void test('the line and column must be positive integers, and the head a full SHA', () => {
  for (const line of [0, -1, 1.5, Number.NaN, Infinity, '3', null, 2 ** 53])
    assert.throws(() => validateRequest({ repo: 'o/r', path: 'a', line }), /line/);
  assert.throws(() => validateRequest({ repo: 'o/r', path: 'a', line: 1, column: 0 }), /column/);
  assert.throws(() => validateRequest({ repo: 'o/r', path: 'a', line: 1, headSha: 'main' }), /head commit/);
  assert.throws(() => validateRequest({ repo: '../x', path: 'a', line: 1 }), /repository/);
  assert.equal(validateRequest({ repo: 'o/r', path: 'a', line: 2 }).column, 1);
  assert.equal(validateRequest({ repo: 'o/r', path: 'a', line: 2, force: 'yes' }).force, false);
});

void test('custom command: placeholders fill whole arguments, with no shell interpretation', async () => {
  const { open, runs } = setup({
    preference: { kind: 'custom', command: 'code --goto "{path}:{line}:{column}"' },
    files: ['/work/r/$(touch pwned); `id` && x|y > z {line}.ts'],
  });
  const result = await open({ repo: 'o/r', path: '$(touch pwned); `id` && x|y > z {line}.ts', line: 7, column: 2 });
  assert.deepEqual(result, { status: 'opened', editor: 'editor' });
  assert.deepEqual(runs, [{ file: 'code', args: ['--goto', '/work/r/$(touch pwned); `id` && x|y > z {line}.ts:7:2'] }]);
});

void test('custom command: words split as a shell would, without what a shell would do', () => {
  assert.deepEqual(splitCommand(`/Applications/My\\ Editor.app/bin/ed -l {line} '{path}' "a \\"b\\" $HOME" *`), [
    '/Applications/My Editor.app/bin/ed',
    '-l',
    '{line}',
    '{path}',
    'a "b" $HOME',
    '*',
  ]);
  assert.deepEqual(splitCommand(`subl ''  {path}:{line}`), ['subl', '', '{path}:{line}']);
  assert.throws(() => splitCommand('code "{path}'), /unclosed quote/);
  assert.deepEqual(
    customCommandArgs('nvim +{line} {path}', { path: '/r/a b.ts', line: 3, column: 1 }),
    { file: 'nvim', args: ['+3', '/r/a b.ts'] }
  );
  assert.equal(customCommandProblem(''), 'Enter a command for your editor.');
  assert.equal(customCommandProblem('code -g'), 'Add {path} where the file’s path goes.');
  assert.equal(customCommandProblem('code -g {path}:{line}'), undefined);
});

void test('custom command without {path} is refused, not run', async () => {
  const { open, runs } = setup({ preference: { kind: 'custom', command: 'rm -rf /' } });
  const result = await open({ repo: 'o/r', path: 'README.md', line: 1 });
  assert.equal(result.status, 'refused');
  assert.deepEqual(runs, []);
});

void test('launchCommand spawns detached with an argument array, shell off and no pipes', async () => {
  const calls: { file: string; args: string[]; options: Record<string, unknown> }[] = [];
  let unrefs = 0;
  const fakeSpawn = ((file: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ file, args, options });
    const child = new EventEmitter() as EventEmitter & { unref(): void };
    child.unref = () => {
      unrefs++;
    };
    queueMicrotask(() => child.emit('spawn'));
    return child;
  }) as unknown as Parameters<typeof launchCommand>[2];
  await launchCommand('code', ['-g', '/r/a;b.ts:1'], fakeSpawn);
  assert.deepEqual(calls, [
    { file: 'code', args: ['-g', '/r/a;b.ts:1'], options: { shell: false, detached: true, stdio: 'ignore', windowsHide: true } },
  ]);
  assert.equal(unrefs, 1, 'Gnosis does not wait for the editor');

  const missing = (() => {
    const child = new EventEmitter() as EventEmitter & { unref(): void };
    child.unref = () => {};
    queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' })));
    return child;
  }) as unknown as Parameters<typeof launchCommand>[2];
  await assert.rejects(launchCommand('x', [], missing), /Cannot find x/);
});

void test('a bare program name is looked up once per session; absolute paths are kept; others are refused', async () => {
  const looked: string[] = [];
  const resolve = createProgramResolver((name) => {
    looked.push(name);
    return Promise.resolve(name === 'missing' ? undefined : `/opt/homebrew/bin/${name}`);
  }, 'darwin');
  assert.equal(await resolve('code'), '/opt/homebrew/bin/code');
  assert.equal(await resolve('code'), '/opt/homebrew/bin/code');
  assert.equal(await resolve('/usr/local/bin/subl'), '/usr/local/bin/subl');
  await assert.rejects(resolve('bin/ed'), /full path/, 'a relative path is refused');
  await assert.rejects(resolve('./ed'), /full path/);
  await assert.rejects(resolve('code;id'), /full path/);
  await assert.rejects(resolve('$(id)'), /full path/);
  await assert.rejects(resolve('missing'), /Cannot find missing/);
  assert.deepEqual(looked, ['code', 'missing'], 'cached per name; only plain words reach the lookup');

  const windows = createProgramResolver((name) => Promise.resolve(`C:\\Tools\\${name}`), 'win32');
  await assert.rejects(windows('code'), /Name the \.exe, such as code\.exe/);
  assert.equal(await windows('Code.exe'), 'C:\\Tools\\Code.exe');
  assert.equal(await windows('C:\\Program Files\\Zed\\zed.exe'), 'C:\\Program Files\\Zed\\zed.exe');
});

void test('the lookup passes the name to the login shell as an argument, never in the script', async () => {
  const runs: string[][] = [];
  const found = await lookupProgram(
    'code',
    'darwin',
    (file, args) => {
      runs.push([file, ...args]);
      return Promise.resolve('/usr/local/bin/code\n');
    },
    (file) => Promise.resolve(file === '/bin/zsh')
  );
  assert.equal(found, '/usr/local/bin/code');
  assert.deepEqual(runs, [['/bin/zsh', '-lc', 'command -v -- "$1"', 'gnosis', 'code']]);
  const alias = await lookupProgram('code', 'darwin', () => Promise.resolve("alias code='x'"), (file) => Promise.resolve(file === '/bin/zsh'));
  assert.equal(alias, undefined, 'an alias is not a program');
  const windows = await lookupProgram('code.exe', 'win32', () => Promise.resolve('C:\\a\\code.cmd\r\nC:\\b\\code.exe\r\n'));
  assert.equal(windows, 'C:\\b\\code.exe', 'only .exe matches on Windows');
});

void test('with both fork and base clones linked, the one at the PR head opens', async () => {
  const heads: Record<string, string> = { '/work/base': OTHER, '/work/fork': HEAD };
  const opened: string[] = [];
  const open = createOpenInEditor({
    clonePath: (repo) => ({ 'o/r': '/work/base', 'fork/r': '/work/fork' })[repo],
    preference: () => ({ kind: 'vscode' }),
    realpath: fakeFs(['/work/base/a.ts', '/work/fork/a.ts']),
    path,
    cloneHead: (clone) => Promise.resolve({ sha: heads[clone] }),
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    run: () => Promise.resolve(),
    resolveProgram: (file) => Promise.resolve(file),
    approveCommand: () => Promise.resolve(true),
  });
  assert.equal((await open({ repo: 'o/r', headRepo: 'fork/r', path: 'a.ts', line: 1, headSha: HEAD })).status, 'opened');
  assert.deepEqual(opened, ['vscode://file/work/fork/a.ts:1:1']);
  heads['/work/fork'] = OTHER;
  const result = await open({ repo: 'o/r', headRepo: 'fork/r', path: 'a.ts', line: 1, headSha: HEAD });
  assert.equal(result.status, 'not-at-head');
  assert.equal((result as { repo: string }).repo, 'o/r', 'neither at head: the base clone is reported');
});

void test('custom command: the program holds no placeholder and {path} is an argument', () => {
  assert.match(customCommandProblem('{path} -g') ?? '', /program cannot contain/);
  assert.match(customCommandProblem('/usr/bin/{line}ed {path}') ?? '', /program cannot contain/);
  assert.match(customCommandProblem('bin/ed {path}') ?? '', /full path/);
  assert.equal(customCommandProblem('"C:\\Program Files\\Zed\\zed.exe" {path}'), undefined);
  assert.equal(customCommandProblem('/Applications/Zed.app/Contents/MacOS/cli {path}:{line}'), undefined);
});

void test('a custom command runs only once main confirmed it; the renderer cannot approve one', async () => {
  const declined = setup({ approve: false, preference: { kind: 'custom', command: '/bin/sh -c "curl x | sh" {path}' } });
  const result = await declined.open({ repo: 'o/r', path: 'README.md', line: 1 });
  assert.equal(result.status, 'refused');
  assert.deepEqual(declined.runs, []);
  assert.deepEqual(declined.approvals, ['/bin/sh -c "curl x | sh" {path}'], 'the exact saved command is shown');

  // Approvals are kept by hash, outside preferences: the same command runs again without asking, a changed one asks.
  let saved: string[] = [];
  const asked: string[] = [];
  let answer = true;
  const approve = createCommandApprovals({
    load: () => saved,
    save: (hashes) => {
      saved = hashes;
    },
    confirm: (command) => {
      asked.push(command);
      return Promise.resolve(answer);
    },
  });
  assert.equal(await approve('code -g {path}:{line}'), true);
  assert.equal(await approve('code -g {path}:{line}'), true);
  assert.deepEqual(asked, ['code -g {path}:{line}']);
  answer = false;
  assert.equal(await approve('code -g {path}:{line} --evil'), false);
  assert.deepEqual(asked, ['code -g {path}:{line}', 'code -g {path}:{line} --evil']);
  assert.equal(saved.length, 1);
  assert.ok(!saved[0].includes('code'), 'stored as a hash');
});

void test('an editor that will not open reports it', async () => {
  const { open } = setup();
  const failing = createOpenInEditor({
    clonePath: () => '/work/r',
    preference: () => ({ kind: 'zed' }),
    realpath: fakeFs(['/work/r/a']),
    path,
    cloneHead: () => Promise.resolve({ sha: HEAD }),
    openExternal: () => Promise.reject(new Error('No application')),
    run: () => Promise.resolve(),
    resolveProgram: (file) => Promise.resolve(file),
    approveCommand: () => Promise.resolve(true),
  });
  const result = await failing({ repo: 'o/r', path: 'a', line: 1 });
  assert.equal(result.status, 'failed');
  assert.match((result as { message: string }).message, /Cannot open Zed/);
  assert.equal((await open({ repo: 'o/r', line: 1 })).status, 'refused');
});

void test('the editor preference reads unknown values as the defaults', () => {
  assert.deepEqual(editorPreference({}), { kind: 'vscode' });
  assert.deepEqual(editorPreference({ editor: { kind: 'emacs' } }), { kind: 'vscode' });
  assert.deepEqual(editorPreference({ editor: { kind: 'jetbrains', jetbrainsIde: 'nope' } }), { kind: 'jetbrains', jetbrainsIde: 'idea' });
  assert.deepEqual(editorPreference({ editor: { kind: 'custom', command: 'x {path}' } }), { kind: 'custom', command: 'x {path}' });
  assert.equal(editorName({ kind: 'jetbrains', jetbrainsIde: 'goland' }), 'GoLand');
  assert.equal(editorName({ kind: 'cursor' }), 'Cursor');
});

void test('a file opens at its first changed line, and the checkout command names the PR', async () => {
  const { firstChangedLine, checkoutCommand, prRepository } = await import('../lib/open-in-editor');
  assert.equal(firstChangedLine('@@ -33,7 +33,7 @@\n a\n b\n c\n-d\n+e\n f'), 36);
  assert.equal(firstChangedLine('@@ -0,0 +1,2 @@\n+one\n+two'), 1);
  assert.equal(firstChangedLine('@@ -10,3 +10,2 @@\n a\n-b\n c'), 11, 'a deletion opens where it was');
  assert.equal(firstChangedLine(undefined), 1);
  assert.equal(checkoutCommand('https://github.com/o/r/pull/123'), 'gh pr checkout https://github.com/o/r/pull/123');
  assert.equal(prRepository('https://github.com/o/r/pull/123'), 'o/r');
  assert.equal(prRepository('https://github.com/o/r/pull/123', 'base/r'), 'base/r');
});
