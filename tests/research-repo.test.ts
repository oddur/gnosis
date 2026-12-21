import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { ResearchToolError, createResearchTools } from '../lib/research-tools';
import { conflictStoreDirectory } from '../src/conflict-object-store';
import { createResearchRepos } from '../src/research-repo';

/** Research clones: partial clones of the PR's two commits, file contents on demand, under an LRU disk cap. */
const exec = promisify(execFile);
const account = 'tester';

/** A served repository with a base and a head commit, which a partial clone can fetch from. */
async function remote(root: string, name: string) {
  const work = path.join(root, `${name}-work`);
  await fs.mkdir(path.join(work, 'src'), { recursive: true });
  const git = async (cwd: string, ...args: string[]) =>
    (await exec('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd })).stdout.trim();
  await git(work, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(work, 'src/a.ts'), `export const ${name} = 1;\n`);
  await fs.writeFile(path.join(work, 'src/big.txt'), `${name}\n`.repeat(20_000));
  await fs.mkdir(path.join(work, 'tests'));
  await fs.writeFile(path.join(work, 'tests/a.test.ts'), `${name}();\n`);
  await git(work, 'add', '-A');
  await git(work, 'commit', '-q', '-m', 'base');
  const baseSha = await git(work, 'rev-parse', 'HEAD');
  await fs.writeFile(path.join(work, 'src/a.ts'), `export const ${name} = 2;\n`);
  await git(work, 'commit', '-q', '-am', 'head');
  const headSha = await git(work, 'rev-parse', 'HEAD');
  const bare = path.join(root, `${name}.git`);
  await git(root, 'clone', '-q', '--bare', work, bare);
  await git(bare, 'config', 'uploadpack.allowFilter', 'true');
  await git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  return { url: `file://${bare}`, baseSha, headSha };
}

async function fixture(t: TestContext, names: string[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-repo-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const remotes = new Map<string, Awaited<ReturnType<typeof remote>>>();
  for (const name of names) remotes.set(`acme/${name}`, await remote(root, name));
  const directory = path.join(root, 'research');
  let cap = Number.POSITIVE_INFINITY;
  let timeoutMs = 60_000;
  let toolTimeoutMs = 60_000;
  const make = () =>
    createResearchRepos({
      directory: () => directory,
      context: () => ({ account, token: '' }),
      remote: (repo) => remotes.get(repo)?.url ?? 'file:///nowhere',
      capBytes: () => cap,
      timeoutMs,
      toolTimeoutMs,
    });
  return {
    remote: (repo: string) => {
      const served = remotes.get(repo);
      assert.ok(served, repo);
      return served;
    },
    make,
    setCap: (value: number) => (cap = value),
    setTimeout: (value: number) => (timeoutMs = value),
    setToolTimeout: (value: number) => (toolTimeoutMs = value),
    folder: (repo: string) => conflictStoreDirectory(directory, account, repo),
    exists: (file: string) =>
      fs.stat(file).then(
        () => true,
        () => false
      ),
  };
}

const ready = <T extends { status: string }>(state: T) => {
  assert.equal(state.status, 'ready', JSON.stringify(state));
  return state as Extract<T, { status: 'ready' }>;
};

void test('a research clone has both commits and no file contents until a tool reads them', async (t) => {
  const f = await fixture(t, ['shop']);
  const { baseSha, headSha } = f.remote('acme/shop');
  const clone = ready(await f.make().ensureResearchRepo('acme', 'shop', baseSha, headSha));
  t.after(() => clone.release());
  const blob = (await clone.git(['rev-parse', `${headSha}:src/big.txt`])).stdout.toString().trim();
  const present = async () =>
    (await clone.git(['cat-file', '-e', blob], { allowed: [0, 1, 128], lazyFetch: false })).code === 0;
  assert.equal(await present(), false, 'a partial clone: no blobs yet');
  const tools = createResearchTools({
    spec: { repo: 'acme/shop', number: 1, baseSha, headSha, touchedPaths: ['src/a.ts'] },
    git: clone.git,
    prefetch: clone.prefetch,
    references: () => Promise.resolve(undefined),
  });
  const found = await tools.search({ pattern: '^shop$', rev: 'head', paths: ['src/big.txt'] });
  assert.equal(found.matches.length, 20, 'a file contributes at most 20 matches');
  assert.equal(await present(), true, 'the search fetched what it read in one request');
  const read = await tools.read({ path: 'src/a.ts', rev: 'base' });
  assert.equal(read.text, '1\texport const shop = 1;');
  // tests_for reads test files with on-demand fetches off: it fetched them first, in a batch.
  const tests = await tools.tests_for({ symbol: 'shop', rev: 'head' });
  assert.deepEqual(tests.unchecked, ['tests/a.test.ts'], 'found by content; this test parses nothing');
});

void test('a tool command that runs out of time is a research refusal', async (t) => {
  const f = await fixture(t, ['shop']);
  const { baseSha, headSha } = f.remote('acme/shop');
  // A command that always outlasts the limit: a 0 ms limit raced a fast ls-tree and lost on quick runners.
  f.setToolTimeout(50);
  const clone = ready(await f.make().ensureResearchRepo('acme', 'shop', baseSha, headSha));
  t.after(() => clone.release());
  await assert.rejects(
    clone.git(['-c', 'alias.stall=!sleep 30', 'stall']),
    (error: unknown) =>
      error instanceof ResearchToolError && /too large to search in time; pass paths/.test(error.message)
  );
});

void test('a clone that is not ready in time, or cannot be made, is unavailable with a reason', async (t) => {
  const f = await fixture(t, ['shop']);
  const { baseSha, headSha } = f.remote('acme/shop');
  f.setTimeout(0);
  const late = await f.make().ensureResearchRepo('acme', 'shop', baseSha, headSha);
  assert.deepEqual(late, { status: 'unavailable', reason: 'The research clone was not ready within 0 seconds.' });
  f.setTimeout(60_000);
  const missing = await f.make().ensureResearchRepo('acme', 'shop', baseSha, 'f'.repeat(40));
  assert.equal(missing.status, 'unavailable');
  assert.match(JSON.stringify(missing), /could not be prepared/);
  assert.equal((await f.make().ensureResearchRepo('acme', 'shop', 'main', headSha)).status, 'unavailable');
  assert.equal((await f.make().ensureResearchRepo('acme', '../x', baseSha, headSha)).status, 'unavailable');
  const stopped = new AbortController();
  stopped.abort();
  assert.deepEqual(await f.make().ensureResearchRepo('acme', 'shop', baseSha, headSha, stopped.signal), {
    status: 'unavailable',
    reason: 'Research was cancelled.',
  });
});

void test('clones stay under the cap: the least recently used goes first, and one in use stays', async (t) => {
  const f = await fixture(t, ['one', 'two', 'three']);
  const repos = f.make();
  for (const name of ['one', 'two', 'three']) {
    const { baseSha, headSha } = f.remote(`acme/${name}`);
    ready(await repos.ensureResearchRepo('acme', name, baseSha, headSha)).release();
  }
  // Last used: two, then one, then three.
  for (const [name, seconds] of [
    ['two', 1000],
    ['one', 2000],
    ['three', 3000],
  ] as const)
    await fs.utimes(path.join(f.folder(`acme/${name}`), 'gnosis-research-used'), seconds, seconds);
  const total = await repos.size();
  assert.ok(total > 0);
  f.setCap(total - 1);
  await repos.evict();
  assert.equal(await f.exists(f.folder('acme/two')), false, 'the least recently used clone went');
  assert.equal(await f.exists(f.folder('acme/one')), true);
  assert.equal(await f.exists(f.folder('acme/three')), true);
  assert.ok((await repos.size()) <= total - 1);

  // A clone in use is never evicted, even when it is the oldest; the next oldest goes instead.
  const { baseSha, headSha } = f.remote('acme/one');
  const held = ready(await repos.ensureResearchRepo('acme', 'one', baseSha, headSha));
  await fs.utimes(path.join(f.folder('acme/one'), 'gnosis-research-used'), 10, 10);
  f.setCap(1);
  await repos.evict();
  assert.equal(await f.exists(f.folder('acme/one')), true, 'in use');
  assert.equal(await f.exists(f.folder('acme/three')), false);

  // Clear removes every clone not in use; once released, it goes too.
  await repos.clear();
  assert.equal(await f.exists(f.folder('acme/one')), true);
  held.release();
  await repos.clear();
  assert.equal(await repos.size(), 0);
});

void test('a cancelled call holds nothing: clear and evict can still remove the clone', async (t) => {
  const f = await fixture(t, ['shop']);
  const repos = f.make();
  const { baseSha, headSha } = f.remote('acme/shop');
  ready(await repos.ensureResearchRepo('acme', 'shop', baseSha, headSha)).release();
  const stopped = new AbortController();
  stopped.abort();
  assert.equal(
    (await repos.ensureResearchRepo('acme', 'shop', baseSha, headSha, stopped.signal)).status,
    'unavailable'
  );
  f.setCap(1);
  await repos.evict();
  assert.equal(await f.exists(f.folder('acme/shop')), false, 'evicted');
  ready(await repos.ensureResearchRepo('acme', 'shop', baseSha, headSha)).release();
  assert.equal(
    (await repos.ensureResearchRepo('acme', 'shop', baseSha, headSha, stopped.signal)).status,
    'unavailable'
  );
  await repos.clear();
  assert.equal(await repos.size(), 0, 'cleared');
});

void test('eviction runs only after a fetch that added data, and never with evict: false', async (t) => {
  const f = await fixture(t, ['one', 'two', 'three']);
  const repos = f.make();
  const open = async (name: string, options?: { evict?: boolean }) => {
    const { baseSha, headSha } = f.remote(`acme/${name}`);
    ready(await repos.ensureResearchRepo('acme', name, baseSha, headSha, undefined, options)).release();
  };
  await open('one');
  f.setCap(1);
  // A clone already holding both commits fetches nothing, so nothing is evicted.
  await open('one');
  // A fetch with evict: false (the citation check's reads) evicts nothing either.
  await open('two', { evict: false });
  assert.equal(await f.exists(f.folder('acme/one')), true);
  assert.equal(await f.exists(f.folder('acme/two')), true);
  // A fetch that added data evicts the others, which are not in use.
  await open('three');
  assert.equal(await f.exists(f.folder('acme/one')), false);
  assert.equal(await f.exists(f.folder('acme/two')), false);
  assert.equal(await f.exists(f.folder('acme/three')), true);
});
