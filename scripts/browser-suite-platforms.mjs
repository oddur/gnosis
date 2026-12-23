// Which browser suites can behave differently on macOS or Windows than on Linux. On a pull request with `full-ci` (or
// `native-ci`), the macOS and Windows browser jobs run only the OS-sensitive suites; Linux runs every suite. Pushes to
// main, manual runs and the nightly run keep every suite on every platform. See "Browser suites per platform" in
// docs/continuous-integration.md.
//
// Every CI suite is in exactly one of the two lists: tests/browser-suite-registration.test.ts fails for a suite in
// neither. The renderer in these suites always sees the fixture's platform, 'darwin' (tests/fixtures/workbench.tsx),
// and main is mocked, so the app's own `platform === 'darwin'` branches run the same everywhere. What differs per host
// is Chromium and the window system: the window size the screen allows (the macOS and Windows runners clamp a 1280px
// window to about 1024px), font metrics, classic or overlay scrollbars, window focus, native input events (modifier
// keys, mouse buttons, wheel and swipe), worker and child processes, and timing on slower runners. A suite is
// OS-sensitive when its checks depend on one of those, or when it failed on one platform only in recent runs.

/**
 * The OS-sensitive suites, each with the reason. These also run on macOS and Windows on a pull request.
 *
 * @type {Record<string, string>}
 */
export const OS_SENSITIVE_SUITES = {
  // Native input
  'navigation-history': 'mouse back and forward buttons and the history modifier keys, through native input events',
  'quick-edits': 'the test picks ⌘ or Ctrl by the host platform',
  triage: 'the test picks the modifier by the host platform',
  'workspace-tabs': '⌘/Ctrl tab shortcuts through native key events, and window focus',
  'tree-symbols': 'modifier clicks through native input events, and focus',
  'find-in-page': '⌘F through native key events, a view over the window, and focus moving between the two',
  'multi-selection': 'modifier-click selection; failed on Windows only in recent runs',
  'pr-actions': 'modifier shortcuts through native key events, and focus',
  'open-in-editor': 'modifier shortcuts; failed on Windows only in recent runs',
  terminal: 'real shells through node-pty: a PTY on macOS and Linux, ConPTY and PowerShell on Windows',
  'open-in-worktree': 'real git worktrees, folder paths and file removal on each file system',
  mermaid: 'native wheel events: a sideways swipe pans, a vertical wheel scrolls; wheel deltas differ per OS',
  // The window size the screen allows (macOS and Windows runners clamp a 1280px window to about 1024px)
  default: 'window sizes and layout at 1280px, which the macOS and Windows screens clamp',
  'layout-consistency': 'toolbar wrapping, which the clamped window and font metrics change (#330)',
  resize: 'real window resizes; style recalcs per step depend on the accessibility tree the macOS and Windows runners keep (#661)',
  'moved-symbols': 'move notes wrap in the clamped window (#460)',
  'entity-badges': 'badge truncation in the clamped window (#460)',
  changes: 'the Changes toolbar wrapped on Windows only (#330); scrollbar widths',
  d2: 'a short window puts the diagram below the fold (#330)',
  'conflict-resolution': 'font metrics set the panel height (#538), content size, and a real git merge-file',
  // Window frame, titlebar and the clamped screen, with a host-specific workaround in the test
  'workspace-tabs-hardening': 'titlebar drag-region geometry at 1100px; sizes the page because of the Windows border',
  'shell-hardening': 'titlebar controls; sizes the page because the Windows frame is part of the outer size',
  'queue-metadata': 'checks rows at 1024x677; Windows runners leave less room than 677px of content',
  suggestions: 'lays out for CI desktops narrower than the window (Windows: 1024px); Drafts moves into the ⋯ menu',
  'pr-summary': 'a screen that clamps the window below 1100px shows the details as a strip',
  'saved-view-sync': 'reads each stop where a small screen clamps the window (the Windows runner)',
  commands: 'command palette resize and zoom (a Windows-only ordering fix); a smoke suite for macOS and Windows',
  // Fonts and scrollbars
  typography: 'font metrics and zoom',
  'diff-gaps': 'classic and overlay scrollbar widths in code-width estimates (#538, #612)',
  'header-stability': 'header geometry with the platform scrollbar',
  'syntax-scope': 'sticky headers while scrolling; macOS- and Windows-only failures (#612, #637)',
  // Focus, timing and memory on the native runners
  'instant-views': 'intent prediction waits for a focused window, which the macOS runner lacks (#367)',
  preload: 'row hover and window focus on the macOS runner (#367, #372)',
  'comment-typing': 'real pointer clicks and key timing (#367)',
  'interaction-perf': 'input delay probes; macOS-only fixes (#370, #372, #576)',
  polish: 'failed on the macOS runner only (#388)',
  feedback: 'a host-platform branch in its window capture; macOS and Windows fixes (#367, #370, #460)',
  conversation: 'a host-platform branch in its window capture',
  'pr-people-labels': 'a host-platform branch in its window capture; failed on macOS only in recent runs',
  'markdown-review': 'runs the markdown review worker, with file paths',
  // Failed on one platform only in recent runs
  explainer: 'sandboxed explainer frames; failed on macOS only in recent runs',
  'explanation-parity': 'failed on macOS only in recent runs',
  'diagram-exploration': 'failed mostly on macOS in recent runs',
  breadcrumbs: 'failed mostly on macOS in recent runs',
  'breadcrumb-nav': 'failed on macOS and Windows, never on Linux, in recent runs',
};

/**
 * The suites that run the same on every platform: on a pull request, only Linux runs them.
 *
 * @type {string[]}
 */
export const OS_AGNOSTIC_SUITES = [
  // Export as HTML: a file:// page with no network, checked by structure only.
  'explanation-export',
  // Its heap-MB budgets are report-only and its leak gate has a margin for the macOS runner's GC (#388); the rest is
  // structural. It still runs on macOS and Windows on main.
  'renderer-heap',
  'schema-diff',
  // Mermaid drawings and a dialog, checked by structure only.
  'dependency-graph',
  'sidebar',
  'response-filter',
  'feedback-inline',
  'loading-states',
  'workflow-graph',
  'review-evidence',
  'agent-brief',
  'local-clones',
  'repository-settings',
  'stack-merge-details',
  'stack-conflict-plan',
  'github-sync-push',
  'change-signals',
  'folder-viewed',
  'highlighter-settings',
  'moved-files',
  'inspection-scroll',
  'stack-changes',
  'ftue',
  'harness-environment',
  'comment-editor',
  'chat',
  'diff-speed',
  'stack-layout',
  'stack-hierarchy',
  'stack-overview',
  'checks',
  'split-diff',
  'threads',
  'images',
  'onboarding',
  'auth',
  'hardening',
  'performance',
  'authors',
  'commits',
  'explanation',
  'explanation-options',
  'diff-context',
  'noise-filter',
  'readiness',
  'stars',
  'mutes',
  'inactivity',
  'sync',
  'sync-health',
  'usage-report',
  'since-review',
  'cache-reset',
  'setup-hardening',
  'inspection-hardening',
  'selections',
  'lfs',
  'merged-state',
  'pr-state-icons',
  'github-writes',
  'optimistic-actions',
  'context-menus',
  'review-entry-points',
  'unread',
  'notifications',
  'deep-links',
  'menubar',
  'update-banner',
  'preload-activity',
  'ai-job-activity',
  'sorting',
  'label-filter',
  'file-filters',
  'pr-badge-previews',
  'target-branch',
  'illustrations',
  'explanation-diagrams',
  'mechanisms',
  'snooze',
  'overview',
  'overview-starred',
  'queue-grouping',
  'suggestion-apply',
  'suggestions-chat',
];

/**
 * The suites the macOS and Windows jobs run on a pull request: the OS-sensitive ones, and any suite in neither list,
 * so an unclassified suite still runs everywhere (the registration test fails for it).
 *
 * @template {{ key: string }} T
 * @param {T[]} suites
 * @returns {T[]}
 */
export function osSensitiveSuites(suites) {
  const agnostic = new Set(OS_AGNOSTIC_SUITES);
  return suites.filter((suite) => !agnostic.has(suite.key));
}
