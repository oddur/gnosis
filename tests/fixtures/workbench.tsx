// First: `?no-devtools-hook` must remove React's DevTools hook before react-dom loads (./devtools-hook.ts).
import './devtools-hook';
import { DEFAULT_EXPLANATION_PREFERENCES, explanationFile, normalizeExplanationOptions } from '../../lib/explanation-options';
import { changedRange } from '../../lib/explanation-noise';
import { writtenShape } from '../../lib/explanation-shape';
import { applyConflictStats, emptyConflictStats, markChoice, validChoice } from '../../lib/conflict-stats';
import type { UsagePeriod, UsageReport } from '../../lib/model-usage-report';
import type { GenerateReviewRequest } from '../../lib/types';
import { initializeChecksView } from '../../lib/checks-view';
import { automaticBriefingBlock } from '../../lib/repository-settings';
import { setupViews, setupPreferences, type OnboardingState, type SetupDraft } from '../../lib/onboarding';
import { checksMocks } from './pr-checks';
import { markdownBefore, markdownAfter, markdownFiles } from './markdown-review';
import { schemaDiffContents, schemaDiffFiles, schemaReportFor, withSchemaFixture } from './schema-diff';
import { dependencyContents, dependencyFiles, dependencyGraphFixture, hubGraphFixture, withDependencyFixture } from './dependency-graph';
import { prBadgePreview } from '../../lib/pr-badge-preview';
import { fileFilterMocks, filterFixtureFiles } from './file-filters';
import { diffGapContents, diffGapFiles, staleDiffFiles } from './diff-gaps';
import { findContents, findFiles } from './find-in-page';
import { scopeAfter, syntaxLazyFiles, syntaxScopeContents, syntaxScopeFiles, syntaxSpanFiles } from './syntax-scope';
import { syntaxLargeContents, syntaxLargeFiles } from './syntax-large';
import { NOISE_FILES, noiseFilterContents, noiseFilterFiles } from './noise-filter';
import { BLOCK_FILES, MOVE_FILES, movedSymbolsContents, movedSymbolsFiles, movedSymbolsLargeContents, movedSymbolsLargeFiles } from './moved-symbols';
import { NAV_TOPIC_FILES, breadcrumbNavContents, breadcrumbNavFiles } from './breadcrumb-nav';
import { symbolLinkDiagnostics } from '../../lib/symbol-link-store';
import { lastSymbolRoute } from '../../lib/symbol-link-sections';
import { publicApiFixtureContents, publicApiFixtureFiles } from './public-api';
import { TREE_SYMBOLS_FILE, TREE_SYMBOLS_NEXT_FILE, localSymbolsContents, localSymbolsFile, symbolLinksContents, symbolLinksFiles, treeSymbolsAddedHunk, treeSymbolsContents, treeSymbolsStartHunk, treeSymbolsFiles } from './tree-symbols';
import { peekReviewTarget } from '../../lib/tree-symbol-sync';
import { pagerKeys, pagerOf } from '../../lib/review-paging';
import { emptyReadVersions, type PrReadState, type MarkPrReadRequest } from '../../lib/pr-read-state';
import './select-option';
import { matchesPrInactivity, normalizePrInactivityDays } from '../../lib/pr-inactivity';
import { withoutMutedMembers, isMutedReview } from '../../lib/muted-prs';
import { applySnoozes } from '../../lib/snooze';
import { createFixtureSnoozes } from './snooze';
import { searchHit, queueDocuments, queueSubjects, hydrateDestination, reviewDocuments, searchDocuments, threadDocuments } from '../../lib/command-search';
import { normalizeViews, editViewFilters, applyViewAction, activeViewFilters, type QueueViewAction } from '../../lib/saved-views';
import { matchesQueueFilters } from '../../lib/queue-filters';
import { normalizeQueueFilters, type QueueFilters } from '../../lib/queue-filters';
import type { ActivityTask, ActivityAction } from '../../lib/activity';
import { Profiler } from 'react';
import { installSettledRegistry } from '../../lib/test-settled';
import { createRoot } from 'react-dom/client';
import { imageMocks } from './review-images';
import { threadMocks } from './review-threads';
import { QUEUE_LAYOUT_UNREAD, queueLayoutItems, queueLayoutSignals } from './queue-layout';
import '../../src/globals.css';
import { fixtureTheme } from './fixture-theme';
import { applyTheme } from '../../lib/theme';
import { groupSubjects, snapshot, memberPrefix, type ReviewMember, type QueueItem, type WorkbenchQueue } from '../../lib/workbench';
import { stampQueue } from '../../lib/workbench-revision';
import { parsePauseRequest, pauseUntil } from '../../lib/notification-settings';
import type { Preferences, ReviewGuide, ReviewHistoryEntry, Slide } from '../../lib/types';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_FAST_CLAUDE_MODEL } from '../../lib/models';
import { review as example, slide, explainer } from './explainer';
import { hunkTagKey, type HunkTag } from '../../lib/hunk-tags';
import { fixtureDrawnDiagram, withDiagramFixtures } from './explanation-diagrams';
import { applyDiagramOutcome } from '../../lib/explanation-diagrams';
import { fixtureBrief } from './explanation-brief';
import { COMMAND_QUEUE_HUNK } from './command-queue-hunk';
// What the review is on, for the tree-symbols suite's reports on a timeout.
(window as unknown as { __review: unknown }).__review = {
  target: () => peekReviewTarget(),
  // Symbol links: which files are read, and which keep bare names from linking (lib/symbol-link-store.ts).
  symbolLinks: () => symbolLinkDiagnostics(),
  symbolRoute: () => lastSymbolRoute(),
  pagers: () => pagerKeys().map((key) => ({ key, top: pagerOf(key)?.lines('@top')?.length ?? null })),
};
// The browser checks wait on window.__gnosisSettled instead of sleeping (lib/test-settled.ts).
installSettledRegistry();
// Saved like the main process: full PRs, with summary rows in each snapshot.
let fixtureMutes: { member: import('../../lib/workbench').ReviewMember; mutedAt: string }[] = JSON.parse(sessionStorage.getItem('fixture-mutes') ?? '[]') as { member: import('../../lib/workbench').ReviewMember; mutedAt: string }[];
const fixtureMuteInsteadUndos = new Set<string>();
const fixtureUnmuteUndos = new Map<string, typeof fixtureMutes>();
const fixtureMutedUrls = () => new Set(fixtureMutes.map(entry => entry.member.url));
const fixtureSnoozes = createFixtureSnoozes(() => items.flatMap(item => item.subject.members));
let fixtureStars: import('../../lib/starred-prs').StarredPr[] = JSON.parse(sessionStorage.getItem('fixture-stars') ?? '[]') as import('../../lib/starred-prs').StarredPr[];
const filterStorageKey = 'fixture-queue-filters' + location.search;
let queueFilters = normalizeQueueFilters(JSON.parse(sessionStorage.getItem(filterStorageKey) ?? 'null'));
const viewsStorageKey = 'fixture-views' + location.search;
let savedViews = normalizeViews(JSON.parse(sessionStorage.getItem(viewsStorageKey) ?? 'null'), queueFilters);
queueFilters = activeViewFilters(savedViews);
const saveViews = () => {
  sessionStorage.setItem(viewsStorageKey, JSON.stringify(savedViews));
  queueFilters = activeViewFilters(savedViews);
  sessionStorage.setItem(filterStorageKey, JSON.stringify(queueFilters));
  window.dispatchEvent(new Event('fixture-workbench-change'));
};
if (new URLSearchParams(location.search).has('navigation-history') && !savedViews.views.length) {
  savedViews = applyViewAction(savedViews, { type: 'create', name: 'History view' }, () => 'history-view');
  savedViews = applyViewAction(savedViews, { type: 'activate', id: null }, () => 'unused');
  saveViews();
}
const onboardingScenario = new URLSearchParams(location.search).has('onboarding') || new URLSearchParams(location.search).has('ftue');
const detectedTools = new Map<string, { installed: boolean; resolvedPath: string | null }>();
// The scopes GitHub reports for the fixture's sign-in (`X-OAuth-Scopes`). Browser checks change them with
// `window.setFixtureGitHubScopes`, as main's `github-access-changed` broadcast does.
let fixtureScopes: string[] | null = ['repo', 'read:org', 'workflow'];
// `classic` stands for a pasted personal access token (`ghp_…`); `oauth` for Gnosis's own sign-in.
let fixtureTokenKind: 'oauth' | 'classic' | 'fine-grained' = 'oauth';
const scopeListeners = new Set<(access: { login: string | null; scopes?: string[] | null; tokenKind?: typeof fixtureTokenKind }) => void>();
const publishFixtureAccess = () => {
  for (const listener of scopeListeners) listener({ login: fixtureAuthenticated ? 'oddur' : null, scopes: fixtureScopes, tokenKind: fixtureTokenKind });
};
(window as unknown as { setFixtureGitHubScopes: (scopes: string[] | null, tokenKind?: typeof fixtureTokenKind) => void }).setFixtureGitHubScopes = (scopes, tokenKind) => {
  fixtureScopes = scopes;
  if (tokenKind) fixtureTokenKind = tokenKind;
  publishFixtureAccess();
};
let fixtureAuthenticated = new URLSearchParams(location.search).has('ftue') ? sessionStorage.getItem('ftue-auth') === 'true' : !onboardingScenario;
let fixtureStarted = false;
const polishScenario = new URLSearchParams(location.search).has('polish');
let statusFailures = polishScenario ? 3 : 0;
const date = '2026-10-22T15:30:00Z';
const titles = [
  'Introduce a bounded command queue',
  'Route worker commands through the queue',
  'Enable adaptive batching for worker dispatch',
];
const members: ReviewMember[] = titles.map((title, i) => ({
  number: 120 + i,
  repo: 'klang/engine',
  headRepo: 'klang/engine',
  baseRepo: 'klang/engine',
  url: `https://github.com/klang/engine/pull/${120 + i}`,
  title,
  description: 'Keep command processing responsive under load.',
  author: 'maya',
  role: 'review-requested',
  baseBranch: i ? `queue-${i - 1}` : 'main',
  headBranch: `queue-${i}`,
  baseSha: `base-${i}`,
  headSha: `head-${i}`,
  merged: false,
  state: 'open',
  createdAt: date,
  updatedAt: date,
  labels: [],
  mergeable: true,
  isDraft: false,
  commitCount: 3,
  requestedReviewers: ['oddur'],
  requestedTeams: [],
  mergeableState: 'clean',
  autoMerge: null,
  milestone: null,
}));
const subject = groupSubjects(members)[0];
const prefix = memberPrefix(members[1]);
const review: ReviewGuide = {
  ...example,
  reviewId: 'workbench-review',
  snapshot: snapshot(subject),
  prTitle: 'Keep command processing responsive under load',
  summary:
    'This stack introduces a bounded command queue, moves worker dispatch onto it, and adapts batch sizes to current load. Together, these changes prevent a busy producer from monopolizing the worker while preserving command order.',
  riskLevel: 'medium',
  riskRationale:
    'Review the backpressure path and command ordering across worker handoffs. Cancellation must release the queue slot even when a batch is only partially processed.',
  changedFiles: [{ filename: prefix + 'src/command-queue.ts', status: 'modified', additions: 6, deletions: 1 }],
  totalFilesChanged: 12,
  totalLinesChanged: 386,
  slides: [
    {
      ...slide,
      title: 'Bound work before it reaches the worker',
      narrative:
        'The queue puts an explicit limit on pending commands. Producers wait when the queue is full, so a traffic spike cannot grow memory without bound.\n\n**Ordering remains local to each worker.** The dispatcher drains a batch before accepting the next one. Cancellation releases pending slots and lets the next producer continue.',
      diffHunks: slide.diffHunks.map((h) => ({
        ...h,
        filePath: prefix + 'src/command-queue.ts',
        ...COMMAND_QUEUE_HUNK,
      })),
      affectedFiles: [prefix + 'src/command-queue.ts'],
      fileSummaries: [
        {
          filePath: prefix + 'src/command-queue.ts',
          summary: 'Limits pending commands and releases queue slots when work finishes or fails.',
        },
      ],
      inlineExplanations: [
        {
          filePath: prefix + 'src/command-queue.ts',
          line: 4,
          side: 'RIGHT',
          code: 'return await worker.run(command);',
          text: 'Awaiting dispatch inside `try` keeps the slot occupied until work finishes. Returning the promise directly would run `finally` before that work completes.',
        },
      ],
      explainer: { ...explainer },
      reviewChecks: [{
        text: 'Does cancellation release the slot before the next producer waits?',
        ...(new URLSearchParams(location.search).has('linked-check') ? { filePath: prefix + 'src/command-queue.ts', startLine: 6 } : {}),
      }],
    },
    {
      ...slide,
      id: 'slide-2',
      slideNumber: 2,
      title: 'Adapt batches without changing order',
      narrative: 'The scheduler adjusts batch size using the previous dispatch latency.',
    },
    {
      ...slide,
      id: 'slide-3',
      slideNumber: 3,
      title: 'Verify cancellation and recovery',
      slideType: 'test',
      narrative: 'Tests cover queue capacity, worker failures, and cancellation.',
    },
  ],
};
// Code excerpts in a narrative (lib/explanation-excerpts.ts), with `?excerpts`: two resolve against the first topic's
// hunk (one clamped to it), one names lines no hunk holds and shows nothing. Opt-in: other suites read the first diff.
if (new URLSearchParams(location.search).has('excerpts')) {
  const path = prefix + 'src/command-queue.ts';
  review.slides[0] = {
    ...review.slides[0],
    narrative: [
      'The queue puts an explicit limit on pending commands. Producers wait for a slot before they run, so a traffic spike cannot grow memory without bound.',
      '```excerpt\n' + path + ':1-3\n```',
      '**Ordering remains local to each worker.** The dispatcher drains a batch before accepting the next one. The slot is released in `finally`, so a failed or cancelled command lets the next producer continue.',
      '```excerpt\n' + path + ':5-40\n```',
      '```excerpt\n' + path + ':90-96\n```',
      'Callers see the same result as before: `dispatch` still returns what the worker returns.',
    ].join('\n\n'),
  };
}
// Explanation diagrams (tests/explanation-diagrams-browser.ts), with `?explanation-diagrams`.
const diagramScenario = new URLSearchParams(location.search).has('explanation-diagrams');
if (diagramScenario) Object.assign(review, withDiagramFixtures(review, prefix));
// Schema diff for Postgres migrations (tests/schema-diff-browser.ts), with `?schema-diff`.
const schemaScenario = new URLSearchParams(location.search).has('schema-diff');
if (schemaScenario) Object.assign(review, withSchemaFixture(review, prefix));
// The dependency graph (tests/dependency-graph-browser.ts), with `?dependency-graph`: the explanation is one PR's.
const dependencyScenario = new URLSearchParams(location.search).has('dependency-graph');
const dependencyHubs = new URLSearchParams(location.search).get('dependency-graph') === 'hubs';
if (dependencyScenario) Object.assign(review, withDependencyFixture(members[0]));
if (new URLSearchParams(location.search).has('markdown-explanation')) {
  const path = prefix + 'docs/retry.md';
  review.changedFiles = [{ filename: path, status: 'modified', additions: 2, deletions: 2 }];
  review.slides = [{ ...review.slides[0], title: 'Clarify retry limits', narrative: 'Requests retry five times. The warning now describes when to stop.', affectedFiles: [path],
    fileSummaries: [{ filePath: path, summary: 'Clarifies retry limits and the final warning.' }],
    inlineExplanations: [{ filePath: path, side: 'RIGHT', line: 22, code: 'Retry five times.', text: 'The limit includes the first attempt; it permits four retries.' }],
    diffHunks: [
      { filePath: path, language: 'markdown', renderedHtml: '', hunkHeader: '@@ -10,13 +10,13 @@', content: ' # Retry guide\n \n Saved context near the start.\n \n More saved context.\n \n Keep the request ID.\n \n Unchanged setup.\n \n ## Retry policy\n \n-Retry three times.\n+Retry five times.' },
      { filePath: path, language: 'markdown', renderedHtml: '', hunkHeader: '@@ -80,1 +82,1 @@', content: '-Old warning.\n+Stop after the final attempt.' },
    ], reviewChecks: [], explainer: undefined, explainerIdea: undefined, mermaidDiagram: undefined, d2Diagram: undefined,
  }];
}
// Explanation diff parity (#157 parity, tests/explanation-parity-browser.ts): the first topic shows two of the four
// hunks of the syntax-scope fixture's src/scope.ts, which Changes shows whole with `?syntax-scope`.
const parityScenario = new URLSearchParams(location.search).has('explanation-parity');
if (parityScenario) {
  const path = prefix + 'src/scope.ts';
  const patch = syntaxScopeFiles.find((file) => file.path === 'src/scope.ts')?.patch ?? '';
  const hunks = patch.split(/\n(?=@@)/).map((hunk) => {
    const [header, ...body] = hunk.split('\n');
    return { filePath: path, language: 'typescript', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
  });
  const flush = scopeAfter.indexOf('    total += 30 * 2;') + 1;
  review.changedFiles = [{ filename: path, status: 'modified', additions: 4, deletions: 4 }];
  review.slides[0] = {
    ...review.slides[0],
    title: 'Trim names and double the flush step',
    narrative: 'Paths now trim each name before joining it. The bridge doubles one step of its flush total.',
    affectedFiles: [path],
    fileSummaries: [{ filePath: path, summary: 'Trims names before joining paths and doubles one flush step.' }],
    inlineExplanations: [
      {
        filePath: path,
        line: flush,
        side: 'RIGHT',
        code: '    total += 30 * 2;',
        text: 'Doubling only the 30th step changes the total by 30; every other step is unchanged.',
      },
    ],
    diffHunks: [hunks[0], hunks[1]],
    reviewChecks: [],
    explainer: undefined,
    explainerIdea: undefined,
    mermaidDiagram: undefined,
    d2Diagram: undefined,
  };  // Reduce noise (tests/explanation-parity-browser.ts): the third hunk was left out, and the overview opens it in Changes.
  review.noiseReduction = {
    level: 'conservative',
    leftOut: [{ filePath: path, ...changedRange(hunks[2]), reason: 'import only', source: 'rules' }],
  };
  // The second topic's reading order goes scope.ts, imports.ts, then back to scope.ts: two blocks of scope.ts.
  const importsPath = prefix + 'src/imports.ts';
  const imports = (syntaxScopeFiles.find((file) => file.path === 'src/imports.ts')?.patch ?? '').split(/\n(?=@@)/).map((hunk) => {
    const [header, ...body] = hunk.split('\n');
    return { filePath: importsPath, language: 'typescript', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
  });
  review.changedFiles.push({ filename: importsPath, status: 'modified', additions: 1, deletions: 1 });
  review.slides[1] = {
    ...review.slides[1],
    title: 'Read the flush, then its import, then the paths',
    narrative: 'The flush step comes first, then the import it relies on, then the path helpers in the same file.',
    affectedFiles: [path, importsPath],
    fileSummaries: [{ filePath: path, summary: 'Doubles one flush step and trims names.' }],
    inlineExplanations: [],
    diffHunks: [hunks[2], imports[0], hunks[0], hunks[3]],
    // A jump into the second scope.ts block: the added line of its last hunk.
    reviewChecks: [{ text: 'Does the last change keep the total?', filePath: path, startLine: addedLine(hunks[3]) }],
    explainer: undefined,
    explainerIdea: undefined,
    mermaidDiagram: undefined,
    d2Diagram: undefined,
  };
  (window as unknown as { parityJumpLine: number }).parityJumpLine = addedLine(hunks[3]);
  // The third topic lists two overlapping windows of scope.ts's first hunk around imports.ts: one block of scope.ts.
  review.slides[2] = {
    ...review.slides[2],
    title: 'Read the path change twice over',
    narrative: 'The same path change, listed in two overlapping parts.',
    affectedFiles: [path, importsPath],
    fileSummaries: [],
    inlineExplanations: [],
    diffHunks: [hunks[0], imports[0], withoutTopContext(hunks[0], 2)],
    reviewChecks: [],
    explainer: undefined,
    explainerIdea: undefined,
    mermaidDiagram: undefined,
    d2Diagram: undefined,
  };
  // Focused sections (#563): scope.ts as one hunk of the whole file, sliced. The fourth topic shows the resolvePaths
  // change and the test change, listed apart around imports.ts; the fifth shows the flush change, moved from another
  // file unchanged; the migrate change is in no section, listed as code outside the explanation.
  const whole = wholeFileHunk(path, patch, scopeAfter);
  const rows = whole.content.split('\n');
  const changeAt = (first: string, count: number) => {
    const start = rows.indexOf(first);
    if (start < 0) throw Error(`No row ${first}`);
    return [{ start, end: start + count - 1 }];
  };
  const paths = changeAt('-    result.push(join(root, name));', 2);
  const test = changeAt("-    expect(resolvePaths('/r', ['a'])).toEqual(['/r/a']);", 2);
  const flushSlice = changeAt('-    total += 30;', 2);
  const migrate = changeAt('-  version = version + 120;', 3);
  const lineOf = (index: number, side: 'old' | 'new') => {
    let old = 1,
      now = 1;
    for (let i = 0; i < index; i++) {
      if (rows[i][0] !== '+') old++;
      if (rows[i][0] !== '-') now++;
    }
    return side === 'old' ? old : now;
  };
  const sliceOf = (ranges: { start: number; end: number }[], label: string) => ({
    ...whole,
    lineRanges: ranges,
    sliceId: `scope:${label}`,
    label,
  });
  const removed = lineOf(migrate[0].start, 'old');
  const added = lineOf(migrate[0].end, 'new');
  review.focusedSections = {
    outside: [
      {
        filePath: path,
        id: 'scope:migrate',
        label: 'function migrate',
        oldLines: [{ start: removed, end: removed + 1 }],
        newLines: [{ start: added - 1, end: added }],
        additions: 1,
        deletions: 1,
      },
    ],
  };
  (window as unknown as { parityRanges: unknown }).parityRanges = {
    shown: [
      [lineOf(paths[0].start, 'old'), lineOf(paths[0].end, 'new')],
      [lineOf(test[0].start, 'old'), lineOf(test[0].end, 'new')],
    ],
    migrate: [removed, added],
  };
  review.slides[3] = {
    ...review.slides[2],
    id: 'slide-4',
    slideNumber: 4,
    title: 'Trim names, and test it',
    narrative: 'Only the path change and its test, from the sliced file.',
    affectedFiles: [path, importsPath],
    diffHunks: [sliceOf(paths, 'function resolvePaths'), imports[0], sliceOf(test, "describe('resolvePaths')")],
  };
  review.slides[4] = {
    ...review.slides[2],
    id: 'slide-5',
    slideNumber: 5,
    title: 'Double the flush step',
    narrative: 'The flush method, moved here unchanged.',
    affectedFiles: [path],
    diffHunks: [
      {
        ...sliceOf(flushSlice, 'method flush (class StoreBridge)'),
        movedFrom: { filePath: prefix + 'src/legacy-scope.ts', startLine: 10, endLine: 40, body: 'identical' as const },
      },
    ],
  };
}
// Symbol notes (lib/symbol-notes.ts, tests/explanation-parity-browser.ts): with `?symbol-notes`, the explanation has
// a note on resolvePaths, which its sections and Changes show right above the function, and a skipped flush method,
// which shows none. As saved: no model call.
const symbolNotesScenario = parityScenario && new URLSearchParams(location.search).has('symbol-notes');
if (symbolNotesScenario) {
  const path = prefix + 'src/scope.ts';
  const at = (line: string) => scopeAfter.indexOf(line) + 1;
  const resolveStart = at('export function resolvePaths(root: string, names: string[]): string[] {');
  const flushStart = at('  flush(): number {');
  review.symbolNotes = [
    {
      key: 'fixture-resolve-paths',
      filePath: path,
      kind: 'function',
      name: 'resolvePaths',
      change: 'modified',
      side: 'after',
      start: resolveStart,
      end: resolveStart + 8,
      does: 'Joins each name onto `root` and returns the paths sorted.',
      changed: 'Trims each name before joining it.',
    },
    { key: 'fixture-flush', filePath: path, kind: 'method', name: 'StoreBridge.flush', change: 'modified', side: 'after', start: flushStart, end: flushStart + 63 },
  ];
}
// Section symbols (components/SectionSymbols.tsx): with `?explanation-symbols`, the first parity topic also adds a file
// of many definitions and deletes a file, so its line under the prose names added, modified and removed symbols, and
// folds the rest behind "+N more". Both parse from their patches, as an added or deleted file's diff does.
if (parityScenario && new URLSearchParams(location.search).has('explanation-symbols')) {
  const busPath = prefix + 'src/command-bus.ts';
  const bus = [
    'export class CommandBus {',
    '  private handlers = new Map<string, () => void>();',
    '  register(name: string, handler: () => void) {',
    '    this.handlers.set(name, handler);',
    '  }',
    '  dispatch(name: string) {',
    '    this.handlers.get(name)?.();',
    '  }',
    '}',
    ...['createBus', 'drainQueue', 'retryCommand', 'cancelCommand', 'pauseWorker', 'resumeWorker', 'measureLatency', 'adjustBatch', 'flushPending'].flatMap(
      (name) => ['', `export function ${name}(): number {`, '  return 0;', '}']
    ),
  ];
  const legacyPath = prefix + 'src/legacy-dispatch.ts';
  const legacy = ['export function runDirect(command: string) {', '  return command;', '}'];
  (review.changedFiles ??= []).push(
    { filename: busPath, status: 'added', additions: bus.length, deletions: 0 },
    { filename: legacyPath, status: 'deleted', additions: 0, deletions: legacy.length }
  );
  review.slides[0] = {
    ...review.slides[0],
    affectedFiles: [...review.slides[0].affectedFiles, busPath, legacyPath],
    diffHunks: [
      ...review.slides[0].diffHunks,
      { filePath: busPath, language: 'typescript', renderedHtml: '', hunkHeader: `@@ -0,0 +1,${bus.length} @@`, content: bus.map((line) => `+${line}`).join('\n') },
      { filePath: legacyPath, language: 'typescript', renderedHtml: '', hunkHeader: `@@ -1,${legacy.length} +0,0 @@`, content: legacy.map((line) => `-${line}`).join('\n') },
    ],
  };
}
/** One hunk of a whole file from its patch: the lines between the patch's hunks are context from the after text. */
function wholeFileHunk(filePath: string, patch: string, after: string[]) {
  const rows: string[] = [];
  let line = 1;
  for (const part of patch.split(/\n(?=@@)/)) {
    const [header, ...body] = part.split('\n');
    const start = Number(/\+(\d+)/.exec(header)?.[1] ?? 1);
    while (line < start) rows.push(` ${after[line++ - 1]}`);
    for (const row of body) {
      if (row === '') continue;
      rows.push(row);
      if (!row.startsWith('-')) line++;
    }
  }
  while (line <= after.length) rows.push(` ${after[line++ - 1]}`);
  const olds = rows.filter((row) => !row.startsWith('+')).length;
  return {
    filePath,
    language: 'typescript',
    renderedHtml: '',
    hunkHeader: `@@ -1,${olds} +1,${after.length} @@`,
    content: rows.join('\n'),
  };
}
/** The new line number of a saved hunk's first added line. */
function addedLine(hunk: { hunkHeader: string; content: string }) {
  let line = Number(/\+(\d+)/.exec(hunk.hunkHeader)?.[1] ?? 0);
  for (const row of hunk.content.split('\n')) {
    if (row.startsWith('+')) return line;
    if (!row.startsWith('-')) line++;
  }
  return line;
}
/** A saved hunk without its first `n` lines, which are context: it overlaps the hunk it came from. */
function withoutTopContext<T extends { hunkHeader: string; content: string }>(hunk: T, n: number): T {
  const rows = hunk.content.split('\n');
  if (rows.slice(0, n).some((row) => !row.startsWith(' '))) throw Error('Not context');
  const [, a, b, c, d, rest] = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@(.*)$/.exec(hunk.hunkHeader) ?? [];
  return {
    ...hunk,
    hunkHeader: `@@ -${Number(a) + n},${Number(b) - n} +${Number(c) + n},${Number(d) - n} @@${rest}`,
    content: rows.slice(n).join('\n'),
  };
}
// Quiet changes in a slide (#396, tests/noise-filter-browser.ts): the first topic shows every hunk of the noise
// fixture's src/noise/mixed.ts, which Changes shows with `?noise-filter`.
if (new URLSearchParams(location.search).has('noise-filter')) {
  const file = noiseFilterFiles.find((f) => f.path === NOISE_FILES.mixed);
  const path = prefix + NOISE_FILES.mixed;
  review.changedFiles = [{ filename: path, status: 'modified', additions: file?.additions ?? 0, deletions: file?.deletions ?? 0 }];
  review.slides[0] = {
    ...review.slides[0],
    title: 'Scale by three and cap below 100',
    narrative: 'Scaling triples values, and clamping caps them at 99. The rest of the file is reformatted.',
    affectedFiles: [path],
    fileSummaries: [],
    inlineExplanations: [],
    diffHunks: (file?.patch ?? '').split(/\n(?=@@)/).map((hunk) => {
      const [header, ...body] = hunk.split('\n');
      return { filePath: path, language: 'typescript', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
    }),
    reviewChecks: [],
    explainer: undefined,
    explainerIdea: undefined,
    mermaidDiagram: undefined,
    d2Diagram: undefined,
  };
  // The second topic shows imports.ts's two import hunks and not its code hunk: a topic's few hunks, whose old text
  // comes from the file, quiet the same import as Changes.
  const imports = noiseFilterFiles.find((f) => f.path === NOISE_FILES.imports);
  const importsPath = prefix + NOISE_FILES.imports;
  review.changedFiles.push({ filename: importsPath, status: 'modified', additions: imports?.additions ?? 0, deletions: imports?.deletions ?? 0 });
  review.slides[1] = {
    ...review.slides[0],
    id: 'slide-2',
    slideNumber: 2,
    title: 'Format sizes',
    narrative: 'Sizes are formatted with the units helper.',
    affectedFiles: [importsPath],
    diffHunks: (imports?.patch ?? '')
      .split(/\n(?=@@)/)
      .slice(0, 2)
      .map((hunk) => {
        const [header, ...body] = hunk.split('\n');
        return { filePath: importsPath, language: 'typescript', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
      }),
  };  // The third topic shows the lockfile with something to flag and the sorted Go imports: the same summary, chips and
  // bar as Changes.
  const third = [NOISE_FILES.riskyLockfile, NOISE_FILES.reorder].map((path) => ({ path: prefix + path, file: noiseFilterFiles.find((f) => f.path === path) }));
  for (const { path, file } of third) review.changedFiles.push({ filename: path, status: 'modified', additions: file?.additions ?? 0, deletions: file?.deletions ?? 0 });
  review.slides[2] = {
    ...review.slides[0],
    id: 'slide-3',
    slideNumber: 3,
    title: 'Take React from the mirror',
    narrative: 'React now comes from the mirror, and the Go imports are sorted.',
    affectedFiles: third.map(({ path }) => path),
    diffHunks: third.flatMap(({ path, file }) =>
      (file?.patch ?? '').split(/\n(?=@@)/).map((hunk) => {
        const [header, ...body] = hunk.split('\n');
        return { filePath: path, language: path.endsWith('.go') ? 'go' : 'json', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
      })
    ),
  };
}
// Moved symbols in a slide (#398, tests/moved-symbols-browser.ts): the first topic shows queue.ts whole and only the
// first two of store.ts's three hunks. The topic's file has the PR's revision key but some of its patch: moves are
// still read from the PR's whole patch, so the topic's notes are Changes' notes for the hunks it shows.
if (new URLSearchParams(location.search).has('moved-symbols')) {
  // And the moved blocks' two files whole (lib/moved-blocks.ts): their notes match Changes'.
  const topicPaths: string[] = [MOVE_FILES.queue, MOVE_FILES.store, BLOCK_FILES.report, BLOCK_FILES.summary];
  const files = movedSymbolsFiles.filter((file) => topicPaths.includes(file.path));
  review.changedFiles = files.map((file) => ({ filename: prefix + file.path, status: file.status, additions: file.additions, deletions: file.deletions }));
  review.slides[0] = {
    ...review.slides[0],
    title: 'Move queue flushing next to the queue',
    narrative: 'flushQueue moves from the store to the queue, weighting each job three times. formatEntry moves to the end of the store.',
    affectedFiles: files.map((file) => prefix + file.path),
    fileSummaries: [],
    inlineExplanations: [],
    diffHunks: files.flatMap((file) =>
      (file.patch ?? '')
        .split(/\n(?=@@)/)
        .slice(0, file.path === MOVE_FILES.store ? 2 : undefined)
        .map((hunk) => {
          const [header, ...body] = hunk.split('\n');
          return { filePath: prefix + file.path, language: 'typescript', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
        })
    ),
    reviewChecks: [],
    explainer: undefined,
    explainerIdea: undefined,
    mermaidDiagram: undefined,
    d2Diagram: undefined,
  };
}
// Breadcrumb navigation in a slide (tests/breadcrumb-nav-browser.ts): the first topic shows every hunk of three of the
// `?breadcrumb-nav` files, so the matrix's core checks run in a topic as in Changes.
if (new URLSearchParams(location.search).has('breadcrumb-nav')) {
  const files = breadcrumbNavFiles.filter((file) => NAV_TOPIC_FILES.includes(file.path));
  review.changedFiles = files.map((file) => ({ filename: prefix + file.path, status: file.status, additions: file.additions, deletions: file.deletions }));
  review.slides[0] = {
    ...review.slides[0],
    title: 'Schedule steps, show short scopes, outline the changes',
    narrative: 'The scheduler doubles each step. Short definitions show whole, and each file outlines what it changes.',
    affectedFiles: files.map((file) => prefix + file.path),
    fileSummaries: [],
    inlineExplanations: [],
    diffHunks: files.flatMap((file) =>
      (file.patch ?? '').split(/\n(?=@@)/).map((hunk) => {
        const [header, ...body] = hunk.split('\n');
        return { filePath: prefix + file.path, language: 'typescript', renderedHtml: '', hunkHeader: header, content: body.join('\n') };
      })
    ),
    reviewChecks: [],
    explainer: undefined,
    explainerIdea: undefined,
    mermaidDiagram: undefined,
    d2Diagram: undefined,
  };
}
// Review Studio explanations (tests/explanation-parity-browser.ts), with `?explanation-studio` on the parity scenario:
// the first topic marks two defined terms and one the explanation does not define, which reads as plain text.
if (parityScenario && new URLSearchParams(location.search).has('explanation-studio')) {
  // Provenance: the revisions, model and time the explanation saved.
  review.headSha = '1f3a9c2d4e5b6a7980f1e2d3c4b5a69788796a5b';
  review.baseSha = '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d';
  review.generatedWith = { provider: 'claude', model: 'claude-opus-5-5' };
  review.generatedAt = '2026-11-19T15:30:00.000Z';
  review.terms = {
    'path-name': { name: 'Path name', text: 'One segment that resolvePaths joins onto the root, as the caller passed it.', sectionId: 'slide-1' },
    'flush-total': { name: 'Flush total', text: 'The sum StoreBridge.flush returns after adding each step.', sectionId: 'slide-2' },
  };
  review.slides[0] = {
    ...review.slides[0],
    narrative:
      'Paths now trim each [[path-name|name]] before joining it. The bridge doubles one step of its [[flush-total]].\n\nA [[missing-term]] the explanation does not define reads as plain text.',
    // Optional depth, collapsed: an excerpt in it renders through the shared diff, as in the narrative.
    details: [
      '- Only the 30th step doubles; the [[flush-total]] grows by 30.',
      `\`\`\`excerpt\n${prefix}src/scope.ts:${scopeAfter.indexOf('    total += 30 * 2;') + 1}\n\`\`\``,
      '- An excerpt outside the section shows nothing:',
      '```excerpt\n' + prefix + 'src/scope.ts:900\n```',
    ].join('\n\n'),
  };
  // The optional cross-check marked a claim it could not confirm (lib/narrative-review.ts).
  review.slides[1] = {
    ...review.slides[1],
    narrative: `${review.slides[1].narrative} [Unconfirmed](#gnosis-check:0)`,
    narrativeChecks: [{ note: 'The import does not change the flush order.' }],
  };
}
// One section (lib/explanation-shape.ts, tests/explanation-parity-browser.ts): with `?single-section`, the explanation
// is the first topic alone, so the reader shows no separate Change overview, whatever its shape.
if (new URLSearchParams(location.search).has('single-section')) review.slides = [review.slides[0]];
// Shapes (lib/explanation-shape.ts), with `?shape=`: detected with reasons, set by the reader, detected General, or
// saved by #691 ("small-fix", read as bugfix). Without it the explanation predates shapes and shows no shape line.
const shapeScenario = new URLSearchParams(location.search).get('shape');
if (shapeScenario === 'detected')
  Object.assign(review, {
    shape: 'bugfix',
    shapeExtras: ['concurrency'],
    shapeReasons: {
      bugfix: 'resolvePaths joined untrimmed names, so " a" made a wrong path; it now trims each name first.',
      concurrency: 'StoreBridge.flush now runs its steps under the queue lock.',
    },
    shapeConfidence: { bugfix: 'high', concurrency: 'high' },
    shapeSource: 'detected',
  });
if (shapeScenario === 'user') Object.assign(review, { shape: 'bugfix', shapeExtras: [], shapeReasons: {}, shapeConfidence: {}, shapeSource: 'user' });
if (shapeScenario === 'general') Object.assign(review, { shapeExtras: [], shapeReasons: {}, shapeConfidence: {}, shapeSource: 'detected' });
if (shapeScenario === 'earlier') review.shape = 'small-fix';
// The Brief (lib/explanation-brief.ts, tests/explanation-tab-browser.ts), section 0 in place of the Change overview, with
// `?brief`: a saved Brief; `?brief=unavailable`: the reason there is none; `?brief=single`: a Brief saved on a
// one-section explanation, which shows none; `&brief-setting=off`: "Write a Brief" off. Without `?brief`, the
// explanation was saved before the Brief. Write Brief saves `fixtureBrief()` (below).
const briefScenario = new URLSearchParams(location.search).get('brief');
let briefWritten = false;
if (briefScenario === '') review.brief = fixtureBrief();
if (briefScenario === 'unavailable') review.briefUnavailable = 'The Brief failed its checks: The Brief has 812 words; it must have 150–700.';
if (briefScenario === 'single') Object.assign(review, { slides: [review.slides[0]], brief: fixtureBrief() });
// "Can't tell" (lib/explanation-cant-tell.ts), with `&cant-tell`: research timed out, left one open question, and the
// grounding check removed claims from section 2. The timeout is the one item: the open question is in Open points and
// the removals in the verification line. `&cant-tell=removals` finishes research: no item, so no line. Without it the
// explanation has no items, and shows no line.
const cantTellScenario = new URLSearchParams(location.search).get('cant-tell');
if (cantTellScenario !== null) {
  review.openPoints = ['Does any caller rely on the old queue limit?'];
  review.verification = {
    context: { definitions: true },
    grounding: { checked: 3, grounded: 2, rewritten: 0, removed: 2, ungrounded: 2 },
    research: true,
    researchRun:
      cantTellScenario === 'removals'
        ? { topics: 2, planned: 2, lookups: 3, kept: 2, dropped: 0, downgraded: 0 }
        : { topics: 0, planned: 2, lookups: 0, kept: 0, dropped: 0, downgraded: 0, skipped: 'timeout' },
  };
  if (review.slides[1]) review.slides[1].groundingRemoved = 2;
}
// Code-class tags (lib/hunk-tags.ts), with `?hunk-tags`: the explanation tags some hunks it shows. With the parity
// fixture, src/scope.ts's first hunk is Security, its second API and section 4's test slice Tests
// (tests/pr-changes-browser.ts); else the first two
// sections' first hunks are Concurrency (tests/explanation-tab-browser.ts), for the count line's two jumps.
const hunkTagsScenario = new URLSearchParams(location.search).has('hunk-tags');
if (hunkTagsScenario) {
  const tag = (section: number, hunk: number, value: HunkTag) => {
    const slide = review.slides.at(section);
    const entry = slide?.diffHunks.at(hunk);
    if (slide && entry) slide.hunkTags = { ...slide.hunkTags, [hunkTagKey(entry)]: { tag: value, source: 'explanation' } };
  };
  if (parityScenario) {
    tag(0, 0, 'security');
    tag(0, 1, 'api');
    // Section 4's test slice, whose hunk header is also the gap over the changes the section leaves out.
    tag(3, 2, 'tests');
  } else {
    tag(0, 0, 'concurrency');
    tag(1, 0, 'concurrency');
  }
}
const history: ReviewHistoryEntry[] = [
  {
    id: 'workbench-review',
    prTitle: review.prTitle,
    prUrl: subject.members[0].url,
    author: 'maya',
    savedAt: date,
    riskLevel: 'medium',
    status: 'completed',
    snapshot: review.snapshot,
    summary: review.summary,
  },
];
// Changes reads the explanation for its symbol notes, and for its code-class tags.
if (symbolNotesScenario) history[0].symbolNotes = true;
if (hunkTagsScenario) history[0].hunkTags = true;
// A shape the reader set is among the explanation's options, so Regenerate restores it.
if (shapeScenario === 'user') history[0].explanationOptions = { ...DEFAULT_EXPLANATION_PREFERENCES, fileOverrides: {}, shape: 'bugfix' };
// ?regenerate-versions (tests/explanation-options-browser.ts): an explanation written as a Bugfix with Sonnet 5.5, whose
// "Regenerate with different settings…" writes a new version beside it (startReview below).
const regenerateVersions = new URLSearchParams(location.search).has('regenerate-versions');
if (regenerateVersions) {
  Object.assign(review, { shape: 'bugfix', shapeExtras: [], shapeReasons: {}, shapeConfidence: {}, shapeSource: 'user' });
  history[0].explanationOptions = { ...DEFAULT_EXPLANATION_PREFERENCES, fileOverrides: {}, shape: 'bugfix', provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
}
const otherTitles = [
  'Fix reconnect handling after transport shutdown',
  'Reduce allocations in snapshot serialization',
  'Add trace context to scheduled jobs',
  'Document worker lifecycle guarantees',
  'Handle empty batches in the scheduler',
  'Remove obsolete feature flags',
];
const items: QueueItem[] = [
  {
    subject,
    attention: 'requested',
    review: history[0],
    briefing: {
      key: 'fixture',
      status: 'ready',
      summary: review.summary,
      systems: ['Command dispatch', 'Worker lifecycle', 'Backpressure'],
      priorities: [
        'Cancellation must release queue capacity.',
        'Commands must preserve order within each worker.',
        'Batch size must stay within latency and capacity limits.',
      ],
      updatedAt: date,
    },
  },
  ...otherTitles.map((title, i) => ({
    subject: groupSubjects([
      {
        ...members[0],
        number: 150 + i,
        url: `https://github.com/klang/engine/pull/${150 + i}`,
        title,
        headBranch: i === 0 && new URLSearchParams(location.search).has('entity-badges') ? 'feature/streaming-worker-command-queue/cancellation-aware-backpressure' : `fix-${i}`,
        author: ['lena', 'sam', 'owen'][i % 3],
      },
    ])[0],
    attention: i < 2 ? ('updated' as const) : i < 4 ? ('requested' as const) : ('other' as const),
    briefing: {
      key: `other-${i}`,
      status: 'ready' as const,
      summary: [
        'Preserve pending messages when the transport reconnects.',
        'Reuse scratch buffers across serialization passes.',
        'Carry trace context across asynchronous job boundaries.',
      ][i % 3],
      updatedAt: date,
    },
  })),
];
if (new URLSearchParams(location.search).has('stacks')) {
  for (const [index, attention] of [
    [1, 'updated'],
    [2, 'other'],
  ] as const) {
    const parent = items[index].subject.members[0];
    items[index].subject = groupSubjects([
      parent,
      {
        ...parent,
        number: parent.number + 100,
        url: parent.url + '0',
        headBranch: parent.headBranch + '-child',
        baseBranch: parent.headBranch,
      },
    ])[0];
    items[index].attention = attention;
  }
}
// ?queue-layout: varied, recent PRs and a four-PR stack for reviewing the queue row layout (tests/fixtures/queue-layout.ts).
const queueLayoutScenario = new URLSearchParams(location.search).has('queue-layout');
if (queueLayoutScenario) items.push(...queueLayoutItems(members[0]));
if (new URLSearchParams(location.search).has('pr-summary')) {
  const pr = items[1].subject.members[0];
  pr.description = `## Preserve queued messages across reconnects

Messages waiting for a connection now stay in the **outbox** until the replacement transport is ready. The old transport can close without losing work.

![Reconnect flow](${location.origin}/tests/fixtures/pr-description.svg)

### Verification

- [x] Disconnect while messages are queued
- [ ] Exercise a slow reconnect

| Before | After |
| --- | --- |
| Pending messages are dropped | Pending messages are replayed in order |

\`\`\`ts
await transport.reconnect();
await outbox.flush();
\`\`\`

\`\`\`mermaid
flowchart LR
  A[Queued messages] --> B[Outbox]
  B --> C[New transport]
\`\`\`

<details><summary>Implementation notes</summary>

The outbox owns the pending messages, so replacing the socket does not clear them.

<img src="${location.origin}/tests/fixtures/pr-description.svg" width="360" alt="HTML reconnect screenshot" onerror="window.unsafeDescription = true">

</details>

[Source](src/outbox.ts) · ![Relative image](docs/reconnect.png)

![Private attachment](https://github.com/user-attachments/assets/01234567-89ab-cdef-0123-456789abcdef)

<script>window.unsafeDescription = true</script><iframe src="https://example.com"></iframe>
<a href="javascript:alert(1)">Unsafe link</a>
`;
  pr.assignees = ['lena'];
  pr.labels = ['bug'];
  pr.labelDetails = [{ name: 'bug', color: 'd73a4a' }];
  items[1].briefing = undefined;
  items[2].subject.members[0].description = '';
}
// ?pr-summary&mermaid-large: a wide and a tall graph, shaped like a module split's before and after.
if (new URLSearchParams(location.search).has('mermaid-large')) {
  items[1].subject.members[0].description += `
## Before and after

Before:

\`\`\`mermaid
flowchart LR
  subgraph operation.rs
    errors --> runner --> participants --> requests[requests: Write, PinnedWrite, write_pinned]
  end
  record[workbench/record.rs]
  subgraph workbench.rs
    bench --> handles[handles: Mut Ref Hold Parked Reopen]
    handles --> incarnation[Incarnation]
    group[group save] --> many[many-handles] --> benchreq[bench requests] --> open[open path] --> incarnation
    into[IntoEntity] --> direct[direct reads]
  end
  requests -.->|BenchRequests::Handles| handles
  handles -.->|impl RecordTarget for Parked| requests
  incarnation -.->|impl RecordTarget for Incarnation| requests
  bench --> deadline[deadline.rs] --> manyrs[many.rs]
  record -->|IntoEntity| into
  manyrs -.->|Incarnation| incarnation
\`\`\`

After (a file uses only files below it in the picture):

\`\`\`mermaid
flowchart BT
  participants[participants.rs] --> operror[operation_error.rs]
  requests[requests.rs] --> participants
  selection[selection.rs]
  manyrs[many.rs] --> selection
  manyrs --> requests
  deadline[deadline.rs] --> incarnation[incarnation.rs: Incarnation, Pinned]
  runner[runner.rs] --> requests
  runner --> deadline
  observed[observed.rs] --> requests
  pinned[impl RecordTarget for P: Pinned] --> incarnation
  subgraph workbench/
    bench[bench.rs]
    groupsave[group_save.rs] --> bench
    takewait[take_wait.rs] --> bench
    directreads[direct_reads.rs] --> bench
    handles[handles.rs] --> groupsave
    handles --> takewait
    manyhandles[many_handles.rs] --> handles
    benchreq[bench_requests.rs] --> manyhandles
    anchor[anchor.rs] --> benchreq
    openrs[open.rs] --> benchreq
    record[record.rs] --> openrs
  end
  bench --> runner
  benchreq --> requests
  directreads --> pinned
\`\`\`
`;
}
if (new URLSearchParams(location.search).has('target-branch')) {
  items[0].subject.members[0].baseBranch = 'release/1.2';
  items[1].subject.members[0].baseBranch = 'release/2.1';
}
if (new URLSearchParams(location.search).has('labels')) {
  const stack = items[0].subject.members;
  stack[0].labels = ['bug', 'needs-review'];
  stack[0].labelDetails = [{ name: 'bug', color: 'd73a4a', description: 'Something is not working' }, { name: 'needs-review', color: 'fbca04' }];
  stack[1].labels = ['bug', 'performance', 'documentation'];
  stack[1].labelDetails = [{ name: 'bug', color: 'd73a4a' }, { name: 'performance', color: '0052cc' }, { name: 'documentation', color: '0075ca' }];
  stack[2].labels = ['legacy-label'];
  items[1].subject.members[0].labels = ['old-cache-label'];
  items[2].subject.members[0].labels = ['a-very-long-label-name-for-layout-validation'];
  items[2].subject.members[0].labelDetails = [{ name: 'a-very-long-label-name-for-layout-validation', color: 'ffffff' }];
  items[3].subject.members[0].labels = ['critical'];
  items[3].subject.members[0].labelDetails = [{ name: 'critical', color: '000000' }];
}
if (new URLSearchParams(location.search).has('mine')) {
  for (const item of items.slice(1)) {
    item.subject.members[0].role = 'watched';
    item.subject.members[0].requestedReviewers = [];
  }
  items[1].subject.members[0].assignees = ['oddur'];
  items[2].subject.members[0].author = 'oddur';
}
if (new URLSearchParams(location.search).has('filters')) {
  items[1].subject.members[0].isDraft = true;
  items[1].subject.members[0].labels = ['bug'];
  items[1].subject.members[0].createdAt = '2020-01-01T00:00:00Z';
  for (const item of items)
    for (const member of item.subject.members) {
      member.updatedAt = new Date().toISOString();
      if (member.createdAt !== '2020-01-01T00:00:00Z') member.createdAt = new Date().toISOString();
    }
}
if (polishScenario) {
  items[0].briefing = { key: 'paused', status: 'paused', pauseDetail: 'Daily briefing attempt limit reached. Resets at midnight.', updatedAt: date };
  // A long file followed by a different stack member exercises sticky attribution.
  const first = review.slides[0].diffHunks[0];
  first.content =
    ' // Preserve producer order.\n' +
    first.content +
    '\n' +
    Array.from({ length: 70 }, (_, i) => ` // Dispatch context ${i + 1}`).join('\n');
  review.slides[0].diffHunks.push({ ...first, filePath: memberPrefix(members[2]) + 'src/batch-scheduler.ts' });
  review.slides[1].title =
    'Adapt batches without changing order or allowing a busy producer to monopolize the worker during cancellation';
}
const briefingChipsScenario = new URLSearchParams(location.search).has('briefing-chips');
const repositoryBudgetScenario = new URLSearchParams(location.search).has('repository-budget');
const repositoryBudget = (resetsAt: string): import('../../lib/repository-settings').BriefingBudget => ({
  limit: 10, used: 3, remaining: 7, resetsAt, repositories: { 'klang/engine': { limit: 10, used: 2, remaining: 8, automatic: true } },
});
if (briefingChipsScenario) {
  // One entry per briefing state, so every chip has a count and the generating row shimmers.
  const limit = 'Overall daily automatic briefing limit reached. Resets at midnight. You can generate a briefing manually.';
  items[1].briefing = { key: 'chips-generating', status: 'generating', updatedAt: date };
  items[2].briefing = { key: 'chips-queued', status: 'queued', updatedAt: date };
  items[3].briefing = { key: 'chips-paused-1', status: 'paused', pauseReason: 'limit', pauseDetail: limit, updatedAt: date };
  items[4].briefing = { key: 'chips-paused-2', status: 'paused', pauseReason: 'limit', pauseDetail: limit, updatedAt: date };
  items[5].briefing = { key: 'chips-failed', status: 'failed', error: 'The model did not answer.', updatedAt: date };
}
if (new URLSearchParams(location.search).has('inactivity')) {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
  items[0].subject.members[0].updatedAt = daysAgo(150);
  items[0].subject.members[1].updatedAt = daysAgo(2);
  items[0].subject.members[2].updatedAt = daysAgo(150);
  items[1].subject.members[0].updatedAt = daysAgo(90);
  for (const item of items.slice(2)) for (const member of item.subject.members) member.updatedAt = daysAgo(2);
}
const predictionListeners = new Set<(state: ReturnType<typeof fixturePredictionState>) => void>();
function fixturePredictionState() {
  const limit = Math.floor((5000 * (prefs.preloadBudgetPercent ?? 6)) / 100);
  const off = prefs.predictNavigation === false;
  return { off, paused: off, battery: false, hot: false, light: false, amount: prefs.preloadAmount ?? 'normal',
    usage: { core: { spent: 42, limit }, graphql: { spent: 7, limit } } };
}
let prefs: Preferences = {
  checksView: sessionStorage.getItem('fixture-checks-view') === 'graph' ? 'graph' : 'list',
  ...(sessionStorage.getItem('fixture-predict-navigation') === 'false' ? { predictNavigation: false } : {}),
  ...(JSON.parse(sessionStorage.getItem('fixture-preloading') ?? '{}') as Partial<Preferences>),
  prInactivityDays: JSON.parse(sessionStorage.getItem('fixture-inactivity-days') ?? '30') as Preferences['prInactivityDays'],
  ...(new URLSearchParams(location.search).get('brief-setting') === 'off' ? { writeBrief: false } : {}),
  // Diff appearance survives a reload, as preferences.json does (tests/noise-filter-browser.ts).
  ...(sessionStorage.getItem('fixture-diff-appearance') ? { diffAppearance: JSON.parse(sessionStorage.getItem('fixture-diff-appearance') ?? '{}') as Preferences['diffAppearance'] } : {}),
  instructions: '',
  provider: 'claude',
  model: DEFAULT_CLAUDE_MODEL,
  thinking: true,
  smartImports: true,
  // The Changes tree's symbol rows (Beta) are on in the app; suites that drive the tree by its rows keep the plain tree,
  // and `?tree-symbols` (tests/tree-symbols-browser.ts) turns them on. Settings › Review's toggle survives a reload.
  treeSymbols: JSON.parse(sessionStorage.getItem('fixture-tree-symbols') ?? String(new URLSearchParams(location.search).has('tree-symbols'))) as boolean,
  reviewSuggestions: true,
  enableTools: false,
  enableWebResearch: false,
  proactiveMode: false,
  autoBriefings: !onboardingScenario,
  briefingDailyLimit: 10,
  watchedRepos: new URLSearchParams(location.search).has('ftue') ? [] : ['klang/engine'],
  codeTheme: 'github-light',
  diffHighlighter: (sessionStorage.getItem('fixture-diff-highlighter') || undefined) as Preferences['diffHighlighter'],
  codeFont: 'jetbrains-mono',
  claudePath: '',
  codexPath: '',
  notifications: false,
  diffLayout: 'unified',
  stackChangesMode: new URLSearchParams(location.search).has('stack-changes') ? undefined : 'by-pr', // Legacy suites explicitly inspect each PR's changes.
  includeAllFiles: true,
  reviewSignature: false,
  firstRunSeen: onboardingScenario ? sessionStorage.getItem('fixture-first-run-seen') === 'true' : true,
  // `?theme=dark` (scripts/capture-docs-screenshots.mjs) sets the theme preference; suites keep light.
  theme: fixtureTheme() ?? 'light',
  trayEnabled: false,
  maxPrsPerRepo: 10,
  parallelReview: true,
  analytics: false,
  proactiveReviewOverrides: true,
  proactiveProvider: 'claude',
  proactiveModel: DEFAULT_FAST_CLAUDE_MODEL,
  proactiveThinking: false,
  educationMode: true,
  claudeContext: false,
  guestMode: onboardingScenario && sessionStorage.getItem('fixture-guest-mode') === 'true',
  // `?team-requests`: team review requests are on, so the Overview lists them under "Your team".
  ...(new URLSearchParams(location.search).has('team-requests') ? { notificationSettings: { events: { 'team-review-requested': true } } } : {}),
};
// Reduce noise out of date (tests/explanation-options-browser.ts): the explanation followed the repository's
// Conservative level, which is now Aggressive.
// Public API changes (#397), as an explanation saves them: the first section's file says so in its header.
if (new URLSearchParams(location.search).has('public-api')) {
  review.publicApi = [
    {
      path: prefix + 'src/command-queue.ts',
      changes: [
        { change: 'changed', name: 'CommandQueue.enqueue()', kind: 'method', signature: 'enqueue(command: Command, signal?: AbortSignal): Promise<void>', previous: 'enqueue(command: Command): void' },
        { change: 'added', name: 'QueueFull', kind: 'class', signature: 'export class QueueFull extends Error' },
      ],
    },
  ];
}
if (new URLSearchParams(location.search).has('noise-outdated')) {
  review.noiseReduction = { level: 'conservative', defaultLevel: 'conservative', repository: members[0].repo, leftOut: [] };
  prefs.repositorySettings = { [members[0].repo]: { explanation: { ...DEFAULT_EXPLANATION_PREFERENCES, reduceNoise: 'aggressive' } } };
}
// Explanation style out of date (#480, tests/explanation-options-browser.ts): the explanation used the repository's
// Concise style, which is now In Depth. `?style-outdated=own`: Concise was chosen for this explanation alone, while the
// repository's style was Educational, so no style notice shows; its Reduce noise level is out of date instead, so the
// banner shows for that alone.
const styleScenario = new URLSearchParams(location.search).get('style-outdated');
if (styleScenario !== null) {
  const own = styleScenario === 'own';
  review.explanationOptions = { ...DEFAULT_EXPLANATION_PREFERENCES, fileOverrides: {}, style: 'concise' };
  review.styleDefault = { style: own ? 'educational' : 'concise', repository: members[0].repo };
  if (own) review.noiseReduction = { level: 'conservative', defaultLevel: 'conservative', repository: members[0].repo, leftOut: [] };
  prefs.repositorySettings = {
    [members[0].repo]: { explanation: { ...DEFAULT_EXPLANATION_PREFERENCES, style: 'in-depth', ...(own ? { reduceNoise: 'aggressive' as const } : {}) } },
  };
}
let activities: ActivityTask[] = [
  {
    id: 'exploration:ready',
    kind: 'exploration',
    title: 'Queue capacity, illustrated',
    detail: 'Bound work before it reaches the worker',
    reviewId: 'workbench-review',
    slideId: 'slide-1',
    model: 'gpt-6-astra',
    status: 'completed',
    updatedAt: date,
    canCancel: false,
    canRetry: false,
  },
  {
    id: 'review:running',
    kind: 'review',
    title: 'Improve worker recovery',
    detail: 'Writing sections',
    model: 'gpt-6-astra',
    status: 'running',
    progress: { completed: 4, total: 15 },
    updatedAt: date,
    canCancel: true,
    canRetry: false,
  },
  {
    id: 'exploration:running',
    kind: 'exploration',
    title: 'Explain cancellation',
    detail: 'Generating an interactive explanation',
    model: 'gpt-6-astra',
    status: 'running',
    updatedAt: date,
    canCancel: true,
    canRetry: false,
  },
  {
    id: 'briefing:queued',
    kind: 'briefing',
    title: 'Inspect scheduler changes',
    detail: 'Waiting to start',
    model: 'gpt-6-astra',
    status: 'queued',
    updatedAt: date,
    canCancel: true,
    canRetry: false,
  },
  {
    id: 'review:failed',
    kind: 'review',
    title: 'Review transport shutdown',
    detail: 'Provider rate limit. Retry when capacity is available.',
    model: 'gpt-6-astra',
    status: 'failed',
    updatedAt: date,
    canCancel: false,
    canRetry: true,
  },
  {
    id: 'review:ready',
    kind: 'review',
    title: review.prTitle,
    detail: 'Review ready',
    reviewId: 'workbench-review',
    model: 'gpt-6-astra',
    status: 'completed',
    updatedAt: date,
    canCancel: false,
    canRetry: false,
  },
];
if (onboardingScenario) activities = [];
// Notifications and deep links: tests dispatch `fixture-deep-link` (a target) and `fixture-notification` (a message).
const notificationScenario = new URLSearchParams(location.search).has('notifications');
const fixtureNotifications = window as unknown as {
  fixtureNotificationContext?: string;
  fixtureNotificationActions: string[];
  fixtureNotificationCalls: string[];
};
fixtureNotifications.fixtureNotificationActions = [];
fixtureNotifications.fixtureNotificationCalls = [];
let deepLinkSequence = 0;
const unreadScenario = new URLSearchParams(location.search).has('unread');
const fixtureReads: Partial<Record<string, PrReadState>> = unreadScenario ? (JSON.parse(sessionStorage.getItem('fixture-read-state') ?? 'null') as Partial<Record<string, PrReadState>> | null) ?? Object.fromEntries(items.flatMap(item => item.subject.members).map(member => {
  const versions = emptyReadVersions();
  const unread = member.number === 121 || member.number === 152 || (queueLayoutScenario && QUEUE_LAYOUT_UNREAD.includes(member.number)) ? ['commits' as const] : [];
  if (unread.length) versions.commits = 1;
  return [member.url, { url: member.url, headSha: member.headSha, versions, unread }];
})) : {};
const updateFixtureUnread = () => {
  for (const item of items) item.unreadUrls = item.subject.members.filter(member => fixtureReads[member.url]?.unread.length).map(member => member.url);
};
updateFixtureUnread();
window.addEventListener('fixture-new-commit', () => {
  const state = fixtureReads['https://github.com/klang/engine/pull/152'];
  if (!state) return;
  state.versions.commits++;
  state.headSha = 'head-new';
  state.unread = [...new Set([...state.unread, 'commits' as const])];
  for (const item of items) for (const member of item.subject.members) if (member.number === 152) member.headSha = state.headSha;
  updateFixtureUnread();
  window.dispatchEvent(new Event('fixture-pr-read-change'));
});
const fixtureOptimistic = new Set<(event: { url: string; discussion: unknown }) => void>();
Object.assign(window, {
  fixtureOptimistic: { emit: (url: string, discussion: unknown) => fixtureOptimistic.forEach((callback) => callback({ url, discussion })) },
});
let viewedSyncStatus: import('../../lib/viewed-sync').ViewedSyncStatus = { needsAccess: [] };
const viewedSyncListeners = new Set<(status: import('../../lib/viewed-sync').ViewedSyncStatus) => void>();
(window as unknown as { fixtureViewedSyncStatus: (status: import('../../lib/viewed-sync').ViewedSyncStatus) => void }).fixtureViewedSyncStatus = (status) => {
  viewedSyncStatus = status;
  viewedSyncListeners.forEach((listener) => listener(status));
};

const mocks = {
  getPrBadgePreview: (url:string) => {
    const item=items.find(item=>item.subject.members.some(member=>member.url===url));
    const member=item?.subject.members.find(member=>member.url===url);
    if(!member)return Promise.resolve(null);
    return Promise.resolve({...prBadgePreview(member,item?.subject,item?.briefing),signals:{url,headSha:member.headSha,checkedAt:Date.now(),comments:4,
      checks:{state:'success' as const,passed:129,skipped:1,total:130},readiness:{state:'OPEN',isDraft:false,mergeable:'MERGEABLE',mergeState:'CLEAN',reviewDecision:'APPROVED',baseBranch:member.baseBranch,baseSha:member.baseSha,behindBy:0,mergeQueue:false,queueState:null}}});
  },
  ...fileFilterMocks,
  linkScheme: 'gnosis',
  takeDeepLinks: () => Promise.resolve([]),
  // The detail is a target from a notification, or a whole delivery (`{ source, target }` or `{ source, error }`).
  onDeepLink: (callback: (item: import('../../src/deep-link-service').DeepLinkDelivery) => void) => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      const id = `fixture-${++deepLinkSequence}`;
      callback('source' in detail
        ? { id, ...detail } as import('../../src/deep-link-service').DeepLinkDelivery
        : { id, source: 'notification', target: detail as import('../../lib/deep-link').DeepLinkTarget });
    };
    window.addEventListener('fixture-deep-link', listener);
    return () => window.removeEventListener('fixture-deep-link', listener);
  },
  onNotification: (callback: (message: import('../../lib/notification-routing').NotificationMessage) => void) => {
    const listener = (event: Event) => callback((event as CustomEvent<import('../../lib/notification-routing').NotificationMessage>).detail);
    window.addEventListener('fixture-notification', listener);
    return () => window.removeEventListener('fixture-notification', listener);
  },
  notificationContext: (activeUrl?: string) => { fixtureNotifications.fixtureNotificationContext = activeUrl; },
  notificationAction: (kind: string, action: string) => { fixtureNotifications.fixtureNotificationActions.push(`${kind}:${action}`); },
  notificationIntroduce: (accept: boolean) => {
    fixtureNotifications.fixtureNotificationCalls.push(`introduce:${accept}`);
    prefs = { ...prefs, notifications: accept, notificationSettings: { ...prefs.notificationSettings, introduced: true } };
    return Promise.resolve(accept ? 'desktop' as const : 'none' as const);
  },
  sendTestNotification: () => {
    fixtureNotifications.fixtureNotificationCalls.push('test');
    return Promise.resolve(prefs.notifications ? 'desktop' as const : 'toast' as const);
  },
  pauseNotifications: (paused: import('../../lib/notification-settings').PauseChoice | boolean) => {
    fixtureNotifications.fixtureNotificationCalls.push(`pause:${paused}`);
    const choice = parsePauseRequest(paused);
    prefs = { ...prefs, notificationSettings: { ...prefs.notificationSettings, pausedUntil: choice ? pauseUntil(choice, Date.now()) : 0 } };
    return Promise.resolve(prefs.notificationSettings ?? {});
  },
  notificationQuickAction: (action: string, delivery: { url?: string }) => {
    fixtureNotifications.fixtureNotificationCalls.push(`quick:${action}:${delivery.url ?? ''}`);
    return Promise.resolve();
  },
  // Replies fail until a test sets `fixtureReplyOk`, so the draft and Retry path is visible.
  notificationReply: (reply: { kind: string; threadId?: string; sourceId?: string }, text: string) => {
    fixtureNotifications.fixtureNotificationCalls.push(`reply:${reply.threadId ?? reply.sourceId ?? ''}:${text}`);
    return (window as unknown as { fixtureReplyOk?: boolean }).fixtureReplyOk ? Promise.resolve() : Promise.reject(new Error('GitHub refused the reply.'));
  },
  notificationStatus: () => Promise.resolve({ supported: true, blocked: notificationScenario && new URLSearchParams(location.search).has('blocked') }),
  // Setup's notifications and menu bar steps, as on macOS 26: both System Settings panes exist.
  systemSettingsPanes: () => Promise.resolve({ notifications: true, menubar: true }),
  openSystemSettings: (pane: string) => {
    fixtureNotifications.fixtureNotificationCalls.push(`settings:${pane}`);
    return Promise.resolve(true);
  },
  showMenubarPanel: () => {
    fixtureNotifications.fixtureNotificationCalls.push('menubar-show');
    return Promise.resolve(prefs.trayEnabled ? 'shown' as const : 'off' as const);
  },
  // Only the Markdown suite installs `window.markdownFixture`; elsewhere a Markdown file's read fails as a read, never a throw.
  renderMarkdownReview: (request: import('../../lib/markdown-review').MarkdownReviewRequest) => {
    const render = (window as unknown as { markdownFixture?: (request: import('../../lib/markdown-review').MarkdownReviewRequest) => Promise<import('../../lib/markdown-review').MarkdownReview> }).markdownFixture;
    return render ? render(request) : Promise.reject(new Error('This fixture renders no Markdown.'));
  },
  // Only `?schema-diff` has migrations; elsewhere a read fails as a read, never a throw.
  schemaReport: (request: import('../../lib/schema-diff').SchemaReportRequest) =>
    schemaScenario ? Promise.resolve(schemaReportFor(request)) : Promise.reject(new Error('This fixture reads no schema.')),
  // Only `?dependency-graph` builds a graph; elsewhere a read fails as a read, never a throw.
  dependencyGraph: () =>
    // `?dependency-graph=hubs`: a large app's PR, with hubs and test files (the overview's own view).
    dependencyScenario ? Promise.resolve(dependencyHubs ? hubGraphFixture() : dependencyGraphFixture('', { legacy: true })) : Promise.reject(new Error('This fixture builds no dependency graph.')),
  getPreparedInventories: () => Promise.resolve({ changes: [], commits: [] }),
  getPrChanges: (url: string) => {
    const member=items.flatMap(i=>i.subject.members).find(m=>m.url===url)??members[0];
    return Promise.resolve({version:1 as const,url,metadata:member,comparisonBase:member.baseSha,fetchedAt:Date.now(),files: new URLSearchParams(location.search).has('markdown-review') ? markdownFiles : new URLSearchParams(location.search).has('file-filters') ? filterFixtureFiles(url) : [
      ...(schemaScenario ? schemaDiffFiles : []),
      ...(dependencyScenario ? dependencyFiles : []),
      ...(new URLSearchParams(location.search).has('diff-gaps') ? diffGapFiles : []),
      ...(new URLSearchParams(location.search).has('find-in-page') ? findFiles : []),
      ...(new URLSearchParams(location.search).has('stale-diff') ? staleDiffFiles : []),
      // klanggames/seed#35392: the PR changes two GitHub Actions workflows.
      ...(new URLSearchParams(location.search).has('workflow-files') && url.endsWith('/150') ? [
        {path:'.github/workflows/seed_job_seed-api-portal-tests.yaml',status:'modified' as const,additions:3,deletions:1,changeId:'workflow-portal-v1'},
        {path:'.github/workflows/seed_job_seed_api.yaml',status:'modified' as const,additions:2,deletions:2,changeId:'workflow-api-v1'},
      ] : []),
      ...(new URLSearchParams(location.search).has('syntax-scope') ? syntaxScopeFiles : []),
      ...(new URLSearchParams(location.search).has('syntax-lazy') ? syntaxLazyFiles : []),
      ...(new URLSearchParams(location.search).has('syntax-span') ? syntaxSpanFiles : []),
      ...(new URLSearchParams(location.search).has('syntax-large') ? syntaxLargeFiles() : []),
      ...(new URLSearchParams(location.search).has('breadcrumb-nav') ? breadcrumbNavFiles : []),
      ...(new URLSearchParams(location.search).has('noise-filter') ? noiseFilterFiles : []),
      ...(new URLSearchParams(location.search).has('moved-symbols') ? movedSymbolsFiles : []),
      ...(new URLSearchParams(location.search).has('tree-symbols') ? treeSymbolsFiles : []),
      ...(new URLSearchParams(location.search).has('symbol-links') ? symbolLinksFiles : []),
      ...(new URLSearchParams(location.search).has('public-api') ? publicApiFixtureFiles : []),
      ...(new URLSearchParams(location.search).has('moved-symbols-large') ? movedSymbolsLargeFiles() : []),
      // A file renamed into a long path, for the file header's left-collapsing path and its rename display.
      ...(new URLSearchParams(location.search).has('renamed-file') ? [{path:'src/transport/ECORuntime/Core/ECONemoConnector.cs',previousPath:'src/transport/Legacy/NemoConnector.cs',status:'renamed' as const,additions:1,deletions:1,changeId:'renamed-v1'}] : []),
      {path:'src/worker.ts',status:'modified' as const,additions:1,deletions:1,changeId:'worker-v1',patch:'@@ -33,7 +33,7 @@\n const value32 = 32;\n const value33 = 33;\n const value34 = 34;\n-const value35 = 35;\n+const value35 = 36;\n const value36 = 36;\n const value37 = 37;\n const value38 = 38;'},
      {path:'src/new.ts',status:'added' as const,additions:2,deletions:0,changeId:'new-v1'},
      {path:'src/old.ts',status:'deleted' as const,additions:0,deletions:2,changeId:'old-v1'},
      {path:'assets/flow.svg',status:'modified' as const,additions:1,deletions:1,changeId:'image-v1'},
      {path:'pnpm-lock.yaml',status:'modified' as const,additions:1,deletions:1,changeId:'lock-v1'},
    ]});
  },
  getPrCommits: async (url: string) => {
    const snapshot = await mocks.getPrChanges(url);
    const shared = {sha:'a'.repeat(40), message:'Introduce the queue boundary\n\nKeep pending commands ordered.', author:{name:'Maya',login:'maya'}, authoredAt:date, committedAt:date, committer:'Maya',parents:['0'.repeat(40)],url:'https://github.com/klang/engine/commit/'+ 'a'.repeat(40),verified:true};
    const unique = (url.endsWith('/120') ? 'b' : url.endsWith('/121') ? 'c' : 'd').repeat(40);
    return {version:1 as const,url,metadata:snapshot.metadata,fetchedAt:Date.now(),commits:[shared,{...shared,sha:unique,message:'Keep retry boundaries intact\n\nRetain pending work after transient failures.',author:{name:'Sam',login:'sam'},parents:[shared.sha]}, {...shared,sha:'e'.repeat(39)+url.slice(-1),message:'Merge worker scheduling updates',parents:[unique,'f'.repeat(40)]}]};
  },
  getCommitComparison: async (selection: import('../../lib/pr-commits').CommitSelection) => {
    const snapshot = await mocks.getPrChanges(selection.url), list = await mocks.getPrCommits(selection.url);
    const parent = selection.parentSha ?? list.commits.find(c=>c.sha===selection.firstSha)!.parents[0];
    return {...snapshot, comparison:selection,comparisonBase:parent,metadata:{...snapshot.metadata,baseSha:parent,headSha:selection.lastSha}};
  },
  getPrChangeFile: (request: import('../../lib/pr-changes').PrFileRequest) => {
    const gapFile = (schemaScenario ? schemaDiffContents(request.path) : undefined) ?? (dependencyScenario ? dependencyContents(request.path) : undefined) ?? diffGapContents(request.path) ?? findContents(request.path) ?? syntaxScopeContents(request.path) ?? syntaxLargeContents(request.path) ?? breadcrumbNavContents(request.path) ?? noiseFilterContents(request.path) ?? movedSymbolsContents(request.path) ?? movedSymbolsLargeContents(request.path) ?? treeSymbolsContents(request.path) ?? symbolLinksContents(request.path) ?? publicApiFixtureContents(request.path);
    if (gapFile) return Promise.resolve(gapFile);
    if (new URLSearchParams(location.search).has('markdown-review')) return Promise.resolve({ before: request.path.endsWith('/new.md') ? { kind: 'absent' as const } : { kind: 'text' as const, content: markdownBefore }, after: request.path.endsWith('/removed.md') ? { kind: 'absent' as const } : { kind: 'text' as const, content: markdownAfter } });
    if(request.path.endsWith('.svg')) {const image={kind:'image' as const,dataUrl:'data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="140"><rect width="300" height="140" fill="#5076b8"/><text x="30" y="75" fill="white">Queue flow</text></svg>')};return Promise.resolve({before:image,after:image});}
    const before=Array.from({length:90},(_,i)=>`const value${i} = ${i};`).join('\n');
    return Promise.resolve({before:request.path.endsWith('/new.ts')?{kind:'absent' as const}:{kind:'text' as const,content:before},after:request.path.endsWith('/old.ts')?{kind:'absent' as const}:{kind:'text' as const,content:before.replace('value35 = 35','value35 = 36')}});
  },
  // The after side alone, for context gaps (#299), from the fixture's own contents: suites that wrap
  // getPrChangeFile to count reads see none from here. Suites that replace the contents replace this as well when
  // they reveal gaps in their own files.
  getPrChangeFileAfter: (request: import('../../lib/pr-changes').PrFileRequest) => fixtureFileContents(request).then((value) => value.after),
  checkPrChanges: (url:string) => {const member=items.flatMap(i=>i.subject.members).find(m=>m.url===url)??members[0];return Promise.resolve({headSha:member.headSha,baseSha:member.baseSha});},
  onFileChatProgress: () => () => {},
  onChatTrace: () => () => {},
  askPrFile: () => Promise.resolve('The worker now advances to the next queued item. This changes the retry boundary.'),
  getGitHubProfile: (login:string) => Promise.resolve({login,name:'Morgan Developer',bio:'Building reliable command queues.',company:'Klang',location:'Berlin',type:'User'}),
  getQueueSignals: (requests: import('../../lib/queue-signals').QueueSignalRequest[]): Promise<import('../../lib/queue-signals').QueueSignals[]> => Promise.resolve(requests.map((request, i) => ({ ...request, checkedAt: Date.now(), readiness: {state:'OPEN',isDraft:false,mergeable:'MERGEABLE',mergeState:'CLEAN',reviewDecision:'APPROVED',baseBranch:items.flatMap(i=>i.subject.members).find(m=>m.url===request.url)?.baseBranch ?? 'main',baseSha:'base',behindBy:0,mergeQueue:false,queueState:null}, comments: i % 2 ? 0 : 4, checks: { state: 'success' as const, passed: 129, skipped: 1, total: 130 } }))),
  commandSearch: async (query:string, includeBots=false, recentIds:string[]=[]) => {
    const queue=await mocks.workbenchQueue();
    const docs=[...queueDocuments(queue),...reviewDocuments(review,history[0],queue)];
    docs.push(...threadDocuments(review.prUrl,await mocks.getReviewThreads(),docs));
    const subjects=queueSubjects(queue);
    const hits=(query?searchDocuments(docs,query,includeBots):docs.filter(d=>['pr','stack','view','repository'].includes(d.kind)||recentIds.includes(d.id)).sort((a,b)=>(recentIds.indexOf(a.id)<0?999:recentIds.indexOf(a.id))-(recentIds.indexOf(b.id)<0?999:recentIds.indexOf(b.id))).map(document=>searchHit(document)))
      .map(hit=>({...hit,document:{...hit.document,destination:hydrateDestination(hit.document,id=>subjects.get(id))}}));
    return {account:'oddur',hits,total:hits.length,ignoreBots:true,warnings:[]};
  },
  commandGitHubSearch: () => Promise.resolve([{number:999,title:'Remote queue improvement',url:'https://github.com/klang/engine/pull/999',repoOwner:'klang',repoName:'engine',author:'sam',updatedAt:date,isDraft:false,role:'watched' as const}]),
  listActivity: () => Promise.resolve(activities),
  clearFailedActivity: () => {
    activities = activities.filter((t) => t.status !== 'failed');
    return Promise.resolve();
  },
  activityAction: (id: string, action: ActivityAction) => {
    if (action === 'dismiss') activities = activities.filter((t) => t.id !== id);
    else
      activities = activities.map((t) =>
        t.id !== id
          ? t
          : {
              ...t,
              status: action === 'cancel' ? 'cancelled' : 'running',
              detail: action === 'cancel' ? 'Cancelled' : 'Preparing review',
              canCancel: action === 'retry',
              canRetry: action === 'cancel',
              progress: undefined,
            }
      );
    return Promise.resolve();
  },
  detectBinaryPath: (name: string) => Promise.resolve('/fixture/' + name),
  searchPullRequests: () => Promise.resolve([]),
  searchRepos: (query: string) => Promise.resolve([{ fullName: 'klang/engine', description: 'Game engine' }, { fullName: 'klang/tools', description: 'Developer tools' }].filter(repo => repo.fullName.includes(query))),
  getAuthState: () =>
    Promise.resolve({ authenticated: fixtureAuthenticated, login: fixtureAuthenticated ? 'oddur' : null, scopes: fixtureAuthenticated ? fixtureScopes : undefined, tokenKind: fixtureAuthenticated ? fixtureTokenKind : undefined }),
  onGitHubAccessChanged: (callback: (access: { login: string | null; scopes?: string[] | null }) => void) => {
    scopeListeners.add(callback);
    return () => void scopeListeners.delete(callback);
  },
  githubAuthOptions: () => Promise.resolve({ web: onboardingScenario }),
  beginGitHubSignIn: () => Promise.resolve({ id: 'fixture-auth', userCode: 'TEST-CODE', verificationUri: 'https://github.com/login/device', expiresAt: Date.now()+900000 }),
  completeGitHubSignIn: () => { fixtureAuthenticated = true; fixtureScopes = ['repo', 'read:org', 'workflow']; fixtureTokenKind = 'oauth'; return Promise.resolve('oddur'); },
  cancelGitHubSignIn: () => Promise.resolve(),
  cancelOAuth: () => Promise.resolve(),
  signOut: () => { fixtureAuthenticated = false; return Promise.resolve(); },
  startOAuth: () => {
    fixtureAuthenticated = true;
    fixtureScopes = ['repo', 'read:org', 'workflow'];
    fixtureTokenKind = 'oauth';
    sessionStorage.setItem('ftue-auth', 'true');
    return Promise.resolve();
  },
  // Fixture setups never come from saved data, so GitHub never replaces them.
  onExplanationSetupUpdate: () => () => undefined,
  getExplanationSetup: async (request:GenerateReviewRequest) => {
    const item=items.find(item=>request.subjectId?item.subject.id===request.subjectId:item.subject.members.some(m=>m.url===request.prUrl));
    const selected=request.standalone?item?.subject.members.filter(m=>m.url===request.prUrl):item?.subject.members;
    const targets=selected?.length?selected:[members[0]];
    const repository=request.prUrl.startsWith('local:')?request.prUrl.split('#')[0]:targets[0].repo;
    const saved=request.previousReviewId?history.find(entry=>entry.id===request.previousReviewId)?.explanationOptions:undefined;
    return {title:item?.subject.title??'Local changes',repository,restored:!!saved,...(request.previousReviewId===review.reviewId?{writtenShape:writtenShape(review)}:{}),options:normalizeExplanationOptions(saved??prefs.repositorySettings?.[repository]?.explanation),files:targets.flatMap(member=>['src/command-queue.ts','src/queue.test.ts','generated/schema.ts','CHANGELOG.md'].map(displayPath=>explanationFile({filename:(targets.length>1?memberPrefix(member):'')+displayPath,status:'modified',additions:4,deletions:1},displayPath,`#${member.number} ${member.title}`)))};
  },
  startReview: () => {
    fixtureStarted = true;
    return Promise.resolve({ reviewId: 'workbench-review', prUrl: review.prUrl, prTitle: review.prTitle, author: review.author });
  },
  getPrMetadata: (url: string) => Promise.resolve(items.flatMap((item) => item.subject.members).find((member) => member.url === url) ?? { ...members[0], url, title: 'A PR outside the queue' }),
  // Other suites start as people who already answered the notifications prompt, so it stays out of their layouts.
  loadOnboarding: () => Promise.resolve(JSON.parse(sessionStorage.getItem('fixture-onboarding') ?? (onboardingScenario ? '{}' : '{"desktop":{"prompt":"dismissed"}}')) as OnboardingState),
  saveOnboarding: (state: OnboardingState) => { sessionStorage.setItem('fixture-onboarding', JSON.stringify(state)); return Promise.resolve(); },
  applyOnboarding: (draft: SetupDraft) => {
    if (new URLSearchParams(location.search).has('ftue-fail') && !sessionStorage.getItem('ftue-retry')) return Promise.reject(new Error('Disk full. Try again.'));
    const views = setupViews(draft);
    if (!draft.local) { savedViews = applyViewAction(savedViews, { type: 'setup', views, activeId: `setup:${draft.start}` }, () => 'unused'); saveViews(); }
    prefs = setupPreferences(prefs, draft);
    sessionStorage.setItem('fixture-first-run-seen', 'true');
    sessionStorage.setItem('fixture-guest-mode', String(draft.local));
    const progress = JSON.parse(sessionStorage.getItem('fixture-onboarding') ?? '{}') as OnboardingState;
    sessionStorage.setItem('fixture-onboarding', JSON.stringify({ draft, completed: true, paused: false, desktop: progress.desktop }));
    return Promise.resolve(prefs);
  },
  loadHarnessEnvironment: async () => ({ claude: [], codex: [] }),
  saveHarnessEnvironment: async () => {},
  onPreferencesChanged: () => () => {},
  // The PR header's conflict line (lib/use-conflict-header.ts): no background preparation in the fixture.
  conflictHeader: () => Promise.resolve(null),
  onConflictHeaderChanged: () => () => {},
  // The opt-in type check (#445 item 24) is off in the fixture unless a suite mocks it.
  conflictTypeCheck: () => Promise.resolve(null),
  cancelConflictTypeCheck: () => Promise.resolve(),
  onConflictTypeCheckChanged: () => () => {},
  // No model in the fixture: the conflict view asks nothing unless a suite mocks it (#445 items 6 and 7).
  conflictModel: undefined,
  cancelConflictModel: undefined,
  onActivityChanged: (callback: () => void) => {
    window.addEventListener('fixture-activity-change', callback);
    return () => window.removeEventListener('fixture-activity-change', callback);
  },
  onWorkbenchChanged: (callback: (revisions?: import('../../lib/workbench-revision').WorkbenchRevisions) => void) => {
    // Tests may attach the revisions main would send as the event detail.
    const listener = (event: Event) => callback((event as CustomEvent<import('../../lib/workbench-revision').WorkbenchRevisions | undefined>).detail ?? undefined);
    window.addEventListener('fixture-workbench-change', listener);
    return () => window.removeEventListener('fixture-workbench-change', listener);
  },
  getLocalClones: async () => [],
  // Open in editor (#405): no linked clone unless a suite mocks it. Calls are kept for the suite to read.
  openInEditor: (request: import('../../lib/editor-preference').OpenInEditorRequest) => {
    ((window as unknown as { fixtureEditorCalls?: unknown[] }).fixtureEditorCalls ??= []).push(request);
    return Promise.resolve({ status: 'no-clone' as const, repo: request.repo });
  },
  connectLocalClone: () => Promise.resolve([]),
  disconnectLocalClone: () => Promise.resolve([]),
  // Worktree terminals (docs/terminal.md): none here. tests/terminal-browser.ts swaps in real shells through its own
  // preload (`window.terminalFixture`), below.
  openTerminal: () => Promise.reject(new Error('No terminals in this fixture.')),
  listTerminals: () => Promise.resolve([]),
  attachTerminal: () => Promise.reject(new Error('No terminals in this fixture.')),
  writeTerminal: () => {},
  resizeTerminal: () => {},
  closeTerminal: () => Promise.resolve(false),
  onTerminalOutput: () => () => {},
  onTerminalExit: () => () => {},
  onTerminalActivity: () => () => {},
  getTerminalApps: () => Promise.resolve({ apps: [{ kind: 'terminal' as const, name: 'Terminal' }] }),
  openTerminalApp: (repo: string, path: string, choose?: string) => {
    ((window as unknown as { fixtureTerminalAppCalls?: unknown[] }).fixtureTerminalAppCalls ??= []).push({ repo, path, choose });
    return Promise.resolve({ status: 'choose' as const, apps: [{ kind: 'terminal' as const, name: 'Terminal' }] });
  },
  loadPreferences: () => Promise.resolve(prefs),
  // Main's answer for the predictor, with the Preloading amount and this hour's spend on a 5,000-request token.
  predictionState: () => Promise.resolve(fixturePredictionState()),
  // Main publishes a new state when preferences are saved.
  onPredictionState: (callback: (state: ReturnType<typeof fixturePredictionState>) => void) => {
    predictionListeners.add(callback);
    return () => { predictionListeners.delete(callback); };
  },
  storageSizes: () => Promise.resolve({ savedWorkBytes: 68 * 1024 * 1024, githubCacheBytes: 580 * 1024 * 1024 }),
  // Settings › Integrations › Usage history: tests read and set `window.fixtureUsageHistory`.
  usageHistorySize: () => {
    const fixtureWindow = window as unknown as { fixtureUsageHistory?: { calls: number; bytes: number } };
    return Promise.resolve((fixtureWindow.fixtureUsageHistory ??= { calls: 1240, bytes: 152 * 1024 }));
  },
  clearUsageHistory: () => {
    const fixtureWindow = window as unknown as { fixtureUsageHistory?: { calls: number; bytes: number }; fixtureUsageReports?: unknown };
    fixtureWindow.fixtureUsageReports = undefined;
    return Promise.resolve((fixtureWindow.fixtureUsageHistory = { calls: 0, bytes: 8 * 1024 }));
  },
  // Settings › Usage: tests seed `window.fixtureUsageReports` and `window.fixtureUsageCsv` (by period) from rows run
  // through the real queries (tests/usage-report-browser.ts); without them the history is empty. `fixtureUsageChanged()`
  // tells an open panel that new usage landed, as main does; `fixtureUsageExports` records each export.
  usageReport: (days: UsagePeriod): Promise<UsageReport> => {
    const fixtureWindow = window as unknown as { fixtureUsageReports?: Partial<Record<UsagePeriod, UsageReport>> };
    return Promise.resolve(
      fixtureWindow.fixtureUsageReports?.[days] ?? {
        days,
        since: Date.now() - days * 86_400_000,
        stored: 0,
        totals: { calls: 0, failed: 0, cancelled: 0, cacheCalls: 0 },
        daily: [],
        byFeature: [],
        byKind: [],
        byModel: [],
        byRepo: [],
        topRuns: [],
      }
    );
  },
  exportUsageCsv: (days: UsagePeriod) => {
    const fixtureWindow = window as unknown as { fixtureUsageExports?: { days: number; csv: string }[]; fixtureUsageCsv?: Partial<Record<UsagePeriod, string>> };
    (fixtureWindow.fixtureUsageExports ??= []).push({ days, csv: fixtureWindow.fixtureUsageCsv?.[days] ?? '' });
    return Promise.resolve(`/tmp/gnosis-usage-${days}-days.csv`);
  },
  // "Sync Viewed with GitHub" (lib/viewed-sync.ts): the renderer's reports are kept, and the suite sets main's status
  // with `window.fixtureViewedSyncStatus`. Nothing reaches GitHub.
  reportViewed: (report: import('../../lib/viewed-sync').ViewedReport) => {
    ((window as unknown as { fixtureViewedReports?: unknown[] }).fixtureViewedReports ??= []).push(report);
  },
  getViewedSyncStatus: () => Promise.resolve(viewedSyncStatus),
  onViewedSyncStatus: (callback: (status: import('../../lib/viewed-sync').ViewedSyncStatus) => void) => {
    viewedSyncListeners.add(callback);
    return () => void viewedSyncListeners.delete(callback);
  },
  onUsageHistoryChanged: (callback: () => void) => {
    const fixtureWindow = window as unknown as { fixtureUsageChanged?: () => void };
    fixtureWindow.fixtureUsageChanged = callback;
    return () => {
      if (fixtureWindow.fixtureUsageChanged === callback) fixtureWindow.fixtureUsageChanged = undefined;
    };
  },
  // Main's narrow write for chat's panel widths and model choices: no settings side effects.
  saveChatPreferences: (patch: Partial<Pick<Preferences, 'chatPanelWidths' | 'chatModels' | 'chatContextTokens'>>) => {
    prefs = { ...prefs, ...structuredClone(patch) };
    return Promise.resolve();
  },
  // Main's narrow write for the terminal font's zoom: only `terminalFont`.
  saveTerminalFont: (patch: Partial<NonNullable<Preferences['terminalFont']>>) => {
    prefs = { ...prefs, terminalFont: { ...prefs.terminalFont, ...patch } };
    return Promise.resolve();
  },
  savePreferences: (next: Preferences) => {
    prefs = next;
    sessionStorage.setItem('fixture-checks-view', next.checksView ?? 'list');
    sessionStorage.setItem('fixture-predict-navigation', String(next.predictNavigation !== false));
    queueMicrotask(() => predictionListeners.forEach((listener) => listener(fixturePredictionState())));
    sessionStorage.setItem('fixture-preloading', JSON.stringify({ preloadAmount: next.preloadAmount, prepareQueue: next.prepareQueue, preloadBudgetPercent: next.preloadBudgetPercent }));
    if (next.diffHighlighter) sessionStorage.setItem('fixture-diff-highlighter', next.diffHighlighter);
    sessionStorage.setItem('fixture-inactivity-days', JSON.stringify(next.prInactivityDays ?? 30));
    if (next.diffAppearance) sessionStorage.setItem('fixture-diff-appearance', JSON.stringify(next.diffAppearance));
    if (next.treeSymbols !== undefined) sessionStorage.setItem('fixture-tree-symbols', JSON.stringify(next.treeSymbols));
    if (onboardingScenario) {
      sessionStorage.setItem('fixture-first-run-seen', String(next.firstRunSeen));
      sessionStorage.setItem('fixture-guest-mode', String(next.guestMode));
    }
    return Promise.resolve();
  },
  workbenchViewAction: (action: QueueViewAction) => {
    savedViews = applyViewAction(savedViews, action, () => crypto.randomUUID());
    saveViews();
    return Promise.resolve(mocks.workbenchQueue());
  },
  workbenchSetFilters: (filters: QueueFilters) => {
    savedViews = editViewFilters(savedViews, filters);
    saveViews();
    queueFilters = normalizeQueueFilters(filters);
    sessionStorage.setItem(filterStorageKey, JSON.stringify(queueFilters));
    return Promise.resolve(mocks.workbenchQueue());
  },
  workbenchSnapshot: () => mocks.workbenchQueue(),
  workbenchRenameStack: async (id: string, name: string) => {
    const queue = await mocks.workbenchQueue();
    const item = queue.items.find(i => i.subject.id === id);
    if (!item) throw Error('Stack unavailable');
    item.subject.name = name.trim() || undefined;
    item.subject.title = item.subject.name ?? item.subject.members[0].title;
    return queue;
  },
  onPrReadStateChanged: (callback: () => void) => {
    window.addEventListener('fixture-pr-read-change', callback);
    return () => window.removeEventListener('fixture-pr-read-change', callback);
  },
  workbenchMarkPrRead: (request: MarkPrReadRequest) => {
    for (const receipt of request.receipts) {
      const current = fixtureReads[receipt.url];
      if (!current) continue;
      if (!request.read) { current.versions.manual++; current.unread = [...new Set([...current.unread, 'manual' as const])]; }
      else current.unread = current.unread.filter(reason => current.versions[reason] > receipt.versions[reason] || ((reason === 'commits' || reason === 'new') && current.headSha !== receipt.headSha));
    }
    sessionStorage.setItem('fixture-read-state', JSON.stringify(fixtureReads));
    if (request.read) fixtureSnoozes.read(request.receipts.map(receipt => receipt.url));
    updateFixtureUnread();
    // Like main: marking PRs read closes their notification toasts.
    if (request.read) window.dispatchEvent(new CustomEvent('fixture-notification', { detail: { type: 'close', urls: request.receipts.map(receipt => receipt.url) } }));
    return mocks.workbenchQueue();
  },
  workbenchMutePrs: async (request: import('../../lib/muted-prs').MutePrRequest) => {
    const entries = new Map(fixtureMutes.map(entry => [entry.member.url, entry]));
    let unmuteUndo: string | undefined;
    if ('undo' in request) {
      for (const row of fixtureUnmuteUndos.get(request.undo) ?? []) entries.set(row.member.url, row);
      fixtureUnmuteUndos.delete(request.undo);
    } else if (request.muted) {
      for (const member of request.members) entries.set(member.url, { member, mutedAt: new Date().toISOString() });
    } else {
      unmuteUndo = crypto.randomUUID();
      fixtureUnmuteUndos.set(unmuteUndo, fixtureMutes.filter(entry => request.urls.includes(entry.member.url)));
      for (const url of request.urls) entries.delete(url);
    }
    fixtureMutes = [...entries.values()]; sessionStorage.setItem('fixture-mutes', JSON.stringify(fixtureMutes));
    return { ...await mocks.workbenchQueue(), unmuteUndo };
  },
  workbenchSnoozePrs: async (request: import('../../lib/snooze').SnoozeRequest) => {
    const result = fixtureSnoozes.request(request);
    if (request.action === 'undo' && fixtureMuteInsteadUndos.delete(request.token))
      await mocks.workbenchMutePrs({ muted: false, urls: result.urls });
    if (request.action === 'unsnooze' && request.mute && result.undo) {
      fixtureMuteInsteadUndos.add(result.undo);
      await mocks.workbenchMutePrs({ muted: true, members: items.flatMap(item => item.subject.members).filter(member => result.urls.includes(member.url)) });
    }
    return { ...result, queue: stampQueue(await mocks.workbenchQueue(), await fixtureHistory().catch(() => undefined)) };
  },
  workbenchStarPrs: (request: import('../../lib/starred-prs').StarPrRequest) => {
    const entries = new Map(fixtureStars.map(entry => [entry.member.url, entry]));
    for (const member of request.members) {
      if (request.starred) entries.set(member.url, {member, starredAt:new Date().toISOString()});
      else entries.delete(member.url);
    }
    fixtureStars=[...entries.values()];sessionStorage.setItem('fixture-stars',JSON.stringify(fixtureStars));
    for (const item of items) { item.starredUrls=item.subject.members.filter(m=>entries.has(m.url)).map(m=>m.url);item.starred=!!item.starredUrls.length; }
    return mocks.workbenchQueue();
  },
  workbenchQueue: () =>
    Promise.resolve({
      readStates: unreadScenario ? structuredClone(fixtureReads) : undefined,
      snoozedPrs: fixtureSnoozes.rows(),
      mutedPrs: fixtureMutes.map(({ member: { url, repo, number, title, author, state, merged, isDraft }, mutedAt }) => ({ member: { url, repo, number, title, author, state, merged, isDraft }, mutedAt })),
      starredPrs: fixtureStars.filter(entry => !fixtureMutedUrls().has(entry.member.url)),
      starredItems: visibleFixtureItems().filter(item=>item.starred),
      filters: queueFilters,
      savedViews: { ...savedViews, counts: Object.fromEntries(savedViews.views.map(view => [view.id, items.filter(item => matchesQueueFilters(item, view.filters, Date.now(), 'oddur')).length])) },
      items: onboardingScenario && !fixtureStarted && !(JSON.parse(sessionStorage.getItem('fixture-onboarding') ?? '{}') as { completed?: boolean }).completed ? [] : visibleFixtureItems(),
      warnings: [],
      remaining: polishScenario || briefingChipsScenario ? 0 : 7,
      ...(briefingChipsScenario ? { briefingBudget: { limit: 10, used: 10, remaining: 0, resetsAt: date, repositories: {} } } : {}),
      // ?repository-budget: Settings › Repositories shows what is left of today's automatic briefings.
      ...(repositoryBudgetScenario ? { briefingBudget: repositoryBudget(date) } : {}),
    }),
  onHistoryNavigate: (callback: (direction: -1 | 1) => void) => {
    const handler = (event: Event) => callback((event as CustomEvent<-1 | 1>).detail);
    window.addEventListener('fixture-history-navigate', handler);
    return () => window.removeEventListener('fixture-history-navigate', handler);
  },
  listReviews: () => Promise.resolve(onboardingScenario && !fixtureStarted ? [] : [
    ...history.filter(entry => !isMutedReview(entry, fixtureMutedUrls())),
    ...(new URLSearchParams(location.search).has('navigation-history') ? [{ ...history[0], id: 'local-history-review', prUrl: 'local:/fixture/repo', prTitle: 'Local history fixture', snapshot: undefined }] : []),
  ]),
  loadReview: (id: string) => Promise.resolve(id === 'local-history-review' ? { ...review, reviewId: id, prUrl: 'local:/fixture/repo', prTitle: 'Local history fixture', snapshot: undefined } : dependencyScenario ? { ...review, snapshot: undefined } : diagramScenario || briefWritten ? { ...review } : review),
  // Write Brief (src/brief-service.ts): `window.__writeBrief` holds each call; `window.__finishBrief()` saves the fixture
  // Brief and reports the saved explanation changed (`briefAt`), as main does. With `&brief-older`, the explanation
  // stands in for an older version, whose history entry `briefAt` does not reach: only the reader's own reload shows it.
  writeExplanationBrief: (reviewId: string) =>
    new Promise<{ status: 'written' }>((resolve) => {
      const calls = ((window as unknown as { __writeBrief?: string[] }).__writeBrief ??= []);
      calls.push(reviewId);
      (window as unknown as { __finishBrief?: () => void }).__finishBrief = () => {
        review.brief = fixtureBrief();
        delete review.briefUnavailable;
        briefWritten = true;
        if (!new URLSearchParams(location.search).has('brief-older')) {
          history[0].briefAt = new Date().toISOString();
          window.dispatchEvent(new CustomEvent('fixture-workbench-change'));
        }
        resolve({ status: 'written' });
      };
    }),
  cancelExplanationBrief: () => Promise.resolve(),
  // Draw (`?explanation-diagrams`): the illustration is drawn and saved, the architecture is dropped; the queue then
  // reports the saved explanation changed (`diagramsAt`), as main does.
  drawExplanationDiagram: (_reviewId: string, placeId: string, intentId: string) => {
    const diagram = fixtureDrawnDiagram(intentId);
    const outcome = diagram ? { status: 'ready' as const, diagram } : { status: 'dropped' as const };
    review.slides = review.slides.map((slide) => ({ ...slide }));
    applyDiagramOutcome(review, placeId, intentId, outcome);
    history[0].diagramsAt = new Date().toISOString();
    window.dispatchEvent(new CustomEvent('fixture-workbench-change'));
    return Promise.resolve({ status: outcome.status, ...(diagram ? {} : { reason: 'The reviewer rejected it.' }) });
  },
  reRenderHunks: (r: ReviewGuide) => Promise.resolve(r),
  getReviewThreads: () => Promise.resolve({ headSha: 'fixture-head', baseSha: 'fixture-base', threads: [] }),
  // Fixtures keep no saved status, so the cached-first read finds nothing and does not consume a failure.
  // Main tells every window after it read GitHub again following a write. Fixtures without writes never call it.
  onGitHubWriteRefreshed: () => () => {},
  // Main pushes discussions with the reader's writes applied before GitHub answers. Tests that stand in for main
  // push through window.fixtureOptimistic.emit; the others never do.
  onGitHubOptimistic: (callback: (event: { url: string; discussion: unknown }) => void) => {
    fixtureOptimistic.add(callback);
    return () => {
      fixtureOptimistic.delete(callback);
    };
  },
  getPrStatus: async (url: string, _force?: boolean, options?: { cachedOnly?: boolean }) =>
    options?.cachedOnly ? null : statusFailures-- > 0
      ? Promise.reject(new Error('API rate limit exceeded. Request ID fixture-request. Retry after the limit resets.'))
      : Promise.resolve({
          signals: (await mocks.getQueueSignals([{url, headSha: items.flatMap(i=>i.subject.members).find(m=>m.url===url)?.headSha ?? ''}]))[0],
          labels: [],
          mergeable: true,
          isDraft: false,
          ciChecks: [],
          ciConclusion: 'success',
          reviewSummary: { approved: 1, changesRequested: 0, commented: 0 },
          baseBranch: 'main',
          commitCount: 3,
          requestedReviewers: [],
          requestedTeams: [],
          mergeableState: 'clean',
          autoMerge: null,
          milestone: null,
        }),
  workbenchFreshness: () =>
    Promise.resolve(
      polishScenario
        ? { status: 'unknown', reason: 'API rate limit exceeded. ' + 'Technical diagnostic details. '.repeat(30) }
        : { status: 'current' }
    ),
  getUpdateStatus: () => Promise.resolve({ state: 'idle' as const }),
  generateExplainer: () => {
    document.body.dataset.explainerCalls = String(Number(document.body.dataset.explainerCalls ?? 0) + 1);
    return Promise.resolve(explainer);
  },
  checkCliInstalled: (provider: 'claude' | 'codex' = 'claude', refresh = false) => {
    const cached = detectedTools.get(provider);
    if (onboardingScenario && cached && !refresh) return Promise.resolve(cached);
    const tools = JSON.parse(sessionStorage.getItem('ftue-tools') ?? '{}') as Record<string, string>;
    if (tools[provider] === 'error') return Promise.reject(new Error('Could not inspect tool'));
    const installed = tools[provider] === 'found' || !onboardingScenario;
    const result = { installed, resolvedPath: installed ? `/fixture/${provider}` : null };
    detectedTools.set(provider, result);
    return Promise.resolve(result);
  },
  // sessionStorage 'fixture-platform' tries another system, such as the walkthrough on Windows.
  platform: sessionStorage.getItem('fixture-platform') ?? 'darwin',
  isPackaged: false,
};
for (const item of items) { item.starredUrls=item.subject.members.filter(m=>fixtureStars.some(e=>e.member.url===m.url)).map(m=>m.url);item.starred=!!item.starredUrls.length; }
if (new URLSearchParams(location.search).has('threads')) Object.assign(mocks, threadMocks());
// ?reuse-update (tests/explanation-tab-browser.ts): `window.fixtureReuseUpdate()` finishes an automatic update after a
// push, as main saves one (lib/explanation-reuse.ts): a new section after the first, the second kept as it was (now the
// third), the third rewritten, and the fourth gone. The explanation it updates was saved before stable ids, so kept ones
// come from numbers. "Since you read" (lib/since-read.ts) compares the update with it: 1 new, 1 rewritten, 2 unchanged,
// 1 removed; the new and rewritten sections show files of their own, so viewing them is what clears the strip.
if (new URLSearchParams(location.search).has('reuse-update')) {
  const loadReview = mocks.loadReview;
  const id = 'reuse-update-1';
  const [first, second, third] = review.slides;
  const onFile = (slide: Slide, path: string): Slide => ({
    ...slide,
    diffHunks: slide.diffHunks.map((hunk) => ({ ...hunk, filePath: prefix + path })),
    affectedFiles: [prefix + path],
    fileSummaries: [],
    inlineExplanations: [],
  });
  review.slides = [...review.slides, { ...onFile(third, 'src/queue-metrics.ts'), id: 'slide-4', slideNumber: 4, title: 'Log queue depth', narrative: 'The queue logs its depth after each batch.' }];
  const slides = [
    { ...first, stableId: 'n1' },
    { ...onFile(second, 'src/queue-limit.ts'), id: 'new', title: 'Name the queue limit in one place', narrative: 'The queue limit now lives in one constant.', stableId: 'snew' },
    { ...second, stableId: 'n2' },
    { ...onFile(third, 'tests/command-queue.test.ts'), narrative: `${third.narrative} It also checks recovery after a timeout.`, stableId: 'srewritten' },
  ].map((slide, index) => ({ ...slide, id: `slide-${index + 1}`, slideNumber: index + 1 }));
  const ideas = (section: number, title: string) => ({ title, text: `${title}, as section ${section} explains.`, section });
  const brief = fixtureBrief({ whatChanged: [ideas(1, 'A bounded queue'), ideas(2, 'One queue limit'), ideas(4, 'Recovery is tested')] });
  const updated: ReviewGuide = { ...review, reviewId: id, slides, brief, reuse: { from: 'workbench-review', kept: 2, written: 2 } };
  Object.assign(mocks, { loadReview: (reviewId: string) => (reviewId === id ? Promise.resolve(updated) : loadReview(reviewId)) });
  (window as unknown as { fixtureReuseUpdate: () => void }).fixtureReuseUpdate = () => {
    const entry: ReviewHistoryEntry = { ...history[0], id, savedAt: new Date(Date.parse(history[0].savedAt) + 60_000).toISOString(), status: 'completed', autoUpdated: true, reuse: { from: 'workbench-review', kept: 2, written: 2 } };
    history.unshift(entry);
    items[0].review = entry;
    window.dispatchEvent(new CustomEvent('fixture-workbench-change'));
  };
}
// ?regenerate-versions: each start saves a finished version at once, newest first, as main's history does; the earlier
// version stays in the history and loads as it was.
if (regenerateVersions) {
  const loadReview = mocks.loadReview;
  const versions = new Map<string, ReviewGuide>();
  Object.assign(mocks, {
    startReview: (request: GenerateReviewRequest) => {
      fixtureStarted = true;
      const reviewId = `regenerated-${versions.size + 1}`;
      const options = request.explanationOptions;
      versions.set(reviewId, { ...review, reviewId, summary: `Regenerated version ${versions.size + 2}. ${review.summary}`, ...(options?.shape && options.shape !== 'general' ? { shape: options.shape, shapeSource: 'user' as const } : {}) });
      const entry: ReviewHistoryEntry = { ...history[0], id: reviewId, savedAt: new Date().toISOString(), status: 'completed', explanationOptions: options };
      history.unshift(entry);
      items[0].review = entry;
      (window as unknown as { regenerateRequests?: GenerateReviewRequest[] }).regenerateRequests = [...((window as unknown as { regenerateRequests?: GenerateReviewRequest[] }).regenerateRequests ?? []), request];
      return Promise.resolve({ reviewId, prUrl: review.prUrl, prTitle: review.prTitle, author: review.author });
    },
    loadReview: (id: string) => (versions.has(id) ? Promise.resolve(versions.get(id)) : loadReview(id)),
  });
}
// ?dependency-graph=hubs (tests/dependency-graph-browser.ts): "Fix reconnect" gets an explanation of its own, one PR's,
// so its overview's "Full graph in Changes" opens that PR's Dependencies view.
if (dependencyHubs) {
  const url = 'https://github.com/klang/engine/pull/150';
  const explained: ReviewGuide = { ...review, reviewId: 'dependency-hubs-review', prUrl: url, prTitle: otherTitles[0], snapshot: undefined, headSha: members[0].headSha, baseSha: members[0].baseSha };
  const entry: ReviewHistoryEntry = { id: 'dependency-hubs-review', prTitle: otherTitles[0], prUrl: url, author: 'lena', savedAt: date, riskLevel: 'medium', status: 'completed', summary: review.summary };
  const listReviews = mocks.listReviews;
  const loadReview = mocks.loadReview;
  Object.assign(mocks, {
    listReviews: async () => [...(await listReviews()), entry],
    loadReview: (id: string) => (id === entry.id ? Promise.resolve(explained) : loadReview(id)),
  });
}
// ?since-review (tests/since-review-browser.ts): "Changes since your review" (lib/since-review.ts). "Fix reconnect"
// (#150) has an explanation at its head, and the reader's last review was on an earlier commit. Since then, one line of
// src/since.ts changed: its first hunk changed since the review, its second did not. The explanation's first section
// shows both hunks; the second shows src/worker.ts, unchanged; the third has no code. More states, for the checks and
// the design screenshots:
// - &sr-many: src/worker.ts changed too (section 2), src/transport/reconnect-policy.ts was added (in no section) and
//   src/legacy-retry.ts reverted;
// - &sr-big: eleven hunks in a 420-line src/since.ts, of which only the first changed since the review;
// - &sr-behind: the explanation was written at the baseline, so it is older than the changes;
// - &sr-fail: the summary request fails until a check allows it, then Retry's succeeds; &sr-loading: it never answers;
//   &sr-canttell: the summary can't tell what the change is for; &sr-no-provider: no provider can run, so no sentence;
// - &sr-rewritten: the baseline is no longer in the branch's history (a force-push), and can't be compared;
// - &sr-rebased: the author rebased since the review, and main compared the PR's own patch then and now
//   (lib/since-review-rebase.ts): the first hunk changed, and the second only re-spaced a line, a quiet change.
// ?since-review&sr-stack is the main stack's version: below.
if (new URLSearchParams(location.search).has('since-review')) {
  const url = 'https://github.com/klang/engine/pull/150';
  const baseline = 'a'.repeat(40);
  const path = 'src/since.ts';
  const crit = new URLSearchParams(location.search);
  const bigScenario = crit.has('sr-big');
  const bigLines = bigScenario ? Array.from({ length: 11 }, (_, k) => 3 + k * 35) : [3, 60];
  const before = Array.from({ length: bigScenario ? 420 : 90 }, (_, i) => `const value${i} = ${i};`).join('\n');
  let after = before;
  for (const l of bigLines) after = after.replace(`value${l} = ${l};`, `value${l} = ${l * 10};`);
  const first = '@@ -3,3 +3,3 @@';
  const firstBody = ' const value2 = 2;\n-const value3 = 3;\n+const value3 = 30;\n const value4 = 4;';
  const second = '@@ -60,3 +60,3 @@';
  const secondBody = ' const value59 = 59;\n-const value60 = 60;\n+const value60 = 600;\n const value61 = 61;';
  const hunk = (header: string, content: string, file = path) => ({ filePath: file, hunkHeader: header, content, language: 'typescript', renderedHtml: '' });
  // Line n holds `value${n - 1}`: a hunk around value l starts at line l.
  const bigHunks = bigLines.map((l) => ({ header: `@@ -${l},3 +${l},3 @@`, body: ` const value${l - 1} = ${l - 1};\n-const value${l} = ${l};\n+const value${l} = ${l * 10};\n const value${l + 1} = ${l + 1};` }));
  const sinceHunks = bigScenario ? bigHunks.map((h) => hunk(h.header, h.body)) : [hunk(first, firstBody), hunk(second, secondBody)];
  const sincePatch = bigScenario ? bigHunks.map((h) => `${h.header}\n${h.body}`).join('\n') : `${first}\n${firstBody}\n${second}\n${secondBody}`;
  const many = crit.has('sr-many');
  // With &sr-many, two more files. src/transport/retry-budget.ts is new in the PR, and was edited after the review: its
  // comparison removes a line, so Only what changed has rows of its own. src/format.ts only re-indents a line, a
  // quiet change Diff appearance can hide, and changes one value; the re-indented line changed again after the review.
  const shrinkHunks = [
    ['@@ -1,3 +1,3 @@', ' const s1 = 1;\n-const s2 = 2;\n+const s2 = 20;\n const s3 = 3;'],
    ['@@ -9,5 +9,2 @@', ' const s9 = 9;\n-const s10 = 10;\n-const s11 = 11;\n-const s12 = 12;\n const s13 = 13;'],
    ['@@ -19,3 +16,3 @@', ' const s19 = 19;\n-const s20 = 20;\n+const s20 = 200;\n const s21 = 21;'],
  ];
  const manyExtraFiles = [
    { path: 'src/transport/retry-budget.ts', status: 'added' as const, additions: 3, deletions: 0, changeId: 'since-budget', patch: '@@ -0,0 +1,3 @@\n+export const budget = 10;\n+export const refill = 2;\n+export const floor = 1;' },
    { path: 'src/format.ts', status: 'modified' as const, additions: 2, deletions: 2, changeId: 'since-format', patch: `@@ -1,3 +1,3 @@\n const a = 1;\n-const  b = 2;\n+const b = 2;\n const c = 3;\n@@ -10,3 +10,3 @@\n const j = 10;\n-const k = 11;\n+const k = 110;\n const l = 12;` },
    { path: 'src/shrink.ts', status: 'modified' as const, additions: 2, deletions: 5, changeId: 'since-shrink', patch: shrinkHunks.map(([header, body]) => `${header}\n${body}`).join('\n') },
  ];
  const text = (content: string) => ({ kind: 'text' as const, content });
  // src/format.ts: twelve lines; the PR re-indents line 2 (a quiet change) and changes line 11.
  const formatLines = 'abcdefghijkl'.split('').map((name, i) => (name === 'b' ? 'const  b = 2;' : `const ${name} = ${i + 1};`));
  const manyExtraContents: Partial<Record<string, { before: { kind: 'absent' } | ReturnType<typeof text>; after: ReturnType<typeof text> }>> = {
    'src/transport/retry-budget.ts': { before: { kind: 'absent' }, after: text('export const budget = 10;\nexport const refill = 2;\nexport const floor = 1;') },
    'src/format.ts': { before: text(formatLines.join('\n')), after: text(formatLines.join('\n').replace('const  b = 2;', 'const b = 2;').replace('const k = 11;', 'const k = 110;')) },
  };
  // src/shrink.ts: the PR changes line 2 (changed again since the review), drops lines 10-12, and changes line 20 (not
  // since the review). The fourth section shows lines 2 and 20 only: between them, its diff leaves out the dropped
  // lines, so the fold over line 20 starts after a gap it cannot take in, and its old lines (19-21) are 3 above its new.
  const shrinkBefore = Array.from({ length: 30 }, (_, i) => `const s${i + 1} = ${i + 1};`);
  const shrinkAfter = shrinkBefore.filter((_, i) => i < 9 || i > 11).map((line) => line.replace('s2 = 2;', 's2 = 20;').replace('s20 = 20;', 's20 = 200;'));
  manyExtraContents['src/shrink.ts'] = { before: text(shrinkBefore.join('\n')), after: text(shrinkAfter.join('\n')) };
  const manyExtraComparison = [
    { path: 'src/transport/retry-budget.ts', status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -1,3 +1,3 @@\n export const budget = 10;\n-export const refill = 5;\n+export const refill = 2;\n export const floor = 1;' },
    { path: 'src/format.ts', status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -1,3 +1,3 @@\n const a = 1;\n-const   b = 2;\n+const b = 2;\n const c = 3;' },
    { path: 'src/shrink.ts', status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -2,1 +2,1 @@\n-const s2 = 21;\n+const s2 = 20;' },
  ];
  // src/big.ts changed since the review too, but its comparison has no patch (too large): nothing can be marked.
  const bigPatch = '@@ -33,7 +33,7 @@\n const value32 = 32;\n const value33 = 33;\n const value34 = 34;\n-const value35 = 35;\n+const value35 = 36;\n const value36 = 36;\n const value37 = 37;\n const value38 = 38;';
  const plain = { fileSummaries: [], inlineExplanations: [], reviewChecks: [], explainer: undefined, explainerIdea: undefined, mermaidDiagram: undefined, d2Diagram: undefined };
  const base = review.slides[0];
  const explained: ReviewGuide = {
    ...review,
    reviewId: 'since-review-explanation',
    prUrl: url,
    prTitle: otherTitles[0],
    snapshot: undefined,
    headSha: crit.has('sr-behind') ? baseline : members[0].headSha,
    baseSha: members[0].baseSha,
    brief: undefined,
    changedFiles: [
      { filename: path, status: 'modified', additions: 2, deletions: 2 },
      { filename: 'src/worker.ts', status: 'modified', additions: 1, deletions: 1 },
    ],
    totalFilesChanged: 2,
    slides: [
      { ...base, ...plain, id: 'slide-1', slideNumber: 1, stableId: 'since-limits', title: 'Raise the queue values', narrative: 'Two values in the queue settings go up.', affectedFiles: [path], diffHunks: sinceHunks,
        // With &sr-big, a check on line 353: in the last hunk, which the fold bar holds.
        ...(bigScenario ? { reviewChecks: [{ text: 'Does the last value still hold?', filePath: path, startLine: 353 }] } : {}) },
      { ...base, ...plain, id: 'slide-2', slideNumber: 2, stableId: 'since-worker', title: 'Bump the worker value', narrative: 'The worker reads one new value.', affectedFiles: ['src/worker.ts'], diffHunks: [hunk('@@ -33,7 +33,7 @@', ' const value32 = 32;\n const value33 = 33;\n const value34 = 34;\n-const value35 = 35;\n+const value35 = 36;\n const value36 = 36;\n const value37 = 37;\n const value38 = 38;', 'src/worker.ts')] },
      { ...base, ...plain, id: 'slide-3', slideNumber: 3, stableId: 'since-notes', title: 'Notes on the rollout', narrative: 'Nothing else changes.', affectedFiles: [], diffHunks: [] },
      ...(many
        ? [{ ...base, ...plain, id: 'slide-4', slideNumber: 4, stableId: 'since-shrink', title: 'Trim the shrink values', narrative: 'Two values change, far apart.', affectedFiles: ['src/shrink.ts'], diffHunks: [hunk(shrinkHunks[0][0], shrinkHunks[0][1], 'src/shrink.ts'), hunk(shrinkHunks[2][0], shrinkHunks[2][1], 'src/shrink.ts')] }]
        : []),
    ],
  };
  const entry: ReviewHistoryEntry = { id: 'since-review-explanation', prTitle: otherTitles[0], prUrl: url, author: 'lena', savedAt: date, riskLevel: 'medium', status: 'completed', summary: review.summary };
  const target = items.find((item) => item.subject.members[0]?.url === url);
  if (target) target.review = entry;
  const { listReviews, loadReview, getPrChanges, getPrChangeFile, getQueueSignals } = mocks;
  Object.assign(mocks, {
    listReviews: async () => [...(await listReviews()), entry],
    loadReview: (id: string) => (id === entry.id ? Promise.resolve(explained) : loadReview(id)),
    getPrChanges: (prUrl: string) =>
      getPrChanges(prUrl).then((changes) =>
        prUrl === url ? { ...changes, files: [{ path, status: 'modified' as const, additions: 2, deletions: 2, changeId: 'since-v1', patch: sincePatch }, ...(many ? [{ path: 'src/worker.ts', status: 'modified' as const, additions: 1, deletions: 1, changeId: 'since-worker', patch: '@@ -33,7 +33,7 @@\n const value32 = 32;\n const value33 = 33;\n const value34 = 34;\n-const value35 = 35;\n+const value35 = 36;\n const value36 = 36;\n const value37 = 37;\n const value38 = 38;' }, { path: 'src/transport/reconnect-policy.ts', status: 'added' as const, additions: 3, deletions: 0, changeId: 'since-extra', patch: '@@ -0,0 +1,3 @@\n+export const maxAttempts = 5;\n+export const backoffMs = 250;\n+export const jitter = true;' }, ...manyExtraFiles] : []), { path: 'src/big.ts', status: 'modified' as const, additions: 1, deletions: 1, changeId: 'since-big-v1', patch: bigPatch }, ...changes.files.filter((f) => !many || f.path !== 'src/worker.ts')] } : changes
      ),
    getPrChangeFile: (request: import('../../lib/pr-changes').PrFileRequest) =>
      request.path === path
        ? Promise.resolve({ before: { kind: 'text' as const, content: before }, after: { kind: 'text' as const, content: after } })
        : many && manyExtraContents[request.path]
          ? Promise.resolve(manyExtraContents[request.path]!)
          : getPrChangeFile(request),
    getPrChangeFileAfter: (request: import('../../lib/pr-changes').PrFileRequest) =>
      request.path === path
        ? Promise.resolve({ kind: 'text' as const, content: after })
        : many && manyExtraContents[request.path]
          ? Promise.resolve(manyExtraContents[request.path]!.after)
          : getPrChangeFile(request).then((value) => value.after),
    // The reader's own review, on the baseline commit (lib/queue-signals.ts `viewerReview`).
    getQueueSignals: async (requests: import('../../lib/queue-signals').QueueSignalRequest[]) =>
      (await getQueueSignals(requests)).map((value) =>
        value.url === url ? { ...value, mine: { url: `${url}#pullrequestreview-1`, author: 'oddur', state: 'COMMENTED', submittedAt: '2026-12-18T10:00:00Z', headSha: baseline } } : value
      ),
    // The generated summary (lib/since-review-summary.ts), as main answers once its checks pass. No model runs here.
    // With ?hold-summary, the first request waits for `window.fixtureReleaseSummary()`, so a check can leave the tab
    // while it runs.
    sinceReviewSummary: (request: { sections: { id: string }[] }) => {
      // A check sets `fixtureSummaryFails = false` before it presses Retry: every request fails until then.
      const fixture = window as unknown as { fixtureSummaryHeld?: boolean; fixtureReleaseSummary?: () => void; fixtureSummaryFails?: boolean };
      if (crit.has('sr-fail') && fixture.fixtureSummaryFails !== false) return Promise.reject(new Error('fixture failure'));
      const texts: Record<string, string> = { 'since-limits': crit.has('sr-many') ? 'The queue limit `value3` drops from 300 to 30, so producers now wait ten times sooner when the queue is full.' : '`value3` goes from 300 to 30.' };
      // With &sr-no-provider, the explanation's provider cannot run: no sentences, and nothing to retry.
      const answer = crit.has('sr-no-provider')
        ? { sections: {}, unavailable: 'no-provider' as const }
        : { sections: Object.fromEntries(request.sections.map((section) => [section.id, texts[section.id] && !crit.has('sr-canttell') ? { kind: 'ready' as const, text: texts[section.id] } : { kind: 'cant-tell' as const }])) };
      if (crit.has('sr-loading')) return new Promise(() => undefined);
      if (fixture.fixtureSummaryHeld || !new URLSearchParams(location.search).has('hold-summary')) return Promise.resolve(answer);
      fixture.fixtureSummaryHeld = true;
      return new Promise((resolve) => {
        fixture.fixtureReleaseSummary = () => resolve(answer);
      });
    },
    sinceReviewBaselineFiles: () => Promise.resolve([path, 'src/big.ts', 'src/worker.ts', 'src/legacy-retry.ts']),
    // The comparison from the baseline to the head (src/since-review-service.ts): one changed line in src/since.ts.
    sinceReviewInterdiff: (request: { url: string; from: string; to: string }) =>
      Promise.resolve(
        crit.has('sr-rewritten') && request.url === url ? { kind: 'rewritten' as const, ...request } :
        crit.has('sr-rebased') && request.url === url && request.from === baseline
          ? { kind: 'files' as const, ...request, rebased: 'rebase' as const, files: [{ path, status: 'modified' as const, additions: 2, deletions: 2, patch: '@@ -3,3 +3,3 @@\n const value2 = 2;\n-const value3 = 300;\n+const value3 = 30;\n const value4 = 4;\n@@ -60,3 +60,3 @@\n const value59 = 59;\n-const  value60 = 600;\n+const value60 = 600;\n const value61 = 61;' }] } :
        request.url === url && request.from === baseline
          ? { kind: 'files' as const, ...request, files: [{ path, status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -3,3 +3,3 @@\n const value2 = 2;\n-const value3 = 300;\n+const value3 = 30;\n const value4 = 4;' }, { path: 'src/big.ts', status: 'modified' as const, additions: 1, deletions: 1 }, ...(many ? [{ path: 'src/worker.ts', status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -34,3 +34,3 @@\n const value34 = 34;\n-const value35 = 34;\n+const value35 = 36;\n const value36 = 36;' }, { path: 'src/transport/reconnect-policy.ts', status: 'added' as const, additions: 3, deletions: 0, patch: '@@ -0,0 +1,3 @@\n+export const maxAttempts = 5;\n+export const backoffMs = 250;\n+export const jitter = true;' }, ...manyExtraComparison, { path: 'src/legacy-retry.ts', status: 'removed' as const, additions: 0, deletions: 4, patch: '@@ -1,4 +0,0 @@\n-a\n-b\n-c\n-d' }] : [])] }
          : { kind: 'files' as const, ...request, files: [] }
      ),
  });
}
// ?since-review&sr-stack (tests/since-review-browser.ts): the main stack. The reader reviewed each member earlier, and
// two of them changed since, each in a line its section of the stack's explanation shows: the card groups the changed
// sections by PR. The changed file is in each PR's own diff, so it is not taken for a reverted one.
if (new URLSearchParams(location.search).has('since-review') && new URLSearchParams(location.search).has('sr-stack')) {
  const stackBaseline = (i: number) => `${'b'.repeat(39)}${i}`;
  // The second section shows #122's scheduler, so two PRs' sections change.
  review.slides[1] = {
    ...review.slides[1],
    affectedFiles: [memberPrefix(members[2]) + 'src/batch-scheduler.ts'],
    diffHunks: [
      {
        filePath: memberPrefix(members[2]) + 'src/batch-scheduler.ts',
        language: 'typescript',
        renderedHtml: '',
        hunkHeader: '@@ -10,4 +10,5 @@',
        content: ' export function nextBatch(latency: number) {\n-  return 32;\n+  const size = latency > 50 ? 16 : 64;\n+  return size;\n }\n ',
      },
    ],
  };
  const touched = new Map<string, { path: string; start: number; patch: string }>();
  for (const slide of review.slides)
    for (const h of slide.diffHunks) {
      const m = subject.members.find((one) => h.filePath.startsWith(memberPrefix(one)));
      const header = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(h.hunkHeader);
      if (m && header && !touched.has(m.url) && touched.size < 2)
        touched.set(m.url, { path: h.filePath.slice(memberPrefix(m).length), start: Number(header[1]), patch: `${h.hunkHeader}\n${h.content}` });
    }
  const { getQueueSignals: signals0, getPrChanges: changes0 } = mocks;
  Object.assign(mocks, {
    getQueueSignals: async (requests: import('../../lib/queue-signals').QueueSignalRequest[]) =>
      (await signals0(requests)).map((value) => {
        const i = subject.members.findIndex((m) => m.url === value.url);
        return i >= 0 ? { ...value, mine: { url: `${value.url}#pullrequestreview-${i}`, author: 'oddur', state: 'COMMENTED', submittedAt: `2026-12-1${5 + i}T10:00:00Z`, headSha: stackBaseline(i) } } : value;
      }),
    sinceReviewInterdiff: (request: { url: string; from: string; to: string }) => {
      // What the stack asked for, for a check's state dump.
      const calls = ((window as unknown as { fixtureSinceReviewCalls?: string[] }).fixtureSinceReviewCalls ??= []);
      calls.push(`${request.url.split('/').pop()}:${request.from.slice(0, 7)}..${request.to}`);
      const t = touched.get(request.url);
      if (!t) return Promise.resolve({ kind: 'files' as const, ...request, files: [] });
      return Promise.resolve({ kind: 'files' as const, ...request, files: [{ path: t.path, status: 'modified' as const, additions: 2, deletions: 1, patch: `@@ -${t.start},2 +${t.start},3 @@\n context line\n-  const old = limit;\n+  const next = limit * 2;\n+  assertCapacity(next);` }] });
    },
    sinceReviewSummary: (request: { sections: { id: string }[] }) =>
      Promise.resolve({ sections: Object.fromEntries(request.sections.map((section, i) => [section.id, i === 0 ? { kind: 'ready' as const, text: 'The limit doubles and `assertCapacity` now checks it before the queue accepts work.' } : { kind: 'cant-tell' as const }])) }),
    // Each changed file is in its PR's diff, with the hunk its section shows.
    getPrChanges: (prUrl: string) =>
      changes0(prUrl).then((changes) => {
        const t = touched.get(prUrl);
        return !t || changes.files.some((file) => file.path === t.path)
          ? changes
          : { ...changes, files: [{ path: t.path, status: 'modified' as const, additions: 2, deletions: 1, changeId: `sr-stack-${t.path}`, patch: t.patch }, ...changes.files] };
      }),
  });
}
// ?symbol-links, with ?tree-symbols (tests/tree-symbols-browser.ts): symbol links in review text (components/SymbolLink.tsx).
// "Fix reconnect" gets an explanation whose one section shows store.ts's `added` and tasks.ts's `start` (which calls
// `flush`, for ⌘-click in its diff), and a review thread on store.ts; both
// name `flush()`, `added`, `tasks.ts:start`, `dup.ts:start` and the ambiguous `start` in inline code.
if (new URLSearchParams(location.search).has('symbol-links')) {
  const url = 'https://github.com/klang/engine/pull/150';
  const names = 'Both `tasks.ts:start` and `dup.ts:start` change, so `start` alone names neither. `flush()` returns 2 now, and `added` replaces `gone`.';
  const base = review.slides[0];
  const explained: ReviewGuide = {
    ...review,
    reviewId: 'symbol-links-review',
    prUrl: url,
    prTitle: otherTitles[0],
    snapshot: undefined,
    headSha: 'head-0',
    baseSha: 'base-0',
    changedFiles: [{ filename: TREE_SYMBOLS_FILE, status: 'modified', additions: 1, deletions: 1 }, { filename: TREE_SYMBOLS_NEXT_FILE, status: 'modified', additions: 2, deletions: 2 }],
    slides: [{ ...base, title: 'Replace gone with added', narrative: names, diffHunks: [{ ...base.diffHunks[0], filePath: TREE_SYMBOLS_FILE, ...treeSymbolsAddedHunk(), renderedHtml: '' }, { ...base.diffHunks[0], filePath: TREE_SYMBOLS_NEXT_FILE, ...treeSymbolsStartHunk(), renderedHtml: '' }], affectedFiles: [TREE_SYMBOLS_FILE, TREE_SYMBOLS_NEXT_FILE], fileSummaries: [], inlineExplanations: [], explainer: undefined, reviewChecks: [], mermaidDiagram: undefined, d2Diagram: undefined }],
  };
  const entry: ReviewHistoryEntry = { id: explained.reviewId ?? '', prTitle: explained.prTitle, prUrl: url, author: 'lena', savedAt: date, riskLevel: 'medium', status: 'completed', summary: review.summary };
  const listReviews = mocks.listReviews;
  const loadReview = mocks.loadReview;
  const getReviewThreads = mocks.getReviewThreads;
  const getPrChanges = mocks.getPrChanges;
  Object.assign(mocks, {
    // src/new.ts and src/old.ts come without a patch, as GitHub sends a diff too large to show: their symbols are never
    // known, so no bare name would link (fail closed). This scenario leaves them out.
    getPrChanges: (prUrl: string) =>
      getPrChanges(prUrl).then((changes) => ({ ...changes, files: changes.files.filter((file) => file.path !== 'src/new.ts' && file.path !== 'src/old.ts') })),
    listReviews: async () => [...(await listReviews()), entry],
    loadReview: (id: string) => (id === entry.id ? Promise.resolve(explained) : loadReview(id)),
    getReviewThreads: (prUrl: string) =>
      prUrl !== url
        ? (getReviewThreads as (prUrl: string) => ReturnType<typeof getReviewThreads>)(prUrl)
        : Promise.resolve({
            headSha: 'head-0',
            baseSha: 'base-0',
            threads: [{
              id: 'symbol-links-thread', path: TREE_SYMBOLS_FILE, line: 7, startLine: null, diffSide: 'RIGHT', isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false,
              comments: [{ id: 'symbol-links-comment', databaseId: 401, body: names, createdAt: date, url: `${url}#discussion_r401`, author: { login: 'maya', avatarUrl: '' } }],
            }],
          }),
  });
}
// ?deep-links: pull/404 is gone or private, and pull/777 is muted.
if (new URLSearchParams(location.search).has('deep-links')) {
  const metadata = mocks.getPrMetadata;
  mocks.getPrMetadata = (url: string) => url.endsWith('/pull/404')
    ? Promise.reject(new Error('GitHub could not find the PR or code revision in klang/engine. It may no longer exist, or your account may not have access.'))
    : metadata(url);
  if (!fixtureMutes.length) fixtureMutes = [{ member: { ...members[0], number: 777, url: 'https://github.com/klang/engine/pull/777', title: 'A muted PR' }, mutedAt: date }];
}
if (new URLSearchParams(location.search).has('images')) Object.assign(mocks, imageMocks(review));
if (new URLSearchParams(location.search).has('shell-startup-failure')) {
  const load = mocks.loadPreferences;
  mocks.loadPreferences = () => sessionStorage.getItem('fixture-startup-recovered')
    ? load() : Promise.reject(new Error('Settings temporarily unavailable.'));
  // oxlint-disable-next-line typescript/unbound-method -- called with .call(this) below
  const read = Storage.prototype.getItem, write = Storage.prototype.setItem;
  Storage.prototype.getItem = function(key) {
    if (key === 'gnosis-queue-selection') throw new Error('Storage unavailable');
    return read.call(this, key);
  };
  Storage.prototype.setItem = function(key, value) {
    if (key === 'gnosis-queue-selection') throw new Error('Storage full');
    write.call(this, key, value);
  };
}
if (queueLayoutScenario) {
  const readSignals = mocks.getQueueSignals;
  mocks.getQueueSignals = async requests => (await readSignals(requests)).map((value, i) => queueLayoutSignals(requests[i]) ?? value);
}
if (new URLSearchParams(location.search).has('checks')) {
  Object.assign(mocks, checksMocks());
  const readSignals = mocks.getQueueSignals;
  mocks.getQueueSignals = async requests => (await readSignals(requests)).map(value => ({ ...value,
    checks: { state: 'failure', passed: 1, skipped: 1, failed: 3, running: 1, total: 6 },
    readiness: value.readiness ? { ...value.readiness, mergeState: 'BLOCKED' } : undefined,
  }));
}
// ?summary-sidebar: the Summary sidebar's stack rail and files by category (tests/conversation-browser.ts). Each PR of the
// three-PR stack has its own status: #120 failing with conflicts and waiting on your review, #121 running with changes
// requested, #122 passed and approved. Every PR also changes files of each kind, none of them Markdown: Changes renders
// Markdown through `window.markdownFixture`, which only the Markdown suite installs.
if (new URLSearchParams(location.search).has('summary-sidebar')) {
  const readSignals = mocks.getQueueSignals;
  const looks: Partial<Record<string, [import('../../lib/queue-signals').QueueSignals['checks'], Partial<NonNullable<import('../../lib/queue-signals').QueueSignals['readiness']>>]>> = {
    '120': [{ state: 'failure', passed: 4, failed: 1, running: 0, skipped: 0, total: 5 }, { mergeable: 'CONFLICTING', mergeState: 'DIRTY', reviewDecision: 'REVIEW_REQUIRED' }],
    '121': [{ state: 'pending', passed: 3, failed: 0, running: 2, skipped: 0, total: 5 }, { reviewDecision: 'CHANGES_REQUESTED', mergeState: 'BLOCKED' }],
    '122': [{ state: 'success', passed: 5, failed: 0, running: 0, skipped: 0, total: 5 }, { reviewDecision: 'APPROVED' }],
  };
  mocks.getQueueSignals = async (requests, ...rest) => (await (readSignals as (...args: unknown[]) => ReturnType<typeof readSignals>)(requests, ...rest)).map(value => {
    const look = looks[value.url.split('/').pop() ?? ''];
    return look && value.readiness ? { ...value, checks: look[0], readiness: { ...value.readiness, ...look[1] } } : value;
  });
  const readChanges = mocks.getPrChanges;
  mocks.getPrChanges = async (url: string) => {
    const changes = await readChanges(url);
    return { ...changes, files: [...changes.files,
      { path: 'tests/transport.test.ts', status: 'added' as const, additions: 40, deletions: 0, changeId: 'cat-test-v1' },
      { path: '.cursorrules', status: 'modified' as const, additions: 3, deletions: 1, changeId: 'cat-agents-v1' },
      { path: '.claude/settings.json', status: 'added' as const, additions: 12, deletions: 0, changeId: 'cat-skill-v1' },
      { path: 'docs/reconnect.svg', status: 'modified' as const, additions: 6, deletions: 2, changeId: 'cat-docs-v1' },
      { path: 'package.json', status: 'modified' as const, additions: 1, deletions: 1, changeId: 'cat-package-v1' },
      { path: '.github/workflows/ci.yml', status: 'modified' as const, additions: 4, deletions: 0, changeId: 'cat-ci-v1' },
    ] };
  };
}
if (new URLSearchParams(location.search).has('saved-signals')) {
  // Saved status ten minutes old arrives with the first snapshot only, as main sends it. GitHub never
  // answers here, so every badge on screen came from the snapshot.
  const savedAt = Date.now() - 10 * 60_000;
  const readSignals = mocks.getQueueSignals;
  const readSnapshot = mocks.workbenchSnapshot;
  mocks.getQueueSignals = () => new Promise(() => {});
  mocks.workbenchSnapshot = async (withSignals?: boolean) => {
    const queue = await readSnapshot();
    if (!withSignals) return queue;
    const members = queue.items.flatMap(item => item.subject.members.map(({ url, headSha }) => ({ url, headSha })));
    const values = (await readSignals(members)).map(value => ({ ...value, checkedAt: savedAt }));
    return { ...queue, savedSignals: { account: 'oddur', values } };
  };
  // Record the first commit that shows queue rows, before the browser paints it.
  const observer = new MutationObserver(() => {
    const rows = document.querySelectorAll('.queue-item');
    if (!rows.length) return;
    observer.disconnect();
    Object.assign(window, { firstQueueFrame: { rows: rows.length, checks: [...document.querySelectorAll('.queue-checks')].map(element => ({
      text: element.textContent, label: element.getAttribute('aria-label'), stale: element.classList.contains('is-stale'),
    })) } });
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
if (new URLSearchParams(location.search).has('merge-conflicts')) {
  // Nothing is saved, and GitHub answers only when the test lets it: the merge filter shows its loading line while rows
  // wait, until the test calls `window.mergeGate.release()`. After that every read answers at once.
  // #121 (a stack member) conflicts, #151 is DIRTY while mergeable is UNKNOWN, and GitHub never finishes #153.
  const readSignals = mocks.getQueueSignals;
  const calls: { urls: string[]; options?: import('../../lib/queue-signals').QueueSignalOptions }[] = [];
  const held: { urls: string[]; answer: () => void }[] = [];
  const gate = {
    open: false,
    /** Reads waiting for the release. */
    held: () => held.length,
    /** The PRs the held reads ask for. */
    heldUrls: () => held.flatMap(read => read.urls),
    release() {
      gate.open = true;
      for (const read of held.splice(0)) read.answer();
    },
  };
  Object.assign(window, { mergeCalls: calls, mergeGate: gate });
  const merge = (url: string) => url.endsWith('/121') ? ['CONFLICTING', 'DIRTY'] : url.endsWith('/151') ? ['UNKNOWN', 'DIRTY'] : url.endsWith('/153') ? ['UNKNOWN', 'UNKNOWN'] : ['MERGEABLE', 'CLEAN'];
  Object.assign(mocks, { getQueueSignals: async (requests: import('../../lib/queue-signals').QueueSignalRequest[], options?: import('../../lib/queue-signals').QueueSignalOptions) => {
    if (options?.cachedOnly) return [];
    calls.push({ urls: requests.map(request => request.url), options });
    if (!gate.open) await new Promise<void>(resolve => held.push({ urls: requests.map(request => request.url), answer: resolve }));
    return (await readSignals(requests)).map(value => value.readiness
      ? { ...value, readiness: { ...value.readiness, mergeable: merge(value.url)[0], mergeState: merge(value.url)[1] } }
      : value);
  } });
}
if (new URLSearchParams(location.search).has('github-sync')) {
  const { installSyncFixture } = await import('./github-sync');
  installSyncFixture(mocks, items);
}
if (new URLSearchParams(location.search).has('saved-view-sync')) {
  const { installSavedViewSync } = await import('./saved-view-sync');
  installSavedViewSync(mocks, items);
}
if (new URLSearchParams(location.search).has('github-writes')) {
  const { installGitHubWritesFixture } = await import('./github-writes');
  installGitHubWritesFixture(mocks, items);
}
if (new URLSearchParams(location.search).has('change-signals')) {
  const { installChangeSignalsFixture } = await import('./change-signals');
  installChangeSignalsFixture(mocks, items);
}
if (new URLSearchParams(location.search).has('pr-people')) {
  const { installPrPeopleFixture } = await import('./pr-people');
  installPrPeopleFixture(mocks, items);
}
if (new URLSearchParams(location.search).has('optimistic-actions')) {
  const { installOptimisticActionsFixture } = await import('./optimistic-actions');
  installOptimisticActionsFixture(mocks, items);
}
if (new URLSearchParams(location.search).has('instant-views')) {
  const { installInstantViews } = await import('./instant-views');
  installInstantViews(mocks);
}
// ?overview: the Overview suite's day of work (#390).
if (new URLSearchParams(location.search).has('overview')) {
  const { installOverviewFixture } = await import('./overview');
  installOverviewFixture(mocks, items);
}
// Main stamps every snapshot it returns. Stamp here too, after any test override, so revisions
// always describe what the override returned. Reading saved reviews for the stamp is not counted.
const stampedReads = new Set(['workbenchQueue', 'workbenchSnapshot', 'workbenchStarPrs', 'workbenchMutePrs', 'workbenchSetFilters',
  'workbenchViewAction', 'workbenchMarkPrRead', 'workbenchRenameStack', 'workbenchGroup', 'workbenchBriefing']);
const fixtureHistory = () => {
  const fixtureWindow = window as unknown as { fixtureInternalRead?: boolean };
  fixtureWindow.fixtureInternalRead = true;
  try { return Promise.resolve(mocks.listReviews()); } finally { fixtureWindow.fixtureInternalRead = false; }
};
// ?update=ready|failed shows the auto-update banner; calls are recorded in window.fixtureUpdateCalls.
const updateScenario = new URLSearchParams(location.search).get('update');
if (updateScenario) {
  const fixtureWindow = window as unknown as { fixtureUpdateCalls: string[] };
  fixtureWindow.fixtureUpdateCalls = [];
  // ?update=prerelease: a downloaded pre-release (#404).
  const readyVersion = updateScenario === 'prerelease' ? '9.9.9-beta.2' : '9.9.9';
  const status = updateScenario === 'failed'
    ? { state: 'failed' as const, version: '9.9.9', message: 'Gnosis v9.9.9 did not install. This happens when Gnosis is reopened before the update finishes installing.', releaseUrl: 'https://github.com/oddur/gnosis/releases/tag/v9.9.9' }
    : { state: 'ready' as const, version: readyVersion };
  Object.assign(mocks, {
    getUpdateStatus: () => Promise.resolve(status),
    installUpdate: () => {
      fixtureWindow.fixtureUpdateCalls.push('installUpdate');
      return Promise.resolve({ state: 'installing' as const, version: readyVersion });
    },
    openExternal: (url: string) => {
      fixtureWindow.fixtureUpdateCalls.push(url);
      return Promise.resolve();
    },
  });
}
// Share link (components/ShareLinkDialog.tsx): signed out, so the dialog opens on its sign-in step.
Object.assign(mocks, { shareStatus: () => Promise.resolve({ signedIn: false, login: null }) });
// Settings › Diagnostics › Sync health and the open PR's refresh on focus. Tests seed `window.fixtureSyncHealth` and read
// `window.fixtureFocusRefreshes` and `window.fixtureSyncHealthChecks`.
{
  type Snapshot = import('../../lib/sync-health').SyncHealthSnapshot;
  const fixtureWindow = window as unknown as { fixtureSyncHealth?: Snapshot; fixtureFocusRefreshes: string[][]; fixtureSyncHealthChecks: string[][] };
  fixtureWindow.fixtureFocusRefreshes = [];
  fixtureWindow.fixtureSyncHealthChecks = [];
  const health = (): Snapshot => fixtureWindow.fixtureSyncHealth ?? { enabled: true, active: true, checking: false, drifts: [], stale: [], runs: [], unconfirmed: 0 };
  Object.assign(mocks, {
    syncHealth: () => Promise.resolve(health()),
    checkSyncHealth: (urls: string[]) => {
      fixtureWindow.fixtureSyncHealthChecks.push(urls);
      const current = health();
      fixtureWindow.fixtureSyncHealth = { ...current, runs: [{ at: Date.now(), trigger: 'manual', sampled: 3, cost: 3, drift: current.drifts.length, stale: 0, failed: 0 }, ...current.runs] };
      return Promise.resolve(fixtureWindow.fixtureSyncHealth);
    },
    setSyncHealthEnabled: (enabled: boolean) => Promise.resolve(fixtureWindow.fixtureSyncHealth = { ...health(), enabled }),
    clearSyncHealth: () => Promise.resolve(fixtureWindow.fixtureSyncHealth = { ...health(), drifts: [], stale: [], runs: [], unconfirmed: 0 }),
    onSyncHealthChanged: () => () => {},
    diagnosticsReport: () => Promise.resolve({ kind: 'gnosis-diagnostics', version: 1, syncHealth: health() }),
    exportDiagnostics: (renderer?: unknown, options?: unknown) => {
      (window as unknown as { exportedDiagnostics: unknown }).exportedDiagnostics = renderer;
      (window as unknown as { exportedDiagnosticsOptions: unknown }).exportedDiagnosticsOptions = options;
      return Promise.resolve('/tmp/gnosis-diagnostics.json');
    },
    refreshOpenPr: (urls: string[]) => { fixtureWindow.fixtureFocusRefreshes.push(urls); },
  });
}
// Settings › Diagnostics › Conflict resolution stats (#445 item 2): the main process's counting, in memory, against the
// test's `window.conflictFixture` draft as main counts against the saved one. Tests read `window.fixtureConflictStats`.
{
  const fixtureWindow = window as unknown as {
    fixtureConflictStats: import('../../lib/conflict-stats').ConflictStats;
    conflictFixture?: import('../../lib/conflict-resolution').ConflictSession;
  };
  fixtureWindow.fixtureConflictStats = emptyConflictStats();
  Object.assign(mocks, {
    recordConflictChoice: (value: unknown) => {
      const choice = validChoice(value);
      const draft = fixtureWindow.conflictFixture;
      const event = choice && draft?.id === choice.id ? markChoice(draft, choice) : undefined;
      if (event) fixtureWindow.fixtureConflictStats = applyConflictStats(fixtureWindow.fixtureConflictStats, [event]);
    },
    conflictStats: () => Promise.resolve(structuredClone(fixtureWindow.fixtureConflictStats)),
    resetConflictStats: () => Promise.resolve((fixtureWindow.fixtureConflictStats = emptyConflictStats())),
  });
}
// Settings › Updates (#404). ?app-version=<v> is the running build and ?update-channel=prerelease the saved channel.
// Calls are recorded in window.fixtureUpdateChannelCalls.
{
  type Info = import('../../lib/types').UpdateChannelInfo;
  type Channel = import('../../lib/update-channel').UpdateChannel;
  const { upToDateMessage } = await import('../../lib/update-channel');
  const params = new URLSearchParams(location.search);
  const version = params.get('app-version') ?? '0.41.0';
  const fixtureWindow = window as unknown as { fixtureUpdateChannelCalls: string[] };
  fixtureWindow.fixtureUpdateChannelCalls = [];
  const listeners = new Set<(info: Info) => void>();
  let info: Info = { version, prerelease: version.includes('-'), channel: params.get('update-channel') === 'prerelease' ? 'prerelease' : 'stable', autoUpdate: true, lastCheck: null };
  const checked = (channel: Channel): Info['lastCheck'] => channel === 'prerelease'
    ? { at: Date.now(), outcome: 'ready', version: '0.42.0-beta.3', prerelease: true, message: 'v0.42.0-beta.3 (pre-release) is ready. Restart Gnosis to install it.' }
    : { at: Date.now(), outcome: 'up-to-date', message: upToDateMessage(channel, version) };
  Object.assign(mocks, {
    getUpdateChannel: () => Promise.resolve(info),
    setUpdateChannel: (channel: Channel) => {
      fixtureWindow.fixtureUpdateChannelCalls.push(`channel ${channel}`);
      info = { ...info, channel, lastCheck: checked(channel) };
      for (const listener of listeners) listener(info);
      return Promise.resolve(info);
    },
    checkForUpdateNow: () => {
      fixtureWindow.fixtureUpdateChannelCalls.push('check');
      info = { ...info, lastCheck: checked(info.channel) };
      return Promise.resolve(info);
    },
    onUpdateChannelChanged: (listener: (next: Info) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}
/** What tests/terminal-browser.ts's preload exposes: the app's terminal IPC and Local work reads, on a real worktree. */
interface TerminalFixtureBridge {
  folder: string;
  repo: import('../../lib/local-work').LocalWorkRepo;
  openTerminal: Window['electronAPI']['openTerminal'];
  listTerminals: Window['electronAPI']['listTerminals'];
  attachTerminal: Window['electronAPI']['attachTerminal'];
  writeTerminal: Window['electronAPI']['writeTerminal'];
  resizeTerminal: Window['electronAPI']['resizeTerminal'];
  closeTerminal: Window['electronAPI']['closeTerminal'];
  onTerminalOutput: Window['electronAPI']['onTerminalOutput'];
  onTerminalExit: Window['electronAPI']['onTerminalExit'];
  onTerminalActivity: Window['electronAPI']['onTerminalActivity'];
  changes: Window['electronAPI']['getLocalWorkChanges'];
  state: Window['electronAPI']['getLocalWorkState'];
  bases: Window['electronAPI']['getLocalWorkBases'];
  file: (request: import('../../lib/pr-changes').PrFileRequest) => Promise<unknown>;
}
// Local work (docs/local-work.md): two linked clones with worktrees in every state the sidebar shows.
if (new URLSearchParams(location.search).has('local-work')) {
  const head = (c: string) => c.repeat(40);
  const clean = { changed: 0, untracked: 0, conflicted: 0 };
  const localWork: import('../../lib/local-work').LocalWorkSnapshot = {
    refreshing: false,
    checkedAt: Date.now(),
    repos: [
      { repo: 'klang/engine', clonePath: '/Users/dev/src/engine', remote: 'origin', defaultBranch: 'origin/main', checkedAt: Date.now(), worktrees: [
        { path: '/Users/dev/src/engine', branch: 'main', head: head('a'), main: true, detached: false, status: { ...clean, oid: head('a'), branch: 'main', upstream: 'origin/main', ahead: 0, behind: 2 }, base: { ref: 'origin/main', ahead: 0, behind: 2 } },
        { path: '/Users/dev/src/engine-wt/command-queue', branch: 'command-queue-backpressure', head: head('b'), main: false, detached: false, status: { ...clean, oid: head('b'), branch: 'command-queue-backpressure', upstream: 'origin/command-queue-backpressure', ahead: 3, behind: 0, changed: 2 }, base: { ref: 'origin/main', ahead: 5, behind: 0 } },
        { path: '/Users/dev/src/engine-wt/retry-limits', branch: 'retry-limits', head: head('c'), main: false, detached: false, status: { ...clean, oid: head('c'), branch: 'retry-limits', untracked: 1 }, base: { ref: 'origin/main', ahead: 2, behind: 1 } },
        { path: '/private/tmp/agent-7f3a', head: head('d'), main: false, detached: true, locked: '', status: { ...clean, oid: head('d'), changed: 4 }, base: { ref: 'origin/main', ahead: 1, behind: 0 } },
        // Phase 3: PR #150's head branch, with work not on GitHub yet.
        { path: '/Users/dev/src/engine-wt/fix-0', branch: 'fix-0', head: head('2'), main: false, detached: false, status: { ...clean, oid: head('2'), branch: 'fix-0', upstream: 'origin/fix-0', ahead: 2, behind: 0, changed: 1 }, base: { ref: 'origin/main', ahead: 4, behind: 0 } },
        { path: '/Users/dev/src/engine-wt/docs-refresh', branch: 'docs-refresh', head: head('e'), main: false, detached: false, status: { ...clean, oid: head('e'), branch: 'docs-refresh', upstream: 'origin/docs-refresh', ahead: 0, behind: 0 }, base: { ref: 'origin/main', ahead: 0, behind: 4 } },
        { path: '/Users/dev/src/engine-wt/gone', branch: 'gone', head: head('f'), main: false, detached: false, prunable: 'gitdir file points to non-existent location' },
      ] },
      { repo: 'klang/tools', clonePath: '/Users/dev/src/tools', remote: 'origin', defaultBranch: 'origin/main', checkedAt: Date.now(), worktrees: [
        { path: '/Users/dev/src/tools', branch: 'main', head: head('1'), main: true, detached: false, status: { ...clean, oid: head('1'), branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 }, base: { ref: 'origin/main', ahead: 0, behind: 0 } },
      ] },
    ],
  };
  // Last activity, for the sidebar's order: the most recent five show, detached ones fold.
  const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;
  const activity: Partial<Record<string, number>> = { 'command-queue': 2, 'agent-7f3a': 5, 'fix-0': 10, 'retry-limits': 60, 'docs-refresh': 2 * 1440, engine: 3 * 1440 };
  for (const worktree of localWork.repos[0].worktrees) {
    const minutes = activity[worktree.path.split('/').pop() ?? ''];
    if (minutes !== undefined) worktree.activity = minutesAgo(minutes);
  }
  // ?local-work-many: a clone with many agents' worktrees, as a busy machine has. Some sit in the clone's ignored
  // .claude/worktrees folder, some are detached bt.agent-* checkouts.
  if (new URLSearchParams(location.search).has('local-work-many'))
    for (let i = 0; i < 34; i++) {
      const kind = i % 3;
      const name = kind === 0 ? `agent-${i}` : kind === 1 ? `bt.agent-${i.toString(16)}` : `feature-${i}`;
      localWork.repos[0].worktrees.push({
        path: kind === 0 ? `/Users/dev/src/engine/.claude/worktrees/${name}` : `/Users/dev/src/engine-wt/${name}`,
        ...(kind === 1 ? {} : { branch: kind === 0 ? `agent/${name}` : `lane/${name}` }),
        head: head('9'),
        main: false,
        detached: kind === 1,
        ...(kind === 0 ? { ignored: true } : {}),
        status: { ...clean, oid: head('9'), ...(i % 4 === 0 ? { changed: 2 } : {}) },
        base: { ref: 'origin/main', ahead: i % 5, behind: 0 },
        activity: minutesAgo(30 + i * 37),
      });
    }
  // The fixture's PRs date from 2026-10-22: keep them listed, so PR #150's row shows its local badge (phase 3).
  if (!sessionStorage.getItem('fixture-inactivity-days')) prefs = { ...prefs, prInactivityDays: 0 };
  // With ?overview, the Overview's PR #321 has local work too, so its Overview row shows the badge.
  if (new URLSearchParams(location.search).has('overview'))
    localWork.repos[0].worktrees.push({ path: '/Users/dev/src/engine-wt/branch-321', branch: 'branch-321', head: head('3'), main: false, detached: false, status: { ...clean, oid: head('3'), branch: 'branch-321', upstream: 'origin/branch-321', ahead: 0, behind: 0, untracked: 2 }, base: { ref: 'origin/main', ahead: 1, behind: 0 } });
  const fixtureLocalWork = { refreshes: [] as string[], requests: [] as unknown[], commitRequests: [] as unknown[], state: 'disk-1' };
  Object.assign(window, { fixtureLocalWork });
  // A worktree's changes, as main's Local work reader returns them (src/local-work-changes.ts).
  const localChanges = (request: import('../../lib/local-work-base').LocalChangesRequest): import('../../lib/local-work-base').LocalChanges => {
    fixtureLocalWork.requests.push(request);
    const branch = request.scope === 'branch';
    const from = branch ? (request.base.kind === 'commit' ? request.base.sha : head('9')) : head('b');
    const baseLabel = !branch ? 'HEAD' : request.base.kind === 'commit' ? (request.base.label ?? request.base.sha.slice(0, 7)) : request.base.kind === 'branch' ? request.base.ref : request.base.kind === 'pr' ? `${request.base.branch} (PR #${request.base.number})` : 'origin/main';
    // After the disk changes (state disk-2) and a Refresh, worker.ts reads 37: same revision, new change id.
    const edited = fixtureLocalWork.state !== 'disk-1';
    const worker = { path: 'src/worker.ts', status: 'modified' as const, additions: 1, deletions: 1, changeId: edited ? 'local-worker-v2' : 'local-worker-v1', blobSha: head(edited ? '3' : '7'), patch: `@@ -33,7 +33,7 @@\n const value32 = 32;\n const value33 = 33;\n const value34 = 34;\n-const value35 = 35;\n+const value35 = ${edited ? 37 : 36};\n const value36 = 36;\n const value37 = 37;\n const value38 = 38;` };
    // ?local-symbols: store.ts with changed symbols too, for the symbol walk and since-viewed lines on a worktree.
    // With a function moved from one file to another (#398), as the PR fixture's zmoves pair.
    const symbols = new URLSearchParams(location.search).has('local-symbols')
      ? [localSymbolsFile(edited), ...treeSymbolsFiles.filter((file) => file.path.startsWith('src/zmoves/')).map((file, index) => ({ ...file, blobSha: String(index + 1).repeat(40) }))]
      : [];
    const files = branch
      ? [worker, { path: 'src/new.ts', status: 'added' as const, additions: 2, deletions: 0, changeId: 'local-new-v1', blobSha: head('6') }, { path: 'src/old.ts', status: 'deleted' as const, additions: 0, deletions: 2, changeId: 'local-old-v1' }, ...symbols]
      : [worker, ...symbols];
    const url = `local:${request.path}#worktree`;
    const localBranch = localWork.repos.flatMap((repo) => repo.worktrees).find((worktree) => worktree.path === request.path)?.branch ?? 'command-queue-backpressure';
    return {
      version: 1, url, comparisonBase: from, fetchedAt: Date.now(), files,
      metadata: { ...members[0], url, title: localBranch, description: '', headBranch: localBranch, baseBranch: baseLabel, baseSha: from, headSha: head(branch ? '5' : '4'), headRepo: request.repo, baseRepo: request.repo, changedFileCount: files.length, commitCount: 3 },
      local: { repo: request.repo, path: request.path, scope: request.scope, base: request.base, baseLabel, from, head: head('b'), branch: localBranch, state: fixtureLocalWork.state, totalFiles: files.length, warnings: [] },
    };
  };
  Object.assign(mocks, {
    getLocalWorkChanges: (request: import('../../lib/local-work-base').LocalChangesRequest) => Promise.resolve(localChanges(request)),
    getLocalWorkState: () => Promise.resolve(fixtureLocalWork.state),
    getLocalWorkBases: () => Promise.resolve({ defaultBranch: 'origin/main', parent: { branch: 'retry-limits', ahead: 1 }, commits: [
      { sha: head('b'), subject: 'Bound the command queue', date: date },
      { sha: head('8'), subject: 'Measure queue depth', date: date },
    ] }),
    // The Commits tab (docs/local-work.md, iteration 3): two commits since origin/main, the newest with a body.
    getLocalWorkCommits: (request: import('../../lib/local-commits').LocalCommitsRequest): Promise<import('../../lib/local-commits').LocalCommits> => {
      fixtureLocalWork.commitRequests.push(request);
      const commit = (sha: string, parent: string, message: string, minutes: number) => ({
        sha, message, parents: [parent], url: '', verified: false, author: { name: 'Dana Dev' }, committer: 'Dana Dev',
        authoredAt: new Date(Date.now() - minutes * 60_000).toISOString(), committedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
      });
      const listed = localWork.repos.flatMap((repo) => repo.worktrees).find((worktree) => worktree.path === request.path);
      return Promise.resolve({
        url: `local:${request.path}#worktree`, repo: request.repo, path: request.path, base: request.base, baseLabel: 'origin/main',
        from: head('9'), head: head('b'), ...(listed?.branch ? { branch: listed.branch } : {}),
        commits: [
          commit(head('8'), head('9'), 'Measure queue depth', 90),
          commit(head('b'), head('8'), 'Bound the command queue\n\nDrop new work once 64 commands wait.\n<b>Not markup</b> stays text.', 20),
        ],
        total: 2, uncommitted: listed?.status?.changed ?? 0, state: fixtureLocalWork.state, warnings: [],
      });
    },
    getLocalWorkCommit: (request: import('../../lib/local-commits').LocalCommitRequest): Promise<import('../../lib/pr-changes').PrChanges> => {
      const { selection } = request;
      const url = `local:${request.path}#worktree`;
      const parent = selection.firstSha === head('8') ? head('9') : head('8');
      const queue = { path: 'src/queue.ts', status: 'modified' as const, additions: 1, deletions: 1, changeId: 'commit-queue', blobSha: head('c'), patch: '@@ -1,3 +1,3 @@\n export const queue = [];\n-export const limit = 10;\n+export const limit = 64;\n export function push() {}' };
      const metrics = { path: 'src/metrics.ts', status: 'added' as const, additions: 2, deletions: 0, changeId: 'commit-metrics', blobSha: head('d'), patch: '@@ -0,0 +1,2 @@\n+export const depth = 0;\n+export const max = 64;' };
      const files = selection.firstSha === head('8') && selection.lastSha === head('8') ? [metrics] : selection.firstSha === head('8') ? [metrics, queue] : [queue];
      return Promise.resolve({
        version: 1, url, comparisonBase: parent, comparison: selection, fetchedAt: Date.now(), files,
        metadata: { ...members[0], url, title: 'command-queue-backpressure', description: '', baseSha: parent, headSha: selection.lastSha, headRepo: request.repo, baseRepo: request.repo, changedFileCount: files.length, commitCount: 0 },
      });
    },
    getLocalWork: () => Promise.resolve(localWork),
    refreshLocalWork: (reason: string) => {
      fixtureLocalWork.refreshes.push(reason);
      return Promise.resolve(localWork);
    },
    onLocalWorkChanged: () => () => {},
  });
  const fixtureContents = mocks.getPrChangeFile;
  // The versions of worktree files the reader viewed (lib/local-viewed.ts), as main's store keeps them: by blob SHA.
  const viewedTexts = new Map<string, string>();
  const viewedEntries = new Map<string, import('../../lib/local-viewed').LocalViewedListed>();
  Object.assign(fixtureLocalWork, { viewed: viewedEntries });
  Object.assign(mocks, {
    getPrChangeFile: (request: import('../../lib/pr-changes').PrFileRequest) => {
      // A commit of the Commits tab: both sides from Git objects, never the working tree.
      if (request.url.startsWith('local:') && request.comparison && request.path === 'src/queue.ts') {
        const text = (limit: number) => `export const queue = [];\nexport const limit = ${limit};\nexport function push() {}\n`;
        return Promise.resolve({ before: { kind: 'text' as const, content: text(10) }, after: { kind: 'text' as const, content: text(64) } });
      }
      if (request.url.startsWith('local:') && request.path === 'src/symbols/store.ts') {
        const edited = request.expectedBlobSha === 'd'.repeat(40) || (!request.expectedBlobSha && fixtureLocalWork.state !== 'disk-1');
        return Promise.resolve(localSymbolsContents(edited));
      }
      if (!request.url.startsWith('local:') || request.path !== 'src/worker.ts') return fixtureContents(request);
      const before = Array.from({ length: 90 }, (_, i) => `const value${i} = ${i};`).join('\n');
      const value = fixtureLocalWork.state !== 'disk-1' ? 37 : 36;
      return Promise.resolve({ before: { kind: 'text' as const, content: before }, after: { kind: 'text' as const, content: before.replace('value35 = 35', `value35 = ${value}`) } });
    },
    getLocalViewedHistory: (url: string) => Promise.resolve([...viewedEntries.values()].filter((entry) => entry.url === url)),
    saveLocalViewed: async (entry: import('../../lib/local-viewed').LocalViewedSave) => {
      const read = (await mocks.getPrChangeFile({ url: entry.url, path: entry.path, baseSha: entry.baseSha, headSha: entry.headSha, expectedBlobSha: entry.sha })) as import('../../lib/pr-changes').PrFileContents;
      if (read.after.kind === 'text') viewedTexts.set(entry.sha, read.after.content);
      viewedEntries.set(entry.content, { content: entry.content, url: entry.url, path: entry.path, sha: entry.sha, at: Date.now(), kept: viewedTexts.has(entry.sha) });
      return viewedTexts.has(entry.sha);
    },
    readLocalViewed: (sha: string) => Promise.resolve(viewedTexts.get(sha)),
  });
  // tests/terminal-browser.ts: real shells in a synthetic repository, through that suite's preload. Its worktree is
  // listed beside the fixture's; its terminals, state and Changes come from the suite's main, which runs the app's
  // terminal service and Local work reader on it.
  const terminalFixture = (window as unknown as { terminalFixture?: TerminalFixtureBridge }).terminalFixture;
  if (terminalFixture) {
    localWork.repos.push({ ...terminalFixture.repo, checkedAt: Date.now(), worktrees: terminalFixture.repo.worktrees.map((worktree) => ({ ...worktree, activity: Date.now() })) });
    const mine = (path: string) => path === terminalFixture.folder;
    const { getLocalWorkChanges, getLocalWorkState, getLocalWorkBases, getPrChangeFile } = mocks as unknown as Record<string, (...args: never[]) => Promise<unknown>>;
    Object.assign(mocks, {
      openTerminal: terminalFixture.openTerminal,
      listTerminals: terminalFixture.listTerminals,
      attachTerminal: terminalFixture.attachTerminal,
      writeTerminal: terminalFixture.writeTerminal,
      resizeTerminal: terminalFixture.resizeTerminal,
      closeTerminal: terminalFixture.closeTerminal,
      onTerminalOutput: terminalFixture.onTerminalOutput,
      onTerminalExit: terminalFixture.onTerminalExit,
      onTerminalActivity: terminalFixture.onTerminalActivity,
      getLocalWorkChanges: (request: import('../../lib/local-work-base').LocalChangesRequest) =>
        mine(request.path) ? terminalFixture.changes(request) : getLocalWorkChanges(request as never),
      getLocalWorkState: (repo: string, path: string) => (mine(path) ? terminalFixture.state(repo, path) : getLocalWorkState(repo as never, path as never)),
      getLocalWorkBases: (repo: string, path: string) => (mine(path) ? terminalFixture.bases(repo, path) : getLocalWorkBases(repo as never, path as never)),
      getPrChangeFile: (request: import('../../lib/pr-changes').PrFileRequest, ...rest: unknown[]) =>
        request.url === `local:${terminalFixture.folder}#worktree` ? terminalFixture.file(request) : getPrChangeFile(request as never, ...(rest as never[])),
    });
  }
  // A saved explanation of the command-queue worktree (docs/local-work.md, item 6), with files left out for privacy
  // and by you. `local-explained` shows it; the worktree's state then differs, so the banner counts what changed.
  if (new URLSearchParams(location.search).has('local-explained')) {
    const folder = '/Users/dev/src/engine-wt/command-queue';
    const url = `local:${folder}#worktree`;
    const changes = localChanges({ repo: 'klang/engine', path: folder, scope: 'branch', base: { kind: 'default' } });
    fixtureLocalWork.requests.length = 0;
    const explained: ReviewGuide = {
      ...review,
      reviewId: 'local-explained-review',
      prUrl: url,
      prTitle: 'command-queue-backpressure',
      prDescription: 'Local work on command-queue-backpressure, compared with origin/main.',
      snapshot: undefined,
      local: {
        repo: 'klang/engine', path: folder, base: { kind: 'default' }, baseLabel: 'origin/main', from: changes.local.from,
        head: changes.local.head, branch: 'command-queue-backpressure', state: 'disk-0',
        // src/new.ts was edited and src/old.ts restored since: two files changed.
        files: [{ path: 'src/worker.ts', changeId: 'local-worker-v1' }, { path: 'src/new.ts', changeId: 'local-new-v0' }, { path: 'src/old.ts', changeId: 'local-old-v1' }, { path: 'src/gone.ts', changeId: 'local-gone-v1' }],
        leftOut: [
          { path: '.env.local', reason: 'Secret-like file name (.env*)', privacy: true },
          { path: 'scripts/deploy.sh', reason: 'Looks like it contains a GitHub token', privacy: true },
          { path: 'CHANGELOG.md', reason: 'Excluded by you' },
        ],
      },
    };
    // ?local-symbols too: the explanation was written after store.ts's edit (its bytes are blob d), and covers its
    // added() hunk, so its diff marks the lines changed since the reader viewed the earlier version.
    if (new URLSearchParams(location.search).has('local-symbols')) {
      const store = localSymbolsFile(true);
      const last = store.patch?.slice((store.patch.lastIndexOf('\n@@') + 1)) ?? '';
      const [hunkHeader, ...lines] = last.split('\n');
      const base = review.slides[0];
      Object.assign(explained, {
        baseSha: head('9'), headSha: head('5'),
        changedFiles: [{ filename: store.path, status: 'modified', additions: store.additions, deletions: store.deletions }],
        slides: [{ ...base, title: 'Replace gone with added', narrative: 'The store drops `gone` and adds `added`, which returns early on a random draw.', diffHunks: [{ ...base.diffHunks[0], filePath: store.path, hunkHeader, content: lines.join('\n'), renderedHtml: '' }], affectedFiles: [store.path], fileSummaries: [], inlineExplanations: [], explainer: undefined, reviewChecks: [] }],
      });
      explained.local?.files.push({ path: store.path, changeId: 'local-store-v2', blobSha: store.blobSha });
    }
    const entry: ReviewHistoryEntry = { id: 'local-explained-review', prTitle: explained.prTitle, prUrl: url, author: '', savedAt: date, riskLevel: 'medium', status: 'completed', summary: review.summary };
    const listReviews = mocks.listReviews;
    const loadReview = mocks.loadReview;
    const getExplanationSetup = mocks.getExplanationSetup;
    Object.assign(mocks, {
      listReviews: async () => [...(await listReviews()), entry],
      loadReview: (id: string) => (id === entry.id ? Promise.resolve(explained) : loadReview(id)),
      getExplanationSetup: async (request: GenerateReviewRequest) => {
        if (!request.localWork) return getExplanationSetup(request);
        const file = (filename: string, privacy?: string) => ({
          ...explanationFile({ filename, status: 'added', additions: 3, deletions: 0 }, filename, `local:${folder}`),
          ...(privacy ? { privacy } : {}),
        });
        return {
          title: 'command-queue-backpressure', repository: `local:${folder}`, restored: false, localState: fixtureLocalWork.state,
          options: normalizeExplanationOptions({}),
          files: [file('src/worker.ts'), file('src/new.ts'), file('src/old.ts'), file('.env.local', 'Secret-like file name (.env*)'), file('scripts/deploy.sh', 'Looks like it contains a GitHub token'), file('assets/logo.bin', 'Could not be checked for secrets (binary, large, or unreadable)')],
        };
      },
    });
  }
}
// ?conflict-fixture: the Conflicts view with canned conflicts, opened at once (tests/fixtures/conflict-fixture.ts).
const conflictFixtureMode = new URLSearchParams(location.search).get('conflict-fixture');
if (conflictFixtureMode !== null) {
  const { conflictFixtureMocks, openConflictFixture } = await import('./conflict-fixture');
  Object.assign(mocks, conflictFixtureMocks(conflictFixtureMode));
  // Open it as soon as the app listens for Resolve conflicts… (src/App.tsx).
  const listen = window.addEventListener.bind(window);
  window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    listen(type, listener, options);
    if (type !== 'gnosis-resolve-conflicts') return;
    window.addEventListener = listen;
    queueMicrotask(openConflictFixture);
  }) as typeof window.addEventListener;
}
// tests/open-in-worktree-browser.ts: a synthetic clone linked as klang/engine. Local work and Open in worktree run in
// that suite's main on it (the app's services), reached through its preload. Worktrees under its folder read from there.
const worktreeFixture = (window as unknown as { worktreeFixture?: Record<string, unknown> & { root: string } }).worktreeFixture;
if (worktreeFixture) {
  const { root, changes, state, bases, file, ...api } = worktreeFixture as Record<string, (...args: never[]) => Promise<unknown>> & { root: string };
  const mine = (path: unknown) => typeof path === 'string' && path.startsWith(root);
  const { getLocalWorkChanges, getLocalWorkState, getLocalWorkBases, getPrChangeFile } = mocks as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  if (!sessionStorage.getItem('fixture-inactivity-days')) prefs = { ...prefs, prInactivityDays: 0 };
  Object.assign(mocks, api, {
    runWorktreeSetup: () => Promise.resolve(undefined),
    getLocalWorkChanges: (request: { path: string }) => (mine(request.path) ? changes(request as never) : getLocalWorkChanges(request)),
    getLocalWorkState: (repo: string, path: string) => (mine(path) ? state(repo as never, path as never) : getLocalWorkState(repo, path)),
    getLocalWorkBases: (repo: string, path: string) => (mine(path) ? bases(repo as never, path as never) : getLocalWorkBases(repo, path)),
    getPrChangeFile: (request: { url: string }, ...rest: unknown[]) =>
      request.url.startsWith(`local:${root}`) ? file(request as never) : getPrChangeFile(request, ...rest),
  });
}
// tests/find-in-page-browser.ts: the app's find bar and Chromium's find in page, through that suite's preload
// (src/find-page-api.ts) and main (src/find-bar.ts). Elsewhere there is none, and ⌘F does nothing.
Object.assign(mocks, { find: (window as unknown as { findFixture?: import('../../lib/find-in-page').FindPageApi }).findFixture });
const fixtureFileContents = mocks.getPrChangeFile;
Object.defineProperty(window, 'electronAPI', {
  value: new Proxy(mocks, {
    get: (target, key) => {
      const value: unknown = key in target ? target[key as keyof typeof target] : () => Promise.resolve();
      if (typeof key !== 'string' || !stampedReads.has(key) || typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        const result = await (value as (...values: unknown[]) => unknown)(...args);
        const queue = result as WorkbenchQueue | undefined;
        return queue && Array.isArray(queue.items) ? stampQueue(queue, await fixtureHistory().catch(() => undefined)) : result;
      };
    },
  }),
});
// The app applies the saved theme preference at startup (src/renderer.tsx); so does the fixture, once it is set.
if (fixtureTheme()) applyTheme(prefs.theme);
if (!new URLSearchParams(location.search).has('keep-progress')) localStorage.clear();
// The Overview is the default home tab (#390). Suites written for the queue open the queue, as a reader who last
// chose it would; ?overview opens the default.
if (!new URLSearchParams(location.search).has('overview') && localStorage.getItem('gnosis-home-tab:v1') === null) localStorage.setItem('gnosis-home-tab:v1', 'queue');
const tabSession = sessionStorage.getItem('fixture-workspace-tabs');
if (tabSession) {
  localStorage.setItem('gnosis-workspace-tabs:v1:oddur', tabSession);
  sessionStorage.removeItem('fixture-workspace-tabs');
}
const { renderDiffHunk } = await import('../../lib/highlight');
for (const topic of review.slides)
  for (const hunk of topic.diffHunks)
    hunk.renderedHtml = await renderDiffHunk(
      hunk.content,
      hunk.language,
      polishScenario ? 'aurora-x' : 'github-dark',
      hunk.hunkHeader
    );
const { initializeDiffHighlighter } = await import('../../lib/diff-highlighter');
initializeDiffHighlighter(prefs);
initializeChecksView(prefs);
const { App } = await import('../../src/App');
const root = document.getElementById('root');
if (root) {
  if (new URLSearchParams(location.search).has('hardening')) {
    const { HardeningFixture } = await import('./hardening');
    createRoot(root).render(<HardeningFixture />);
  } else if (new URLSearchParams(location.search).has('workspace-benchmark')) {
    const metrics = { commits: 0, duration: 0 };
    Object.assign(window, { tabProfile: metrics });
    createRoot(root).render(
      <Profiler
        id="tabs"
        onRender={(_id, _phase, duration) => {
          metrics.commits++;
          metrics.duration += duration;
        }}
      >
        <App />
      </Profiler>
    );
  } else createRoot(root).render(<App />);
}

function visibleFixtureItems() {
  return items.flatMap(item => {
    if (polishScenario && item.briefing?.status === 'paused') {
      item = { ...item, briefing: { ...item.briefing, pauseDetail: automaticBriefingBlock(item.subject, prefs, prefs.briefingDailyLimit ?? 10, {}) } };
    }
    const subject = withoutMutedMembers(item.subject, fixtureMutedUrls());
    if (!subject || !matchesPrInactivity(subject, normalizePrInactivityDays(prefs.prInactivityDays), Date.now(), new Set(fixtureStars.map(entry => entry.member.url)))) return [];
    if (subject === item.subject) return [item];
    return [{ ...item, subject, briefing: undefined, review: item.review && !isMutedReview(item.review, fixtureMutedUrls()) ? item.review : undefined, starred: subject.members.some(m => fixtureStars.some(e => e.member.url === m.url)) }];
  }).flatMap(item => { const next = applySnoozes(item, fixtureSnoozes.urls(), fixtureSnoozes.backs()); return next ? [next] : []; });
}
/** Browser checks wake a snoozed PR as an observation would: it comes back unread, with its reason. */
(window as unknown as { fixtureSnoozeWake: (url: string, reason: import('../../lib/snooze').WakeReason, minutesAgo?: number) => string[] }).fixtureSnoozeWake = (url, reason, minutesAgo) => {
  const urls = fixtureSnoozes.wake(url, reason, minutesAgo);
  for (const item of items) if (item.subject.members.some(member => urls.includes(member.url)))
    item.unreadUrls = [...new Set([...(item.unreadUrls ?? []), ...item.subject.members.filter(member => urls.includes(member.url)).map(member => member.url)])];
  window.dispatchEvent(new CustomEvent('fixture-workbench-change'));
  return urls;
};
