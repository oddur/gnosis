import { buildDependencyGraph, type DependencyGraph } from '../../lib/dependency-graph';
import type { FileFacts } from '../../lib/dependency-graph-facts';
import type { PrChangeFile } from '../../lib/pr-changes';
import type { ReviewGuide } from '../../lib/types';

/**
 * A synthetic PR's dependency graph (lib/dependency-graph.ts), built by the pure builder from hand-written facts, for
 * the workbench fixture's `?dependency-graph` scenario (tests/dependency-graph-browser.ts), the export page and the
 * unit tests. Three files change their imports (worker.ts, dispatch.ts and the new batch.ts), dispatch.ts and batch.ts
 * import each other (a new cycle), and `sizeBatch` moves from worker.ts to batch.ts. The files sit in `deps/`: the
 * workbench's PRs already change a `src/worker.ts`, and one PR's file list never holds a path twice. An import written `./batch:drain`
 * imports `drain` from ./batch.
 */
const facts = (imports: string[], definitions: [name: string, start: number, end: number][] = [], calls: [line: number, name: string][] = []): FileFacts => ({
  imports: imports.map((spec, i) => {
    const [module, name] = spec.split(':');
    return { module, names: name ? [[name, name] as [string, string]] : [], line: i + 1 };
  }),
  definitions: definitions.map(([name, start, end]) => ({ kind: 'function', name, qualified: name, label: `${name}()`, start, end })),
  calls: calls.map(([line, name]) => ({ line, name })),
});

export const DEPENDENCY_FIXTURE_FILES = ['deps/queue.ts', 'deps/worker.ts', 'deps/dispatch.ts', 'deps/batch.ts'];

/** With `legacy`, queue.ts also stops importing 12 files of `deps/legacy/` that the PR removes: they fold into one node. */
export const LEGACY_FILES = Array.from({ length: 12 }, (_, i) => `deps/legacy/step-${String(i + 1).padStart(2, '0')}.ts`);

export function dependencyGraphFixture(prefix = '', { legacy = false }: { legacy?: boolean } = {}): DependencyGraph {
  const p = (path: string) => prefix + path;
  const legacyFiles = legacy ? LEGACY_FILES.map(p) : [];
  const all = [...DEPENDENCY_FIXTURE_FILES, 'deps/log.ts'].map(p);
  return buildDependencyGraph({
    changed: [
      {
        path: p('deps/queue.ts'),
        status: 'modified',
        language: 'typescript',
        before: facts(['./log', ...(legacy ? LEGACY_FILES.map((path) => `./${path.slice('deps/'.length, -3)}`) : [])], [['enqueue', 1, 4]]),
        after: facts(['./log'], [['enqueue', 1, 5]]),
      },
      ...legacyFiles.map((path) => ({ path, status: 'removed', language: 'typescript' as const, before: facts([], [['step', 1, 3]]) })),
      {
        path: p('deps/worker.ts'),
        status: 'modified',
        language: 'typescript',
        before: facts(['./queue'], [['work', 1, 4], ['sizeBatch', 6, 12]], [[2, 'sizeBatch']]),
        after: facts(['./queue', './batch:sizeBatch'], [['work', 1, 4]], [[2, 'sizeBatch']]),
      },
      {
        path: p('deps/dispatch.ts'),
        status: 'modified',
        language: 'typescript',
        before: facts(['./worker:work'], [['dispatch', 1, 6]], [[2, 'work']]),
        after: facts(['./batch:drain'], [['dispatch', 1, 6]], [[2, 'drain']]),
      },
      {
        path: p('deps/batch.ts'),
        status: 'added',
        language: 'typescript',
        after: facts(['./dispatch:dispatch'], [['sizeBatch', 1, 7], ['drain', 9, 14]], [[10, 'sizeBatch'], [11, 'dispatch']]),
      },
    ],
    neighbours: [{ path: p('deps/log.ts'), language: 'typescript', facts: facts([], [['log', 1, 3]]) }],
    files: { base: [...all.filter((path) => !path.endsWith('batch.ts')), ...legacyFiles], head: all },
    moves: [{ from: { path: p('deps/worker.ts'), label: 'sizeBatch()', name: 'sizeBatch' }, to: { path: p('deps/batch.ts'), label: 'sizeBatch()', name: 'sizeBatch' } }],
  });
}

/** The fixture PR's files in Changes (`?dependency-graph`): a node in the Dependencies view opens one of them. */
const SOURCES: Record<string, string> = {
  'deps/queue.ts': "import { log } from './log';\n\nexport function enqueue(item: string) {\n  log(item);\n}\n",
  'deps/worker.ts': "import { enqueue } from './queue';\nimport { sizeBatch } from './batch';\n\nexport function work() {\n  return sizeBatch([]);\n}\n",
  'deps/dispatch.ts': "import { drain } from './batch';\n\nexport function dispatch() {\n  return drain();\n}\n",
  'deps/batch.ts': "import { dispatch } from './dispatch';\n\nexport function sizeBatch(items: string[]) {\n  return items.length;\n}\n\nexport function drain() {\n  return dispatch();\n}\n",
};
export const dependencyFiles: PrChangeFile[] = DEPENDENCY_FIXTURE_FILES.map((path) => ({
  path,
  status: 'added',
  additions: SOURCES[path].split('\n').length - 1,
  deletions: 0,
  changeId: `dependency-${path}`,
}));
export function dependencyContents(path: string) {
  const text = SOURCES[path] as string | undefined;
  return text === undefined ? undefined : { before: { kind: 'absent' as const }, after: { kind: 'text' as const, content: text } };
}

/**
 * The explanation at one PR's revision, so its graph is read from the same file list Changes reads: its overview shows
 * the graph. The queue keeps the stack's snapshot; the explanation the reader loads drops it (workbench.tsx
 * `loadReview`), so it reads as one PR's.
 */
export function withDependencyFixture(member: { url: string; baseSha: string; headSha: string }): Partial<ReviewGuide> {
  return {
    prUrl: member.url,
    baseSha: member.baseSha,
    headSha: member.headSha,
    changedFiles: DEPENDENCY_FIXTURE_FILES.map((filename) => ({ filename, status: filename.endsWith('batch.ts') ? 'added' : 'modified', additions: 3, deletions: 1 })),
  };
}

/** An import from one file of the hub fixture to another, as a relative specifier without its extension. */
function relative(from: string, to: string): string {
  const up = from.split('/').slice(0, -1);
  const target = to.replace(/\.ts$/, '').split('/');
  let common = 0;
  while (common < up.length && up[common] === target[common]) common++;
  const climb = up.length - common;
  return `${climb ? '../'.repeat(climb) : './'}${target.slice(common).join('/')}`;
}

/** The hub fixture's three widely imported modules. */
export const HUB_FILES = ['core/log.ts', 'core/errors.ts', 'core/settings.ts'];
/** Its six test files. */
export const HUB_TEST_FILES = ['tests/audio.test.ts', 'tests/video.test.ts', 'tests/network.test.ts', 'tests/storage.test.ts', 'tests/launch.test.ts', 'tests/app.test.ts'];
const HUB_AREAS = ['audio', 'video', 'network', 'storage', 'launch'];
const HUB_FEATURES = HUB_AREAS.flatMap((area) => ['player', 'store', 'view', 'service', 'model'].map((name) => `features/${area}/${name}.ts`));
const HUB_APP = ['app/main.ts', 'app/window.ts', 'app/menu.ts', 'app/tray.ts', 'ui/panel.ts', 'ui/theme.ts'];

/**
 * A PR shaped like a large app's (tests/dependency-graph-overview.test.ts, and `?dependency-graph=hubs` in the
 * workbench): 40 modules, three hubs (log.ts, errors.ts, settings.ts) that nearly every module imports, six test files
 * that import several modules each, and three real import changes: the audio player now imports network's service.ts,
 * the launch player stops importing menu.ts, and window.ts now imports theme.ts. The audio player also starts importing
 * settings.ts, a hub, and two test files add an import. The full view in Changes draws the lot; the overview draws the
 * three changes. With `testsOnly`, only three test files change their imports.
 */
export function hubGraphFixture({ testsOnly = false }: { testsOnly?: boolean } = {}): DependencyGraph {
  const imports = new Map<string, string[]>();
  const add = (from: string, ...to: string[]) => imports.set(from, [...(imports.get(from) ?? []), ...to]);
  for (const path of HUB_FEATURES) {
    add(path, 'core/log.ts', 'core/errors.ts');
    const area = path.split('/')[1];
    if (path.endsWith('player.ts')) add(path, `features/${area}/store.ts`, 'core/settings.ts');
    if (path.endsWith('view.ts')) add(path, `features/${area}/model.ts`, 'ui/panel.ts');
    if (path.endsWith('service.ts')) add(path, 'core/settings.ts');
  }
  // The audio player starts importing settings.ts in this PR, so it does not already.
  imports.set('features/audio/player.ts', ['core/log.ts', 'core/errors.ts', 'features/audio/store.ts']);
  add('features/launch/player.ts', 'app/menu.ts');
  for (const path of HUB_APP) add(path, 'core/log.ts', 'core/settings.ts');
  add('app/main.ts', 'app/window.ts', 'app/menu.ts', 'app/tray.ts');
  HUB_TEST_FILES.forEach((path, i) => add(path, 'core/log.ts', ...[0, 1, 2, 3].map((k) => HUB_FEATURES[(i * 4 + k) % HUB_FEATURES.length])));
  const after = new Map([...imports].map(([path, list]) => [path, [...list]]));
  const now = (path: string) => imports.get(path) ?? [];
  if (!testsOnly) {
    after.set('features/audio/player.ts', [...now('features/audio/player.ts'), 'features/network/service.ts', 'core/settings.ts']);
    after.set('features/launch/player.ts', now('features/launch/player.ts').filter((path) => path !== 'app/menu.ts'));
    after.set('app/window.ts', [...now('app/window.ts'), 'ui/theme.ts']);
  }
  for (const path of HUB_TEST_FILES.slice(0, testsOnly ? 3 : 2)) after.set(path, [...now(path), 'app/tray.ts']);
  const all = [...HUB_FILES, ...HUB_FEATURES, ...HUB_APP, ...HUB_TEST_FILES];
  const changed = new Set(all.filter((path) => JSON.stringify(now(path)) !== JSON.stringify(after.get(path) ?? [])));
  const factsOf = (path: string, list: string[] | undefined) => facts((list ?? []).map((to) => relative(path, to)));
  return buildDependencyGraph({
    changed: [...changed].map((path) => ({ path, status: 'modified', language: 'typescript' as const, before: factsOf(path, imports.get(path)), after: factsOf(path, after.get(path)) })),
    neighbours: all.filter((path) => !changed.has(path)).map((path) => ({ path, language: 'typescript' as const, facts: factsOf(path, imports.get(path)) })),
    files: { base: all, head: all },
  });
}
