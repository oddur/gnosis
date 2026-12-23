import { build } from 'esbuild';
import { electronTestShim, exitWhenHeld, removeDetached, suiteExitCode, suiteResultVariable } from './electron-test-build.mjs';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import electron from 'electron';
import { setTimeout, clearTimeout, setInterval, clearInterval } from 'node:timers';
import console from 'node:console';
import { requireBrowserTestEnvironment } from './browser-test-host.mjs';
import { WORKBENCH_CEILING_SECONDS } from './run-browser-suites.mjs';

// The ceiling counts from here, so the build and the dev server's start count too, as they do for the suite runner.
const processStarted = Date.now();
requireBrowserTestEnvironment();
const prBadgePreviews = process.argv.includes('--pr-badge-previews');
const fileFilters = process.argv.includes('--file-filters');
const navigationHistory = process.argv.includes('--navigation-history');
const entityBadges = process.argv.includes('--entity-badges');
const markdownReview = process.argv.includes('--markdown-review');
const targetBranch = process.argv.includes('--target-branch');
const labelFilter = process.argv.includes('--label-filter');
const sorting = process.argv.includes('--sorting');
const preloadActivity = process.argv.includes('--preload-activity');
const unread = process.argv.includes('--unread');
const updateBanner = process.argv.includes('--update-banner');
const reviewEntryPoints = process.argv.includes('--review-entry-points');
const contextMenus = process.argv.includes('--context-menus');
const d2 = process.argv.includes('--d2');
const mermaid = process.argv.includes('--mermaid');
const prActions = process.argv.includes('--pr-actions');
const breadcrumbs = process.argv.includes('--breadcrumbs');
const lfs = process.argv.includes('--lfs');
const selections = process.argv.includes('--selections');
const shellHardening = process.argv.includes('--shell-hardening');
const setupHardening = process.argv.includes('--setup-hardening');
const inspectionHardening = process.argv.includes('--inspection-hardening');
const cacheReset = process.argv.includes('--cache-reset');
const localClones = process.argv.includes('--local-clones');
const agentBrief = process.argv.includes('--agent-brief');
const preload = process.argv.includes('--preload');
const sync = process.argv.includes('--sync');
const inactivity = process.argv.includes('--inactivity');
const mutes = process.argv.includes('--mutes');
const stars = process.argv.includes('--stars');
const readiness = process.argv.includes('--readiness');
const diffContext = process.argv.includes('--diff-context');
const explanation = process.argv.includes('--explanation');
const diffSpeed = process.argv.includes('--diff-speed');
const commits = process.argv.includes('--commits');
const changes = process.argv.includes('--changes');
const queueMetadata = process.argv.includes('--queue-metadata');
const authors = process.argv.includes('--authors');
const commandCenter = process.argv.includes('--commands');
const performance = process.argv.includes('--performance');
const polish = process.argv.includes('--polish');
const hardening = process.argv.includes('--hardening');
const auth = process.argv.includes('--auth');
const onboarding = process.argv.includes('--onboarding');
const images = process.argv.includes('--images');
const splitDiff = process.argv.includes('--split-diff');
const threads = process.argv.includes('--threads');
const prSummary = process.argv.includes('--pr-summary');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-workbench-test-'));
// The fixtures carry fixed dates: queue PRs from 2026-10-22 (tests/fixtures/workbench.tsx), other fixture times up to
// 2026-11-18, and milestones due in December. The queue hides PRs inactive for 30 days, so every suite runs at
// 2026-11-20T12:00Z: after every fixture time (elapsed times, durations and reply order stay positive), midday (away
// from day edges), and within 30 days of the queue PRs. The unit tests keep their own moment (tests/fixture-clock.ts).
// One offset, computed here, shifts `Date` (not timers or performance.now) in the test main
// (tests/electron-test-shim.ts) and, before any fixture script runs, in every fixture page, so reloads keep the clock.
const fixtureClockOffset = String(Date.parse('2026-11-20T12:00:00Z') - Date.now());
/**
 * Shifts the page's `Date` as tests/fixture-clock.ts `shiftClock` does (same marker, so a later shiftClock replaces
 * it). It goes into each fixture page as an inline classic script, which runs before any module and fetches nothing.
 * It used to import /tests/fixture-clock.ts in a module script: when that one request failed (the dev server drops a
 * connection now and then on Windows CI), the page ran on the real clock, every fixture PR was past the 30-day
 * inactivity limit, and the queue loaded empty ("No PRs match your filters and repository inactivity settings").
 */
function shiftPageClock(offset) {
  const real = Symbol.for('gnosis.fixture-clock.real-date');
  const RealDate = Date[real] ?? Date;
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(RealDate.now() + offset);
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  Object.defineProperty(ShiftedDate, real, { value: RealDate });
  Object.defineProperty(ShiftedDate, 'name', { value: 'Date' });
  globalThis.Date = ShiftedDate;
}
const fixtureClock = {
  name: 'fixture-clock',
  transformIndexHtml: () => [
    { tag: 'script', children: `(${shiftPageClock.toString()})(${fixtureClockOffset});`, injectTo: 'head-prepend' },
  ],
};
const server = await createServer({ configFile: 'vite.renderer.config.ts', plugins: [fixtureClock], cacheDir: path.resolve('node_modules/.vite-workbench', createHash('sha256').update(process.cwd()).digest('hex').slice(0, 16)), server: { host: '127.0.0.1', port: 0 } });
try {
  await server.listen();
  const address = server.httpServer.address();
  const outfile = path.join(dir, 'test.cjs');
  await build({
    entryPoints: [
      process.argv.includes('--find-in-page') ? 'tests/find-in-page-browser.ts' : process.argv.includes('--since-review') ? 'tests/since-review-browser.ts' : process.argv.includes('--usage-report') ? 'tests/usage-report-browser.ts' : process.argv.includes('--dependency-graph') ? 'tests/dependency-graph-browser.ts' : process.argv.includes('--terminal') ? 'tests/terminal-browser.ts' : process.argv.includes('--schema-diff') ? 'tests/schema-diff-browser.ts' : process.argv.includes('--explanation-export') ? 'tests/explanation-export-browser.ts' : process.argv.includes('--quick-edits') ? 'tests/quick-edits-browser.ts' : process.argv.includes('--suggestions-chat') ? 'tests/suggestions-chat-browser.ts' : process.argv.includes('--suggestion-apply') ? 'tests/suggestion-apply-browser.ts' : process.argv.includes('--suggestions') ? 'tests/suggestions-browser.ts' : process.argv.includes('--open-in-worktree') ? 'tests/open-in-worktree-browser.ts' : process.argv.includes('--open-in-editor') ? 'tests/open-in-editor-browser.ts' : process.argv.includes('--stack-conflict-plan') ? 'tests/stack-conflict-plan-browser.ts' : process.argv.includes('--moved-symbols') ? 'tests/moved-symbols-browser.ts' : process.argv.includes('--tree-symbols') ? 'tests/tree-symbols-browser.ts' : process.argv.includes('--overview-starred') ? 'tests/overview-starred-browser.ts' : process.argv.includes('--triage') ? 'tests/triage-browser.ts' : process.argv.includes('--feedback-inline') ? 'tests/feedback-inline-browser.ts' : process.argv.includes('--conversation') ? 'tests/conversation-browser.ts' : process.argv.includes('--noise-filter') ? 'tests/noise-filter-browser.ts' : process.argv.includes('--breadcrumb-nav') ? 'tests/breadcrumb-nav-browser.ts' : process.argv.includes('--syntax-scope') ? 'tests/syntax-scope-browser.ts' : process.argv.includes('--explanation-parity') ? 'tests/explanation-parity-browser.ts' : process.argv.includes('--saved-view-sync') ? 'tests/saved-view-sync-browser.ts' : process.argv.includes('--diff-gaps') ? 'tests/diff-gaps-browser.ts' : process.argv.includes('--interaction-perf') ? 'tests/interaction-perf-browser.ts' : process.argv.includes('--renderer-heap') ? 'tests/renderer-heap-browser.ts' : process.argv.includes('--snooze') ? 'tests/snooze-browser.ts' : process.argv.includes('--overview') ? 'tests/overview-browser.ts' : process.argv.includes('--queue-grouping') ? 'tests/queue-grouping-browser.ts' : process.argv.includes('--instant-views') ? 'tests/instant-views-browser.ts' : process.argv.includes('--pr-state-icons') ? 'tests/pr-state-icons-browser.ts' : process.argv.includes('--optimistic-actions') ? 'tests/optimistic-actions-browser.ts' : process.argv.includes('--pr-people-labels') ? 'tests/pr-people-labels-browser.ts' : process.argv.includes('--change-signals') ? 'tests/change-signals-browser.ts' : process.argv.includes('--github-writes') ? 'tests/github-writes-browser.ts' : process.argv.includes('--header-stability') ? 'tests/pr-header-stability-browser.ts' : process.argv.includes('--sync-health') ? 'tests/sync-health-browser.ts' : process.argv.includes('--ai-job-activity') ? 'tests/ai-job-activity-browser.ts' : process.argv.includes('--layout-consistency') ? 'tests/layout-consistency-browser.ts' : process.argv.includes('--menubar') ? 'tests/menubar-browser.ts' : process.argv.includes('--merged-state') ? 'tests/merged-pr-state-browser.ts' : process.argv.includes('--resize') ? 'tests/resize-performance-browser.ts' : process.argv.includes('--deep-links') ? 'tests/deep-links-browser.ts' : process.argv.includes('--notifications') ? 'tests/notifications-browser.ts' : process.argv.includes('--workspace-tabs-hardening') ? 'tests/workspace-tabs-hardening-browser.ts' : process.argv.includes('--workspace-tabs') ? 'tests/workspace-tabs-browser.ts' : process.argv.includes('--explanation-options') ? 'tests/explanation-options-browser.ts' : process.argv.includes('--sidebar') ? 'tests/sidebar-browser.ts' : process.argv.includes('--typography') ? 'tests/typography-browser.ts' : process.argv.includes('--response-filter') ? 'tests/response-filter-browser.ts' : process.argv.includes('--feedback') ? 'tests/feedback-browser.ts' : process.argv.includes('--diagram-exploration') ? 'tests/diagram-exploration-browser.ts' : process.argv.includes('--loading-states') ? 'tests/loading-states-browser.ts' : process.argv.includes('--workflow-graph') ? 'tests/workflow-graph-browser.ts' : process.argv.includes('--review-evidence') ? 'tests/review-evidence-browser.ts' : process.argv.includes('--repository-settings') ? 'tests/repository-settings-browser.ts' : process.argv.includes('--conflict-gallery') ? 'tests/conflict-gallery-browser.ts' : process.argv.includes('--conflict-resolution') ? 'tests/conflict-resolution-browser.ts' : process.argv.includes('--stack-merge-details') ? 'tests/stack-merge-details-browser.ts' : process.argv.includes('--multi-selection') ? 'tests/multi-selection-browser.ts' : process.argv.includes('--github-sync-push') ? 'tests/github-sync-push-browser.ts' : process.argv.includes('--folder-viewed') ? 'tests/folder-viewed-browser.ts' : process.argv.includes('--highlighter-settings') ? 'tests/highlighter-settings-browser.ts' : process.argv.includes('--moved-files') ? 'tests/moved-files-browser.ts' : process.argv.includes('--inspection-scroll') ? 'tests/inspection-scroll-browser.ts' : process.argv.includes('--stack-changes') ? 'tests/stack-changes-browser.ts' : process.argv.includes('--illustrations') ? 'tests/svg-illustration-browser.ts' : process.argv.includes('--explanation-diagrams') ? 'tests/explanation-diagrams-browser.ts' : process.argv.includes('--mechanisms') ? 'tests/mechanism-browser.ts' : process.argv.includes('--ftue') ? 'tests/onboarding-setup-browser.ts' : process.argv.includes('--harness-environment') ? 'tests/harness-environment-browser.ts' : process.argv.includes('--comment-typing') ? 'tests/comment-typing-browser.ts' : process.argv.includes('--comment-editor') ? 'tests/comment-editor-browser.ts' : process.argv.includes('--chat') ? 'tests/chat-browser.ts' : process.argv.includes('--stack-overview') ? 'tests/stack-overview-browser.ts' : process.argv.includes('--stack-layout') ? 'tests/stack-layout-browser.ts' : process.argv.includes('--stack-hierarchy') ? 'tests/stack-hierarchy-browser.ts' : process.argv.includes('--checks') ? 'tests/pr-checks-browser.ts' : markdownReview ? 'tests/markdown-review-browser.ts' : targetBranch ? 'tests/target-branch-browser.ts' : prBadgePreviews ? 'tests/pr-badge-previews-browser.ts' : fileFilters ? 'tests/file-filters-browser.ts' : navigationHistory ? 'tests/navigation-history-browser.ts' : entityBadges ? 'tests/entity-badges-browser.ts' : labelFilter ? 'tests/label-filter-browser.ts' : sorting ? 'tests/pr-list-sort-browser.ts' : preloadActivity ? 'tests/preload-activity-browser.ts' : unread ? 'tests/unread-prs-browser.ts' : updateBanner ? 'tests/update-banner-browser.ts' : reviewEntryPoints ? 'tests/review-entry-points-browser.ts' : contextMenus ? 'tests/context-menus-browser.ts' : d2 ? 'tests/d2-browser.ts' : mermaid ? 'tests/mermaid-browser.ts' : prActions ? 'tests/pr-actions-browser.ts' : breadcrumbs ? 'tests/breadcrumbs-browser.ts' : lfs ? 'tests/git-lfs-browser.ts' : selections ? 'tests/searchable-selection-browser.ts' : shellHardening ? 'tests/shell-hardening-browser.ts' : setupHardening ? 'tests/setup-hardening-browser.ts' : inspectionHardening ? 'tests/inspection-hardening-browser.ts' : localClones ? 'tests/local-clones-browser.ts' : agentBrief ? 'tests/agent-brief-browser.ts' : cacheReset ? 'tests/github-cache-reset-browser.ts' : preload ? 'tests/pr-preload-browser.ts' : sync ? 'tests/github-sync-browser.ts' : inactivity ? 'tests/pr-inactivity-browser.ts' : mutes ? 'tests/muted-prs-browser.ts' : stars ? 'tests/starred-prs-browser.ts' : readiness ? 'tests/merge-readiness-browser.ts' : diffContext ? 'tests/diff-context-browser.ts' : explanation ? 'tests/explanation-tab-browser.ts' : diffSpeed ? 'tests/diff-navigation-browser.ts' : commits ? 'tests/pr-commits-browser.ts' : changes ? 'tests/pr-changes-browser.ts' : queueMetadata ? 'tests/queue-metadata-browser.ts' : authors ? 'tests/github-author-browser.ts' : commandCenter ? 'tests/command-center-browser.ts' : performance ? 'tests/queue-performance-browser.ts' : polish
        ? 'tests/polish-browser.ts'
        : hardening
          ? 'tests/hardening-browser.ts'
          : auth
            ? 'tests/github-auth-browser.ts'
            : onboarding
              ? 'tests/onboarding-browser.ts'
              : images
                ? 'tests/review-images-browser.ts'
                : prSummary
                  ? 'tests/pr-summary-browser.ts'
                  : threads
                    ? 'tests/review-threads-browser.ts'
                    : splitDiff
                      ? 'tests/split-diff-browser.ts'
                      : 'tests/workbench-browser.ts',
    ],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    plugins: [electronTestShim],
  });
  // Export as HTML (tests/explanation-export-browser.ts): the reader's page template, built as the app builds it.
  if (process.argv.includes('--explanation-export')) {
    const { build: viteBuild } = await import('vite');
    await viteBuild({ configFile: 'vite.reader.config.ts', logLevel: 'warn', build: { outDir: path.join(dir, 'reader'), emptyOutDir: true } });
    // A shared link's content page script (share/worker/src/client/content.ts), as the Worker's build bundles it.
    await build({ entryPoints: ['share/worker/src/client/content.ts'], outfile: path.join(dir, 'share-content-client.js'), bundle: true, format: 'iife', target: 'es2022', minify: true, legalComments: 'none' });
  }
  if (markdownReview) await build({ entryPoints: ['src/markdown-review-worker.ts'], outfile: path.join(dir, 'markdown-review-worker.cjs'), bundle: true, platform: 'node', format: 'cjs' });
  // Find on this screen: the app's find bar preload and a page preload with the app's find API, beside the suite.
  if (process.argv.includes('--find-in-page'))
    for (const [entry, output] of [['src/find-bar-preload.ts', 'find-bar-preload.cjs'], ['tests/fixtures/find-page-preload.ts', 'find-page-preload.cjs']])
      await build({ entryPoints: [entry], outfile: path.join(dir, output), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
  // The worktree terminal's PTY host, run as a utility process; node-pty loads from the project's node_modules.
  if (process.argv.includes('--terminal') || process.argv.includes('--open-in-worktree')) await build({ entryPoints: ['src/terminal-host.ts'], outfile: path.join(dir, 'terminal-host.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['node-pty', 'electron'] });
  // Only a last resort. A hung suite is caught much sooner: each call into a page gives up after 180 s with the page's
  // state (tests/timed-js.ts), and scripts/run-browser-suites.mjs stops a suite after 300 s without progress. A total
  // time limit per suite failed suites that were still progressing on a slow runner (syntax-scope ran 281–302 s against
  // 300 s), so every CI suite gets the same 15 minutes, three times the slowest suite. The local-only gallery and
  // structure bench run for longer.
  const suiteLimitMs = process.env.GNOSIS_STRUCTURE_BENCH || process.argv.includes('--conflict-gallery') ? 3600000 : WORKBENCH_CEILING_SECONDS * 1000;
  const env = {
    ...process.env,
    // Each call into a page ends long before the suite does (tests/timed-js.ts).
    GNOSIS_SUITE_LIMIT_MS: String(suiteLimitMs),
    GNOSIS_BROWSER_TEST_PROFILE: path.join(dir, 'profile'),
    GNOSIS_FIXTURE_CLOCK_OFFSET: fixtureClockOffset,
    [suiteResultVariable]: path.join(dir, 'result'),
    GNOSIS_READER_TEMPLATE: path.join(dir, 'reader', 'explanation-reader.html'),
    GNOSIS_SHARE_CLIENT: path.join(dir, 'share-content-client.js'),
    GNOSIS_WORKBENCH_URL: `http://127.0.0.1:${address.port}/tests/fixtures/${splitDiff ? 'split-diff' : 'workbench'}.html`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(electron, [outfile], { env, stdio: 'inherit' });
    // A suite that recorded its result has finished. On Windows CI Electron then sometimes never exited, and the suite
    // ran until its time limit (#447). The shim ends such a process after 10 s (tests/electron-test-shim.ts); this ends
    // one whose main thread no longer runs at all, and keeps the result the suite recorded.
    let reported;
    let stuck;
    const killTree = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    };
    const resultPoll = setInterval(() => {
      if (reported || !fs.existsSync(env[suiteResultVariable])) return;
      reported = fs.readFileSync(env[suiteResultVariable], 'utf8');
      if (!reported) return;
      stuck = setTimeout(() => {
        console.error(`Electron had not exited 30s after the suite recorded exit code ${reported}; killing it.`);
        stuck = 'killed';
        killTree();
      }, 30_000);
    }, 500);
    const timer = setTimeout(() => {
      stop();
      killTree();
      reject(new Error(`Workbench browser checks were still running after ${suiteLimitMs / 1000}s, their ceiling`));
    }, Math.max(0, suiteLimitMs - (Date.now() - processStarted)));
    const stop = () => {
      clearTimeout(timer);
      clearInterval(resultPoll);
      if (stuck !== 'killed') clearTimeout(stuck);
    };
    child.on('error', (error) => {
      stop();
      reject(error);
    });
    child.on('exit', (code, signal) => {
      stop();
      // An abort shows only as a non-zero code (3 for abort(), 0xC0000409 for a fail-fast on Windows); name it.
      if (code !== 0 && stuck !== 'killed')
        console.error(`Electron exited with ${code === null ? `signal ${signal}` : `code ${code} (0x${(code >>> 0).toString(16)})`}.`);
      // suiteExitCode passes a killed suite only when the result it recorded is a pass.
      resolve(stuck === 'killed' ? 0 : code);
    });
  });
  if (suiteExitCode(code, env[suiteResultVariable]) !== 0) process.exitCode = 1;
} catch (error) {
  // The forced exit below must not hide this error, or its exit code.
  console.error(error);
  process.exitCode = 1;
  throw error;
} finally {
  // The suite's result is in; a dev server that does not close must not hold the runner until the suite's time limit.
  let closeTimer;
  const closed = await Promise.race([
    server.close().then(() => true),
    new Promise((resolve) => {
      closeTimer = setTimeout(() => resolve(false), 15_000);
    }),
  ]);
  clearTimeout(closeTimer);
  if (!closed) console.error('The dev server had not closed 15s after the suite ended; leaving it.');
  // Cleanup does not decide the result, and the runner does not wait on it (#447).
  removeDetached(dir);
  if (!closed) process.exit(process.exitCode ?? 0);
  // The result is decided, Electron has exited and the dev server is closed. On Windows CI something sometimes still
  // held the runner: comment-editor printed its pass line, neither the shim's kill nor the result poll's kill fired,
  // and the runner stayed alive until the suite's time limit (#447).
  exitWhenHeld();
}
