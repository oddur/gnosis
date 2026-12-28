import type { GitHubTokenKind } from '../lib/github-access';
import type { WorkbenchQueueDelta } from '../lib/workbench-delta';
import type { AppUpdateStatus } from './update-state';
import type { WorkbenchRevisions } from '../lib/workbench-revision';
import type { WorkflowRuns, WorkflowGraph, WorkflowGraphInput } from '../lib/workflow-graph';
import type { CheckHistory, CheckHistoryRequest } from '../lib/check-estimates';
import type { GitHubSyncInterest, GitHubSyncEvent } from '../lib/github-sync';
import type { GitHubWriteEvent } from '../lib/github-write-refresh';
import type { HeadChange } from '../lib/pr-heads';
import type { OpenTarget } from '../lib/pr-open-targets';
import type { OnboardingState, SetupDraft } from '../lib/onboarding';
import type { HarnessEnvironment, EnvironmentVariable } from '../lib/harness-environment';
import type { CheckTarget, CheckSelection, ChecksOptions, PrChecks, CheckDetails, CheckLog } from '../lib/pr-checks';
import type { PrArtifactsResult, PrArtifactsTarget } from '../lib/pr-artifacts';
import type { ExplanationMarkdownRequest } from '../lib/explanation-markdown';
import type { MarkdownReviewRequest, MarkdownReview } from '../lib/markdown-review';
import type { FileKinds, FileFilterState } from '../lib/file-kinds';
import type { FileFilterAction } from './file-filter-state';
import type { ReviewStateWrite, FileProgressPatch } from '../lib/review-state';
import type { MarkPrReadRequest } from '../lib/pr-read-state';
import type { PreparedInventories } from '../lib/pr-inspection-cache';
import type { InspectionRevision, InspectionLoadOptions, InspectionMode } from '../lib/pr-changes';
import type { PredictionState } from '../lib/navigation-predictor';
import type { MutePrRequest } from '../lib/muted-prs';
import type { SnoozeRequest, SnoozeResult } from '../lib/snooze';
import type { StarPrRequest } from '../lib/starred-prs';
import type { SyncHealthSnapshot } from '../lib/sync-health';
import type { PrCommits, CommitSelection } from '../lib/pr-commits';
import type { PrChanges, PrFileRequest, PrFileContents, PrFileSide, FileChatRequest, SuggestionDraftRequest, SuggestionDraftResult } from '../lib/pr-changes';
import type { GitHubProfile } from '../lib/github-profile';
import type { QueueSignalRequest, QueueSignals, QueueSignalOptions } from '../lib/queue-signals';
import type { LocalSearchResponse } from './command-search-service';
import type { GitHubDevicePrompt } from '../lib/github-auth';
import type { QueueViewAction } from '../lib/saved-views';
import type { QueueFilters } from '../lib/queue-filters';
import type {
  GitHubReviewThread,
  GitHubReviewThreads,
  ReviewThreadAction,
  ReviewCommentAction,
  CreateReviewCommentRequest,
} from '../lib/review-threads';
import type { ActivityTask, ActivityAction } from '../lib/activity';
import type { WorkbenchQueue, GroupingOverride, ReviewSnapshot, ReviewSubject } from '../lib/workbench';
import type { DeepLinkDelivery } from './deep-link-service';
import type { NotificationDelivery, NotificationKind, NotificationMessage } from '../lib/notification-routing';
import type { NotificationPreferences, PauseChoice } from '../lib/notification-settings';
import type { NotificationReplyTarget } from '../lib/notification-events';
import type { QuickAction } from '../lib/notification-actions';
import type { MenubarShowResult, SystemSettingsPane, SystemSettingsPanes } from '../lib/desktop-setup';
import { contextBridge, ipcRenderer } from 'electron';
import type {
  ChangedFile,
  GenerateReviewRequest,
  Preferences,
  PrSearchResult,
  PrStatus,
  PrStatusOptions,
  PrMetadata,
  ReviewGuide,
  ReviewHistoryEntry,
  SendSlideChatRequest,
  StartReviewResult,
  SubmitReviewRequest,
  FreshnessResult,
  RepoSearchResult,
  UpdateInfo,
  UpdateChannelInfo,
  GenerateExplainerRequest,
  InteractiveExplainer,
} from '../lib/types';
import type { UpdateChannel } from '../lib/update-channel';
import { findPageApi } from './find-page-api';

// Main asks every window to save pending review state before it closes saved data at quit. The listener
// lives here, so a page that has not registered a flush yet still answers at once.
let flushReviewState: (() => Promise<void>) | undefined;
ipcRenderer.on('flush-review-state', (_event, id: number) => {
  void Promise.resolve()
    .then(() => flushReviewState?.())
    .catch(() => {})
    .finally(() => ipcRenderer.send('review-state-flushed', id));
});

contextBridge.exposeInMainWorld('electronAPI', {
  githubSyncVersion: 1 as const,
  watchGitHub: (id: string, interest: GitHubSyncInterest | null) => ipcRenderer.send('github-sync-watch', id, interest),
  prOpenPreload: (targets: OpenTarget[]) => ipcRenderer.send('pr-open-preload', targets),
  prOpenIntent: (targets: OpenTarget[] | null) => ipcRenderer.send('pr-open-intent', targets),
  prOpenCommitted: (targets: OpenTarget[] | null, label: string): Promise<void> =>
    ipcRenderer.invoke('pr-open-committed', targets, label),
  predictWorkflowGraph: (target: CheckTarget[], label: string): Promise<void> =>
    ipcRenderer.invoke('predict-workflow-graph', target, label),
  predictionState: (): Promise<PredictionState> => ipcRenderer.invoke('prediction-state'),
  onPredictionState: (callback: (state: PredictionState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: PredictionState) => callback(state);
    ipcRenderer.on('prediction-state', handler);
    return () => {
      ipcRenderer.removeListener('prediction-state', handler);
    };
  },
  onGitHubSync: (callback: (event: GitHubSyncEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: GitHubSyncEvent) => callback(value);
    ipcRenderer.on('github-sync', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('github-sync', handler);
    };
  },
  /** A write the reader made, shown before GitHub confirms it, or rolled back. See lib/optimistic-patches.ts. */
  onGitHubOptimistic: (callback: (event: { url: string; discussion: GitHubReviewThreads }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: { url: string; discussion: GitHubReviewThreads }) => callback(value);
    ipcRenderer.on('github-optimistic', handler);
    return () => {
      ipcRenderer.removeListener('github-optimistic', handler);
    };
  },
  /** Main read GitHub again after a write Gnosis made, or after the reader came back from GitHub. */
  onGitHubWriteRefreshed: (callback: (event: GitHubWriteEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: GitHubWriteEvent) => callback(value);
    ipcRenderer.on('github-write-refreshed', handler);
    return () => {
      ipcRenderer.removeListener('github-write-refreshed', handler);
    };
  },
  /** A read saw a new head for a PR: everything keyed to the old head is out of date (#339). */
  onPrHeadChanged: (callback: (change: HeadChange) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: HeadChange) => callback(value);
    ipcRenderer.on('pr-head-changed', handler);
    return () => {
      ipcRenderer.removeListener('pr-head-changed', handler);
    };
  },
  onWorkbenchChanged: (callback: (revisions?: WorkbenchRevisions) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, revisions?: WorkbenchRevisions) => callback(revisions);
    ipcRenderer.on('workbench-changed', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('workbench-changed', handler);
    };
  },
  onActivityChanged: (callback: () => void) => {
    ipcRenderer.on('activity-changed', callback);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('activity-changed', callback);
    };
  },
  getPrBadgePreview: (url: string): Promise<import('../lib/pr-badge-preview').PrBadgePreview | null> =>
    ipcRenderer.invoke('pr-badge-preview', url),
  loadFileFilters: (): Promise<FileFilterState> => ipcRenderer.invoke('load-file-filters'),
  updateFileFilters: (action: FileFilterAction): Promise<FileFilterState> =>
    ipcRenderer.invoke('update-file-filters', action),
  getFileClassifications: (request: PrFileRequest): Promise<Record<string, FileKinds>> =>
    ipcRenderer.invoke('file-classifications', request),
  onFileFiltersChanged: (callback: (state: FileFilterState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: FileFilterState) => callback(state);
    ipcRenderer.on('file-filters-changed', handler);
    return () => ipcRenderer.removeListener('file-filters-changed', handler);
  },
  onFileClassificationsChanged: (callback: (key: string, kinds: Record<string, FileKinds>) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: { key: string; kinds: Record<string, FileKinds> }) =>
      callback(value.key, value.kinds);
    ipcRenderer.on('file-classifications-changed', handler);
    return () => ipcRenderer.removeListener('file-classifications-changed', handler);
  },
  onWorkspaceShortcut: (
    callback: (action: NonNullable<ReturnType<typeof import('../lib/workspace-tabs').workspaceShortcut>>) => void
  ) => {
    const handler = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (
        ['new', 'close', 'reopen', 'next', 'previous'].includes(String(action)) ||
        (typeof action === 'number' && action >= 1 && action <= 9)
      )
        callback(action as NonNullable<ReturnType<typeof import('../lib/workspace-tabs').workspaceShortcut>>);
    };
    ipcRenderer.on('workspace-shortcut', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('workspace-shortcut', handler);
    };
  },
  isFullScreen: (): Promise<boolean> => ipcRenderer.invoke('window-full-screen'),
  onFullScreenChange: (callback: (fullScreen: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => callback(value === true);
    ipcRenderer.on('window-full-screen', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('window-full-screen', handler);
    };
  },
  setWindowChromeTheme: (dark: boolean) => ipcRenderer.send('window-chrome-theme', dark),
  onHistoryNavigate: (callback: (direction: -1 | 1) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, direction: unknown) => {
      if (direction === -1 || direction === 1) callback(direction);
    };
    ipcRenderer.on('history-navigate', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('history-navigate', handler);
    };
  },
  clearGitHubCache: (): Promise<void> => ipcRenderer.invoke('clear-github-cache'),
  storageSizes: (): Promise<{ savedWorkBytes: number; githubCacheBytes: number }> =>
    ipcRenderer.invoke('storage-sizes'),
  /** The usage history's calls and size on disk (src/model-usage-store.ts). */
  usageHistorySize: (): Promise<{ calls: number; bytes: number }> => ipcRenderer.invoke('usage-history-size'),
  /** Empties the usage history; returns its size after. */
  clearUsageHistory: (): Promise<{ calls: number; bytes: number }> => ipcRenderer.invoke('usage-history-clear'),
  /** Settings › Usage's report for the last 7, 30 or 90 days (lib/model-usage-report.ts). */
  usageReport: (days: import('../lib/model-usage-report').UsagePeriod): Promise<import('../lib/model-usage-report').UsageReport> =>
    ipcRenderer.invoke('usage-report', days),
  /** Saves the period's calls as CSV through a save dialog. Resolves to the path, or null if cancelled. */
  exportUsageCsv: (days: import('../lib/model-usage-report').UsagePeriod): Promise<string | null> =>
    ipcRenderer.invoke('usage-export-csv', days),
  /** New usage rows were recorded: an open Settings › Usage reads its report again. */
  onUsageHistoryChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('usage-history-changed', handler);
    return () => {
      ipcRenderer.removeListener('usage-history-changed', handler);
    };
  },
  getPreparedInventories: (revisions: InspectionRevision[]): Promise<PreparedInventories> =>
    ipcRenderer.invoke('prepared-inventories', revisions),
  preparePrReview: (url: string, revision: { baseSha: string; headSha: string }): Promise<void> =>
    ipcRenderer.invoke('prepare-pr-review', url, revision),
  getPrCommits: (url: string, refresh = false, options?: InspectionLoadOptions): Promise<PrCommits> =>
    ipcRenderer.invoke('pr-commits', url, refresh, options),
  getCommitComparison: (selection: CommitSelection, background?: InspectionMode): Promise<PrChanges> =>
    ipcRenderer.invoke('commit-comparison', selection, background),
  renderMarkdownReview: (request: MarkdownReviewRequest | ExplanationMarkdownRequest): Promise<MarkdownReview> =>
    ipcRenderer.invoke('markdown-review', request),
  /** The dependency and call-graph diff of a PR, built from the code (src/dependency-graph-service.ts). */
  dependencyGraph: (request: import('../lib/dependency-graph').DependencyGraphRequest): Promise<import('../lib/dependency-graph').DependencyGraph> =>
    ipcRenderer.invoke('dependency-graph', request),
  /** Schema diff for a PR's Postgres migrations (src/schema-diff-service.ts). */
  schemaReport: (request: import('../lib/schema-diff').SchemaReportRequest): Promise<import('../lib/schema-diff').SchemaReport> =>
    ipcRenderer.invoke('schema-report', request),
  getStackChanges: (subject: ReviewSubject, refresh = false, options?: InspectionLoadOptions): Promise<PrChanges> =>
    ipcRenderer.invoke('stack-changes', subject, refresh, options),
  getPrChanges: (url: string, refresh = false, options?: InspectionLoadOptions): Promise<PrChanges> =>
    ipcRenderer.invoke('pr-changes', url, refresh, options),
  cancelInspection: (requestId: string): Promise<void> => ipcRenderer.invoke('cancel-inspection', requestId),
  getPrChangeFile: (request: PrFileRequest, background?: InspectionMode): Promise<PrFileContents> =>
    ipcRenderer.invoke('pr-change-file', request, background),
  getPrChangeFileAfter: (request: PrFileRequest, background?: InspectionMode): Promise<PrFileSide> =>
    ipcRenderer.invoke('pr-change-file-after', request, background),
  checkPrChanges: (url: string): Promise<{ baseSha: string; headSha: string }> =>
    ipcRenderer.invoke('pr-changes-revision', url),
  cancelChat: (requestId: string): Promise<void> => ipcRenderer.invoke('cancel-chat', requestId),
  onFileChatProgress: (callback: (event: { requestId: string; chunk: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: { requestId: string; chunk: string }) =>
      callback(value);
    ipcRenderer.on('file-chat-progress', listener);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('file-chat-progress', listener);
    };
  },
  askPrFile: (request: FileChatRequest): Promise<string> => ipcRenderer.invoke('ask-pr-file', request),
  draftPrSuggestion: (request: SuggestionDraftRequest): Promise<SuggestionDraftResult> =>
    ipcRenderer.invoke('draft-pr-suggestion', request),
  getGitHubProfile: (login: string): Promise<GitHubProfile> => ipcRenderer.invoke('get-github-profile', login),
  getQueueSignals: (requests: QueueSignalRequest[], options?: QueueSignalOptions): Promise<QueueSignals[]> =>
    ipcRenderer.invoke('get-queue-signals', requests, options),
  commandSearch: (query: string, includeBots = false, recentIds: string[] = []): Promise<LocalSearchResponse> =>
    ipcRenderer.invoke('command-search', query, includeBots, recentIds),
  commandGitHubSearch: (query: string): Promise<PrSearchResult[]> => ipcRenderer.invoke('command-github-search', query),
  reviewStateStorageVersion: 1 as const,
  loadReviewState: (legacy: Record<string, string>): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('load-review-state', legacy),
  saveReviewState: (value: ReviewStateWrite): Promise<void> => ipcRenderer.invoke('save-review-state', value),
  saveFileProgress: (value: FileProgressPatch): Promise<void> => ipcRenderer.invoke('save-file-progress', value),
  onFlushReviewState: (callback: () => Promise<void>) => {
    flushReviewState = callback;
  },
  listActivity: (): Promise<ActivityTask[]> => ipcRenderer.invoke('list-activity'),
  activityAction: (id: string, action: ActivityAction): Promise<void> =>
    ipcRenderer.invoke('activity-action', id, action),
  clearFailedActivity: (): Promise<void> => ipcRenderer.invoke('activity-clear-failed'),
  workbenchMarkPrRead: (request: MarkPrReadRequest): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-mark-pr-read', request),
  onPrReadStateChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('pr-read-state-changed', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('pr-read-state-changed', handler);
    };
  },
  workbenchSnapshot: (withSignals?: boolean): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-snapshot', withSignals),
  workbenchRenameStack: (id: string, name: string, account?: string): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-rename-stack', id, name, account),
  workbenchMutePrs: (request: MutePrRequest): Promise<WorkbenchQueue & { unmuteUndo?: string }> =>
    ipcRenderer.invoke('workbench-mute-prs', request),
  workbenchSnoozePrs: (request: SnoozeRequest): Promise<SnoozeResult<WorkbenchQueue>> =>
    ipcRenderer.invoke('workbench-snooze-prs', request),
  workbenchStarPrs: (request: StarPrRequest): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-star-prs', request),
  workbenchViewAction: (action: QueueViewAction): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-view-action', action),
  workbenchSnapshotDelta: (base: string): Promise<{ queue: WorkbenchQueue } | { delta: WorkbenchQueueDelta } | { same: true }> =>
    ipcRenderer.invoke('workbench-snapshot-delta', base),
  workbenchSetFilters: (filters: QueueFilters): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-set-filters', filters),
  workbenchQueue: (force = false): Promise<WorkbenchQueue> => ipcRenderer.invoke('workbench-queue', force),
  workbenchGroup: (correction: GroupingOverride): Promise<WorkbenchQueue> =>
    ipcRenderer.invoke('workbench-group', correction),
  workbenchBriefing: (id: string): Promise<WorkbenchQueue> => ipcRenderer.invoke('workbench-briefing', id),
  workbenchFreshness: (snapshot: ReviewSnapshot): Promise<FreshnessResult> =>
    ipcRenderer.invoke('workbench-freshness', snapshot),
  generateExplainer: (req: GenerateExplainerRequest): Promise<InteractiveExplainer> =>
    ipcRenderer.invoke('generate-explainer', req),
  cancelExplainer: (req: GenerateExplainerRequest): Promise<void> => ipcRenderer.invoke('cancel-explainer', req),
  getExplanationPatch: (req: import('../lib/explanation-options').ExplanationPreviewRequest): Promise<string | undefined> =>
    ipcRenderer.invoke('explanation-file-patch', req),
  getExplanationSetup: (req: GenerateReviewRequest): Promise<import('../lib/explanation-options').ExplanationSetup> =>
    ipcRenderer.invoke('explanation-setup', req),
  onExplanationSetupUpdate: (callback: (update: import('../lib/explanation-options').ExplanationSetupUpdate) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, update: import('../lib/explanation-options').ExplanationSetupUpdate) =>
      callback(update);
    ipcRenderer.on('explanation-setup-update', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('explanation-setup-update', handler);
    };
  },
  startReview: (req: GenerateReviewRequest): Promise<StartReviewResult> => ipcRenderer.invoke('start-review', req),
  cancelReview: (reviewId: string): Promise<void> => ipcRenderer.invoke('cancel-review', reviewId),
  getConfig: (): Promise<{ githubToken: string | null }> => ipcRenderer.invoke('get-config'),
  githubAuthOptions: (): Promise<{ web: boolean }> => ipcRenderer.invoke('github-auth-options'),
  startOAuth: (): Promise<void> => ipcRenderer.invoke('start-oauth'),
  cancelOAuth: (): Promise<void> => ipcRenderer.invoke('cancel-oauth'),
  beginGitHubSignIn: (): Promise<GitHubDevicePrompt> => ipcRenderer.invoke('begin-github-sign-in'),
  completeGitHubSignIn: (id: string): Promise<string> => ipcRenderer.invoke('complete-github-sign-in', id),
  cancelGitHubSignIn: (id: string): Promise<void> => ipcRenderer.invoke('cancel-github-sign-in', id),
  getAuthState: (): Promise<{ authenticated: boolean; login: string | null; scopes?: string[] | null; tokenKind?: GitHubTokenKind }> => ipcRenderer.invoke('get-auth-state'),
  /** The scopes GitHub reports for the signed-in token changed (`X-OAuth-Scopes`). */
  onGitHubAccessChanged: (callback: (access: { login: string | null; scopes?: string[] | null; tokenKind?: GitHubTokenKind }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, access: { login: string | null; scopes?: string[] | null; tokenKind?: GitHubTokenKind }) => callback(access);
    ipcRenderer.on('github-access-changed', handler);
    return () => {
      ipcRenderer.removeListener('github-access-changed', handler);
    };
  },
  signOut: (): Promise<void> => ipcRenderer.invoke('sign-out'),
  savePat: (token: string, prUrl?: string): Promise<string> => ipcRenderer.invoke('save-pat', token, prUrl),
  listReviews: (): Promise<ReviewHistoryEntry[]> => ipcRenderer.invoke('list-reviews'),
  loadReview: (id: string): Promise<ReviewGuide> => ipcRenderer.invoke('load-review', id),
  loadDraftReview: (id: string): Promise<ReviewGuide | null> => ipcRenderer.invoke('load-draft-review', id),
  drawExplanationDiagram: (reviewId: string, placeId: string, intentId: string): Promise<{ status: 'ready' | 'dropped' | 'skipped'; reason?: string }> =>
    ipcRenderer.invoke('draw-explanation-diagram', reviewId, placeId, intentId),
  writeExplanationBrief: (reviewId: string): Promise<import('./brief-service').WriteBriefResult> =>
    ipcRenderer.invoke('write-explanation-brief', reviewId),
  cancelExplanationBrief: (reviewId: string): Promise<void> => ipcRenderer.invoke('cancel-explanation-brief', reviewId),
  deleteReview: (id: string): Promise<void> => ipcRenderer.invoke('delete-review', id),
  deleteAllReviews: (): Promise<void> => ipcRenderer.invoke('delete-all-reviews'),
  exportReview: (id: string): Promise<string | null> => ipcRenderer.invoke('export-review', id),
  /** Export as HTML (src/explanation-export.ts): the reader's size and the scope's private repositories. */
  explanationExportInfo: (repos: string[]): Promise<import('../lib/explanation-snapshot').ExplanationExportInfo> =>
    ipcRenderer.invoke('explanation-export-info', repos),
  /**
   * Writes an explanation snapshot as one HTML file where the reader chooses; null when cancelled. With a passphrase
   * the file is encrypted; the passphrase is passed through, never kept.
   */
  exportExplanationHtml: (snapshot: unknown, options?: { passphrase?: string }): Promise<string | null> =>
    ipcRenderer.invoke('export-explanation-html', snapshot, options),
  /** Share link (src/share-service.ts): the gnosis.to sign-in. The session itself never reaches this side. */
  shareStatus: (): Promise<import('./share-service').ShareStatus> => ipcRenderer.invoke('share-status'),
  shareBeginSignIn: (): Promise<import('./share-service').ShareSignInPrompt> => ipcRenderer.invoke('share-sign-in-begin'),
  shareCompleteSignIn: (id: string): Promise<import('./share-service').ShareStatus> => ipcRenderer.invoke('share-sign-in-complete', id),
  /** The browser sign-in: main opens the system browser and keeps the PKCE verifier and state. */
  shareSignInMethod: (): Promise<'web' | 'code'> => ipcRenderer.invoke('share-sign-in-method'),
  shareBeginWebSignIn: (): Promise<import('./share-service').ShareWebSignIn> => ipcRenderer.invoke('share-web-sign-in-begin'),
  shareCompleteWebSignIn: (id: string): Promise<import('./share-service').ShareStatus> => ipcRenderer.invoke('share-web-sign-in-complete', id),
  shareCancelSignIn: (id?: string): Promise<void> => ipcRenderer.invoke('share-sign-in-cancel', id),
  shareSignOut: (): Promise<void> => ipcRenderer.invoke('share-sign-out'),
  shareResetSignIn: (): Promise<void> => ipcRenderer.invoke('share-reset-sign-in'),
  /** Settings › Shared links: the rows (no keys), Copy link (in main), and Delete. */
  shareLinks: (): Promise<import('./share-service').SharedLinksList> => ipcRenderer.invoke('share-links-list'),
  /** Copies a link's full URL to the clipboard in the main process; the answer carries no key. */
  shareCopyLink: (id: string): Promise<void> => ipcRenderer.invoke('share-link-copy', id),
  /** Posts a made link as a PR comment; GitHub's id for it, which is kept with the link. */
  sharePostComment: (id: string, prUrl: string, options?: { retry?: boolean }): Promise<{ commentId: number }> => ipcRenderer.invoke('share-link-comment', id, prUrl, options),
  shareCommentChoice: (repo: string): Promise<boolean> => ipcRenderer.invoke('share-comment-choice', repo),
  saveShareCommentChoice: (repo: string, on: boolean): Promise<void> => ipcRenderer.invoke('save-share-comment-choice', repo, on),
  shareDeleteLink: (id: string, options?: { deleteComment?: boolean; deleteArtifact?: boolean }): Promise<{ commentError?: string; artifactError?: string }> =>
    ipcRenderer.invoke('share-link-delete', id, options),
  /** Attach to PR (src/share-service.ts `attachArtifact`): the summary as the PR's "Gnosis explanation" artifact. */
  shareAttachArtifact: (id: string, prUrl: string, snapshot: unknown, options: import('./share-service').AttachOptions): Promise<import('../lib/pr-artifact-attach').AttachResult> =>
    ipcRenderer.invoke('share-attach-artifact', id, prUrl, snapshot, options),
  /** The artifact this device last attached to the PR, for "Update the attached explanation". */
  shareAttachedArtifact: (prUrl: string): Promise<import('../lib/pr-artifact-attach').AttachedArtifact | null> => ipcRenderer.invoke('share-attached-artifact', prUrl),
  /** Encrypts the snapshot under a new key and uploads it; the link (`…#key=…`) once gnosis.to confirmed it. */
  shareCreateLink: (snapshot: unknown, options: import('./share-service').ShareLinkOptions, repos: string[]): Promise<import('./share-service').ShareLinkResult> =>
    ipcRenderer.invoke('share-create-link', snapshot, options, repos),
  importReview: (): Promise<ReviewHistoryEntry | null> => ipcRenderer.invoke('import-review'),
  syncHealth: (): Promise<SyncHealthSnapshot> => ipcRenderer.invoke('sync-health'),
  checkSyncHealth: (urls: string[]): Promise<SyncHealthSnapshot> => ipcRenderer.invoke('sync-health-check-now', urls),
  setSyncHealthEnabled: (enabled: boolean): Promise<SyncHealthSnapshot> => ipcRenderer.invoke('sync-health-enabled', enabled),
  clearSyncHealth: (): Promise<SyncHealthSnapshot> => ipcRenderer.invoke('sync-health-clear'),
  onSyncHealthChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('sync-health-changed', handler);
    return () => {
      ipcRenderer.removeListener('sync-health-changed', handler);
    };
  },
  diagnosticsReport: (): Promise<unknown> => ipcRenderer.invoke('diagnostics-report'),
  /** Saves one diagnostics file: app, system and startup details, sync health, and this window's slow interactions. */
  exportDiagnostics: (
    renderer?: import('../lib/diagnostics').RendererDiagnostics,
    options?: { includeUsageTargets?: boolean }
  ): Promise<string | null> => ipcRenderer.invoke('export-diagnostics', renderer, options),
  refreshOpenPr: (urls: string[]) => ipcRenderer.send('refresh-open-pr', urls),
  refreshQueueRows: (urls: string[]) => ipcRenderer.send('refresh-queue-rows', urls),
  prOpenViewHover: (targets: OpenTarget[]) => ipcRenderer.send('pr-open-view-hover', targets),
  onReviewProgress: (callback: (reviewId: string, chunk: string, isThinking: boolean) => void): void => {
    ipcRenderer.on(
      'review-progress',
      (_event, { reviewId, chunk, isThinking }: { reviewId: string; chunk: string; isThinking: boolean }) =>
        callback(reviewId, chunk, isThinking)
    );
  },
  offReviewProgress: (): void => {
    ipcRenderer.removeAllListeners('review-progress');
  },
  onReviewToolUse: (callback: (reviewId: string, toolName: string) => void): void => {
    ipcRenderer.on('review-tool-use', (_event, { reviewId, toolName }: { reviewId: string; toolName: string }) =>
      callback(reviewId, toolName)
    );
  },
  offReviewToolUse: (): void => {
    ipcRenderer.removeAllListeners('review-tool-use');
  },
  onReviewPhase: (callback: (reviewId: string, phase: string) => void): void => {
    ipcRenderer.on('review-phase', (_event, { reviewId, phase }: { reviewId: string; phase: string }) =>
      callback(reviewId, phase)
    );
  },
  offReviewPhase: (): void => {
    ipcRenderer.removeAllListeners('review-phase');
  },
  onReviewCompleted: (callback: (reviewId: string) => void): void => {
    ipcRenderer.on('review-completed', (_event, { reviewId }: { reviewId: string }) => callback(reviewId));
  },
  offReviewCompleted: (): void => {
    ipcRenderer.removeAllListeners('review-completed');
  },
  onReviewFailed: (callback: (reviewId: string, error: string) => void): void => {
    ipcRenderer.on('review-failed', (_event, { reviewId, error }: { reviewId: string; error: string }) =>
      callback(reviewId, error)
    );
  },
  offReviewFailed: (): void => {
    ipcRenderer.removeAllListeners('review-failed');
  },
  onReviewStats: (callback: (reviewId: string, inputBytes: number) => void): void => {
    ipcRenderer.on('review-stats', (_event, { reviewId, inputBytes }: { reviewId: string; inputBytes: number }) =>
      callback(reviewId, inputBytes)
    );
  },
  offReviewStats: (): void => {
    ipcRenderer.removeAllListeners('review-stats');
  },
  /** Marks this window ready to navigate and returns the targets that waited for it. */
  takeDeepLinks: (): Promise<DeepLinkDelivery[]> => ipcRenderer.invoke('deep-link-take'),
  onDeepLink: (callback: (item: DeepLinkDelivery) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, item: DeepLinkDelivery) => callback(item);
    ipcRenderer.on('deep-link', handler);
    return () => {
      ipcRenderer.removeListener('deep-link', handler);
    };
  },
  onNotification: (callback: (message: NotificationMessage) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: NotificationMessage) => callback(message);
    ipcRenderer.on('notification', handler);
    return () => {
      ipcRenderer.removeListener('notification', handler);
    };
  },
  notificationContext: (activeUrl?: string): void => ipcRenderer.send('notification-context', { activeUrl }),
  notificationAction: (kind: NotificationKind, action: 'clicked' | 'dismissed' | 'timedOut'): void =>
    ipcRenderer.send('notification-action', kind, action),
  notificationIntroduce: (accept: boolean): Promise<'desktop' | 'toast' | 'none'> => ipcRenderer.invoke('notification-introduce', accept),
  sendTestNotification: (): Promise<'desktop' | 'toast' | 'none'> => ipcRenderer.invoke('notification-test'),
  pauseNotifications: (paused: PauseChoice | boolean): Promise<NotificationPreferences> => ipcRenderer.invoke('notification-pause', paused),
  notificationQuickAction: (action: QuickAction, delivery: NotificationDelivery): Promise<void> =>
    ipcRenderer.invoke('notification-quick-action', action, { url: delivery.url, kind: delivery.kind }),
  notificationReply: (reply: NotificationReplyTarget, text: string): Promise<void> => ipcRenderer.invoke('notification-reply', reply, text),
  notificationStatus: (): Promise<{ supported: boolean; blocked: boolean }> => ipcRenderer.invoke('notification-status'),
  systemSettingsPanes: (): Promise<SystemSettingsPanes> => ipcRenderer.invoke('system-settings-panes'),
  openSystemSettings: (pane: SystemSettingsPane): Promise<boolean> => ipcRenderer.invoke('open-system-settings', pane),
  showMenubarPanel: (): Promise<MenubarShowResult> => ipcRenderer.invoke('menubar-show'),
  sendSlideChat: (req: SendSlideChatRequest): Promise<string> => ipcRenderer.invoke('send-slide-chat', req),
  onChatProgress: (callback: (chunk: string) => void): void => {
    ipcRenderer.on('chat-progress', (_event, { chunk }: { chunk: string }) => callback(chunk));
  },
  offChatProgress: (): void => {
    ipcRenderer.removeAllListeners('chat-progress');
  },
  onChatTrace: (
    callback: (event: { requestId?: string; steps: import('../lib/chat-trace').ChatTraceStep[]; citable?: Record<string, [number, number][]> }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      value: { requestId?: string; steps: import('../lib/chat-trace').ChatTraceStep[]; citable?: Record<string, [number, number][]> }
    ) => callback(value);
    ipcRenderer.on('chat-trace', listener);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('chat-trace', listener);
    };
  },
  conflictResolution: (
    request: import('../lib/conflict-resolution').ConflictRequest
  ): Promise<import('../lib/conflict-resolution').ConflictReply> => ipcRenderer.invoke('conflict-resolution', request),
  conflictModel: (
    request: import('../lib/conflict-model').ConflictModelRequest
  ): Promise<import('../lib/conflict-model').ConflictModelOutcome> => ipcRenderer.invoke('conflict-model', request),
  cancelConflictModel: (request: import('../lib/conflict-model').ConflictModelRequest): Promise<void> =>
    ipcRenderer.invoke('conflict-model-cancel', request),
  conflictHeader: (url: string, headSha: string): Promise<import('../lib/conflict-header').ConflictHeader | null> =>
    ipcRenderer.invoke('conflict-header', url, headSha),
  // The opt-in type check of a prepared merge (#445 item 24).
  conflictTypeCheck: (id: string): Promise<import('../lib/conflict-resolution').ConflictTypeCheck | null | undefined> =>
    ipcRenderer.invoke('conflict-type-check', id),
  cancelConflictTypeCheck: (id: string): Promise<void> => ipcRenderer.invoke('conflict-type-check-cancel', id),
  conflictDraft: (id: string): Promise<import('../lib/conflict-resolution').ConflictSession | null> =>
    ipcRenderer.invoke('conflict-draft', id),
  onConflictTypeCheckChanged: (callback: (id: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => callback(id);
    ipcRenderer.on('conflict-type-check-changed', handler);
    return () => {
      ipcRenderer.removeListener('conflict-type-check-changed', handler);
    };
  },
  conflictPushed: (url: string, headSha: string): Promise<import('../lib/conflict-undo').PushedUpdate | null> =>
    ipcRenderer.invoke('conflict-pushed', url, headSha),
  // The cascade preview before a push (#445 item 22), and when it changes.
  conflictCascade: (
    id: string,
    version: number,
    retry = false
  ): Promise<import('../lib/conflict-cascade').CascadeState | null> =>
    ipcRenderer.invoke('conflict-cascade', id, version, retry),
  onConflictCascadeChanged: (callback: (id: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => callback(id);
    ipcRenderer.on('conflict-cascade-changed', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('conflict-cascade-changed', handler);
    };
  },
  // Settings › Diagnostics › Conflict resolution stats. A choice is sent without a reply, so it never waits.
  recordConflictChoice: (choice: import('../lib/conflict-stats').ConflictChoice) => {
    ipcRenderer.send('conflict-stats-choice', choice);
  },
  conflictStats: (): Promise<import('../lib/conflict-stats').ConflictStats> => ipcRenderer.invoke('conflict-stats'),
  resetConflictStats: (): Promise<import('../lib/conflict-stats').ConflictStats> => ipcRenderer.invoke('conflict-stats-reset'),
  // Settings › Review › Research clones: their disk use, and Clear.
  researchClonesSize: (): Promise<number> => ipcRenderer.invoke('research-clones-size'),
  clearResearchClones: (): Promise<number> => ipcRenderer.invoke('research-clones-clear'),
  onConflictHeaderChanged: (callback: (url: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on('conflict-header-changed', handler);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('conflict-header-changed', handler);
    };
  },
  getPrActionState: (url: string, force = false): Promise<import('../lib/pr-actions').PrActionState> =>
    ipcRenderer.invoke('get-pr-action-state', url, force),
  getPrPeopleAccess: (url: string): Promise<import('../lib/pr-people').PrPeopleAccess> =>
    ipcRenderer.invoke('get-pr-people-access', url),
  getPrPeopleCandidates: (
    request: import('../lib/pr-people').PrPeopleCandidateRequest
  ): Promise<import('../lib/pr-people').PrPeopleCandidates> => ipcRenderer.invoke('get-pr-people-candidates', request),
  editPrPeople: (edit: import('../lib/pr-people').PrPeopleEdit): Promise<import('../lib/pr-people').PrPeopleEditResult> =>
    ipcRenderer.invoke('edit-pr-people', edit),
  getPrActionStates: (
    urls: string[],
    force = false
  ): Promise<({ state: import('../lib/pr-actions').PrActionState } | { error: string })[]> =>
    ipcRenderer.invoke('get-pr-action-states', urls, force),
  getStackMergePlan: (urls: string[]): Promise<import('../lib/pr-actions').PrMergePlan> =>
    ipcRenderer.invoke('get-stack-merge-plan', urls),
  performPrAction: (
    request: import('../lib/pr-actions').PrActionRequest
  ): Promise<import('../lib/pr-actions').PrActionResult> => ipcRenderer.invoke('perform-pr-action', request),
  getOverviewSince: (since: number): Promise<import('../lib/since-log').SinceEvent[]> => ipcRenderer.invoke('overview-since', since),
  sinceReviewBaselineFiles: (request: { url: string; baseSha: string; baseline: string }): Promise<string[] | null> =>
    ipcRenderer.invoke('since-review-baseline-files', request),
  sinceReviewInterdiff: (request: { url: string; from: string; to: string; baseSha?: string }): Promise<import('../lib/since-review').Interdiff | null> =>
    ipcRenderer.invoke('since-review-interdiff', request),
  sinceReviewSummary: (request: import('./since-review-service').SummaryRequest): Promise<import('./since-review-service').SummaryResult | null> =>
    ipcRenderer.invoke('since-review-summary', request),
  getRereviewLines: (targets: import('../lib/rereview-lines').RereviewTarget[]): Promise<import('../lib/rereview-lines').RereviewLines[]> =>
    ipcRenderer.invoke('rereview-lines', targets),
  submitReview: (req: SubmitReviewRequest): Promise<{ reviewUrl: string; droppedCommentCount: number }> =>
    ipcRenderer.invoke('submit-review', req),
  checkPrFreshness: (prUrl: string, headSha: string | undefined): Promise<FreshnessResult> =>
    ipcRenderer.invoke('check-pr-freshness', prUrl, headSha),
  loadOnboarding: (): Promise<OnboardingState> => ipcRenderer.invoke('load-onboarding'),
  saveOnboarding: (state: OnboardingState, account: string | null): Promise<void> =>
    ipcRenderer.invoke('save-onboarding', state, account),
  applyOnboarding: (draft: SetupDraft, account: string | null): Promise<Preferences> =>
    ipcRenderer.invoke('apply-onboarding', draft, account),
  loadHarnessEnvironment: (): Promise<HarnessEnvironment> => ipcRenderer.invoke('load-harness-environment'),
  saveHarnessEnvironment: (
    provider: import('../lib/models').Provider,
    variables: EnvironmentVariable[]
  ): Promise<void> => ipcRenderer.invoke('save-harness-environment', provider, variables),
  onPreferencesChanged: (callback: (prefs: Preferences) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, prefs: Preferences) => callback(prefs);
    ipcRenderer.on('preferences-changed', handler);
    return () => {
      ipcRenderer.removeListener('preferences-changed', handler);
    };
  },
  loadPreferences: (): Promise<Preferences> => ipcRenderer.invoke('load-preferences'),
  savePreferences: (prefs: Preferences): Promise<void> => ipcRenderer.invoke('save-preferences', prefs),
  /** Chat's panel widths and model choices only, without the settings side effects (lib/chat-preferences.ts). */
  saveChatPreferences: (patch: Partial<Pick<Preferences, 'chatPanelWidths' | 'chatModels' | 'chatContextTokens'>>): Promise<void> =>
    ipcRenderer.invoke('save-chat-preferences', patch),
  searchPullRequests: (): Promise<PrSearchResult[]> => ipcRenderer.invoke('search-pull-requests'),
  searchRepos: (query: string): Promise<RepoSearchResult[]> => ipcRenderer.invoke('search-repos', query),
  reRenderHunks: (review: ReviewGuide): Promise<ReviewGuide> => ipcRenderer.invoke('re-render-hunks', review),
  prepareWorkflowGraph: (target?: CheckTarget): Promise<void> => ipcRenderer.invoke('prepare-workflow-graph', target),
  getWorkflowRuns: (target: CheckTarget, options?: ChecksOptions): Promise<WorkflowRuns | undefined> =>
    ipcRenderer.invoke('workflow-runs', target, options),
  getCheckHistory: (input: CheckHistoryRequest): Promise<CheckHistory> => ipcRenderer.invoke('check-history', input),
  getWorkflowGraph: (input: WorkflowGraphInput, options?: ChecksOptions): Promise<WorkflowGraph | undefined> =>
    ipcRenderer.invoke('workflow-graph', input, options),
  getPrChecks: (target: CheckTarget, options?: ChecksOptions): Promise<PrChecks | undefined> =>
    ipcRenderer.invoke('pr-checks', target, options),
  getPrArtifacts: (target: PrArtifactsTarget, options?: { force?: boolean; user?: boolean }): Promise<PrArtifactsResult> =>
    ipcRenderer.invoke('pr-artifacts', target, options),
  getCachedCheckDetails: (target: CheckSelection): Promise<CheckDetails | undefined> =>
    ipcRenderer.invoke('cached-check-details', target),
  getCheckDetails: (target: CheckSelection, options?: { force?: boolean }): Promise<CheckDetails> =>
    ipcRenderer.invoke('check-details', target, options),
  getCheckLog: (target: CheckSelection): Promise<CheckLog> => ipcRenderer.invoke('check-log', target),
  prefetchCheckLog: (target: CheckSelection) => ipcRenderer.send('prefetch-check-log', target),
  rerunChecks: (target: CheckSelection & { mode: 'failed' | 'all' }): Promise<void> =>
    ipcRenderer.invoke('rerun-checks', target),
  getPrStatus: (prUrl: string, force?: boolean, options?: PrStatusOptions): Promise<PrStatus | null> =>
    ipcRenderer.invoke('get-pr-status', prUrl, force, options),
  getPrMetadata: (prUrl: string): Promise<PrMetadata> => ipcRenderer.invoke('get-pr-metadata', prUrl),
  loadReviewImages: (
    reviewId: string,
    filePath: string,
    downloadLfs = false
  ): Promise<import('../lib/review-images').ReviewImageComparison> =>
    ipcRenderer.invoke('load-review-images', reviewId, filePath, downloadLfs),
  loadPrImage: (url: string): Promise<string> => ipcRenderer.invoke('load-pr-image', url),
  getCachedReviewThreads: (prUrl: string): Promise<GitHubReviewThreads | undefined> =>
    ipcRenderer.invoke('cached-review-threads', prUrl),
  feedbackAction: (req: import('../lib/review-threads').FeedbackAction): Promise<void> =>
    ipcRenderer.invoke('feedback-action', req),
  getReviewThreads: (
    prUrl: string,
    refresh?: boolean,
    options?: { revalidate?: boolean }
  ): Promise<GitHubReviewThreads> => ipcRenderer.invoke('get-review-threads', prUrl, refresh, options),
  createReviewComment: (req: CreateReviewCommentRequest): Promise<void> =>
    ipcRenderer.invoke('create-review-comment', req),
  reviewCommentAction: (req: ReviewCommentAction): Promise<GitHubReviewThread> =>
    ipcRenderer.invoke('review-comment-action', req),
  previewSuggestionCommit: (
    req: import('../lib/suggestion-commit').SuggestionCommitRequest
  ): Promise<import('../lib/suggestion-commit').SuggestionCommitPreview> => ipcRenderer.invoke('suggestion-commit-preview', req),
  commitSuggestions: (
    req: import('../lib/suggestion-commit').SuggestionCommitWrite
  ): Promise<import('../lib/suggestion-commit').SuggestionCommitResult> => ipcRenderer.invoke('suggestion-commit', req),
  openStagedEdit: (
    req: import('../lib/staged-edits').StagedEditOpenRequest
  ): Promise<import('../lib/staged-edits').StagedEditOpened> => ipcRenderer.invoke('staged-edit-open', req),
  saveStagedEdit: (
    req: import('../lib/staged-edits').StagedEditSaveRequest
  ): Promise<import('../lib/staged-edits').StagedEdit[]> => ipcRenderer.invoke('staged-edit-save', req),
  stagedEdits: (
    req: import('../lib/staged-edits').StagedEditListRequest
  ): Promise<import('../lib/staged-edits').StagedEdit[]> => ipcRenderer.invoke('staged-edits', req),
  discardStagedEdits: (
    req: import('../lib/staged-edits').StagedEditDiscardRequest
  ): Promise<import('../lib/staged-edits').StagedEdit[]> => ipcRenderer.invoke('staged-edit-discard', req),
  reviewThreadAction: (req: ReviewThreadAction): Promise<GitHubReviewThread> =>
    ipcRenderer.invoke('review-thread-action', req),
  onUpdateAvailable: (callback: (info: UpdateInfo) => void): void => {
    ipcRenderer.on('update-available', (_event, info: UpdateInfo) => callback(info));
  },
  offUpdateAvailable: (): void => {
    ipcRenderer.removeAllListeners('update-available');
  },
  onUpdateStatus: (callback: (status: AppUpdateStatus) => void): void => {
    ipcRenderer.on('update-status', (_event, status: AppUpdateStatus) => callback(status));
  },
  offUpdateStatus: (): void => {
    ipcRenderer.removeAllListeners('update-status');
  },
  dismissUpdate: (version: string): Promise<void> => ipcRenderer.invoke('dismiss-update', version),
  getUpdateStatus: (): Promise<AppUpdateStatus> => ipcRenderer.invoke('get-update-status'),
  installUpdate: (): Promise<AppUpdateStatus> => ipcRenderer.invoke('install-update'),
  getUpdateChannel: (): Promise<UpdateChannelInfo> => ipcRenderer.invoke('get-update-channel'),
  setUpdateChannel: (channel: UpdateChannel): Promise<UpdateChannelInfo> => ipcRenderer.invoke('set-update-channel', channel),
  checkForUpdateNow: (): Promise<UpdateChannelInfo> => ipcRenderer.invoke('check-for-update-now'),
  onUpdateChannelChanged: (callback: (info: UpdateChannelInfo) => void): (() => void) => {
    const listener = (_event: unknown, info: UpdateChannelInfo) => callback(info);
    ipcRenderer.on('update-channel-changed', listener);
    return () => ipcRenderer.removeListener('update-channel-changed', listener);
  },
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('open-external', url),
  openLogsDirectory: (): Promise<void> => ipcRenderer.invoke('open-logs-directory'),
  openInEditor: (
    request: import('../lib/editor-preference').OpenInEditorRequest
  ): Promise<import('../lib/editor-preference').OpenInEditorResult> => ipcRenderer.invoke('open-in-editor', request),
  openReviewPrompt: (id: string): Promise<void> => ipcRenderer.invoke('open-review-prompt', id),
  detectBinaryPath: (name: string): Promise<string> => ipcRenderer.invoke('detect-binary-path', name),
  checkCliInstalled: (provider: string, refresh = false): Promise<{ installed: boolean; resolvedPath: string }> =>
    ipcRenderer.invoke('check-cli-installed', provider, refresh),
  onNewReviewInHistory: (callback: () => void): void => {
    ipcRenderer.on('new-review-in-history', () => callback());
  },
  offNewReviewInHistory: (): void => {
    ipcRenderer.removeAllListeners('new-review-in-history');
  },
  onShowTrayPrompt: (callback: () => void): void => {
    ipcRenderer.on('show-tray-prompt', () => callback());
  },
  offShowTrayPrompt: (): void => {
    ipcRenderer.removeAllListeners('show-tray-prompt');
  },
  markReviewRead: (id: string): Promise<void> => ipcRenderer.invoke('mark-review-read', id),
  getPrState: (prUrl: string): Promise<{ prState: 'open' | 'merged' | 'closed'; headSha: string }> =>
    ipcRenderer.invoke('get-pr-state', prUrl),
  getPrFiles: (prUrl: string): Promise<ChangedFile[]> => ipcRenderer.invoke('get-pr-files', prUrl),
  pickRepoDir: (): Promise<string | null> => ipcRenderer.invoke('pick-repo-dir'),
  getLocalClones: (): Promise<import('../lib/local-clone').LocalCloneStatus[]> => ipcRenderer.invoke('local-clones'),
  connectLocalClone: (repo: string, directory: string): Promise<import('../lib/local-clone').LocalCloneStatus[]> =>
    ipcRenderer.invoke('connect-local-clone', repo, directory),
  disconnectLocalClone: (repo: string): Promise<import('../lib/local-clone').LocalCloneStatus[]> =>
    ipcRenderer.invoke('disconnect-local-clone', repo),
  setLocalCloneTypeCheck: (repo: string, on: boolean): Promise<import('../lib/local-clone').LocalCloneStatus[]> =>
    ipcRenderer.invoke('local-clone-type-check', repo, on),
  getLocalWork: (): Promise<import('../lib/local-work').LocalWorkSnapshot> => ipcRenderer.invoke('local-work'),
  refreshLocalWork: (reason: import('../lib/local-work').LocalWorkRefreshReason): Promise<import('../lib/local-work').LocalWorkSnapshot> =>
    ipcRenderer.invoke('local-work-refresh', reason),
  getLocalWorkChanges: (request: import('../lib/local-work-base').LocalChangesRequest): Promise<import('../lib/local-work-base').LocalChanges> =>
    ipcRenderer.invoke('local-work-changes', request),
  getLocalWorkState: (repo: string, path: string): Promise<string> => ipcRenderer.invoke('local-work-state', repo, path),
  getLocalWorkBases: (repo: string, path: string): Promise<import('../lib/local-work-base').LocalWorkBases> =>
    ipcRenderer.invoke('local-work-bases', repo, path),
  getLocalWorkCommits: (request: import('../lib/local-commits').LocalCommitsRequest): Promise<import('../lib/local-commits').LocalCommits> =>
    ipcRenderer.invoke('local-work-commits', request),
  getLocalWorkCommit: (request: import('../lib/local-commits').LocalCommitRequest): Promise<import('../lib/pr-changes').PrChanges> =>
    ipcRenderer.invoke('local-work-commit', request),
  // Worktree terminals (docs/terminal.md): a terminal is asked for by repository and worktree only. Main checks the
  // folder and picks the shell, its folder and its environment; nothing here can name a command, folder or variable.
  openTerminal: (repo: string, path: string, size?: { cols: number; rows: number }): Promise<import('../lib/terminal-sessions').TerminalInfo> =>
    ipcRenderer.invoke('terminal-open', repo, path, size),
  listTerminals: (repo: string, path: string): Promise<import('../lib/terminal-sessions').TerminalInfo[]> =>
    ipcRenderer.invoke('terminal-list', repo, path),
  attachTerminal: (repo: string, path: string, id: string): Promise<import('../lib/terminal-sessions').TerminalAttach> =>
    ipcRenderer.invoke('terminal-attach', repo, path, id),
  writeTerminal: (id: string, data: string): void => ipcRenderer.send('terminal-write', id, data),
  resizeTerminal: (id: string, cols: number, rows: number): void => ipcRenderer.send('terminal-resize', id, cols, rows),
  closeTerminal: (repo: string, path: string, id: string): Promise<boolean> =>
    ipcRenderer.invoke('terminal-close', repo, path, id),
  /** That a worktree's terminal printed something: no output, to every window, for Live Changes refresh. */
  onTerminalActivity: (callback: (activity: { folder: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, activity: { folder: string }) => callback(activity);
    ipcRenderer.on('terminal-activity', listener);
    return () => {
      ipcRenderer.removeListener('terminal-activity', listener);
    };
  },
  onTerminalOutput: (callback: (output: import('../lib/terminal-sessions').TerminalOutput) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, output: import('../lib/terminal-sessions').TerminalOutput) => callback(output);
    ipcRenderer.on('terminal-output', listener);
    return () => {
      ipcRenderer.removeListener('terminal-output', listener);
    };
  },
  onTerminalExit: (callback: (exit: { id: string; exitCode: number | null }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, exit: { id: string; exitCode: number | null }) => callback(exit);
    ipcRenderer.on('terminal-exit', listener);
    return () => {
      ipcRenderer.removeListener('terminal-exit', listener);
    };
  },
  /** Whether a worktree terminal has focus: main then gives it ⌘+ / ⌘− / ⌘0 instead of the page zoom. */
  setTerminalFocus: (focused: boolean): void => ipcRenderer.send('terminal-focus', focused),
  /** Find on this screen (⌘F): the bar and Chromium's find in page (src/find-bar.ts). */
  find: findPageApi(ipcRenderer),
  /** Saves only the terminal font's fields given (the zoomed size), and tells every window. */
  saveTerminalFont: (patch: import('../lib/terminal-font').TerminalFontPreferences): Promise<void> =>
    ipcRenderer.invoke('save-terminal-font', patch),
  onTerminalZoom: (callback: (zoom: import('../lib/terminal-font').TerminalZoom) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, zoom: import('../lib/terminal-font').TerminalZoom) => callback(zoom);
    ipcRenderer.on('terminal-zoom', listener);
    return () => {
      ipcRenderer.removeListener('terminal-zoom', listener);
    };
  },
  getTerminalApps: (): Promise<{ apps: import('../lib/terminal-apps').TerminalApp[]; preferred?: import('../lib/terminal-apps').TerminalAppKind }> =>
    ipcRenderer.invoke('terminal-apps'),
  /** Open terminal: the saved app, or `choose` (a kind from `getTerminalApps`), which is then saved. */
  openTerminalApp: (
    repo: string,
    path: string,
    choose?: import('../lib/terminal-apps').TerminalAppKind
  ): Promise<import('../lib/terminal-apps').OpenTerminalAppResult> => ipcRenderer.invoke('open-terminal-app', repo, path, choose),
  /** "Sync Viewed with GitHub": what Gnosis shows for a PR at its head. Sent without a reply. */
  reportViewed: (report: import('../lib/viewed-sync').ViewedReport): void => ipcRenderer.send('viewed-sync-report', report),
  /** Marks GitHub changed, for Gnosis to set when the file still shows the same change. */
  onViewedPull: (callback: (pull: import('../lib/viewed-sync').ViewedPull) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pull: import('../lib/viewed-sync').ViewedPull) => callback(pull);
    ipcRenderer.on('viewed-sync-pull', listener);
    return () => {
      ipcRenderer.removeListener('viewed-sync-pull', listener);
    };
  },
  getViewedSyncStatus: (): Promise<import('../lib/viewed-sync').ViewedSyncStatus> => ipcRenderer.invoke('viewed-sync-status'),
  onViewedSyncStatus: (callback: (status: import('../lib/viewed-sync').ViewedSyncStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: import('../lib/viewed-sync').ViewedSyncStatus) => callback(status);
    ipcRenderer.on('viewed-sync-status', listener);
    return () => {
      ipcRenderer.removeListener('viewed-sync-status', listener);
    };
  },
  getLocalViewedHistory: (url: string): Promise<import('../lib/local-viewed').LocalViewedListed[]> =>
    ipcRenderer.invoke('local-viewed-history', url),
  saveLocalViewed: (entry: import('../lib/local-viewed').LocalViewedSave): Promise<boolean> =>
    ipcRenderer.invoke('local-viewed-save', entry),
  readLocalViewed: (sha: string): Promise<string | undefined> => ipcRenderer.invoke('local-viewed-read', sha),
  onLocalWorkChanged: (callback: (snapshot: import('../lib/local-work').LocalWorkSnapshot) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: import('../lib/local-work').LocalWorkSnapshot) => callback(snapshot);
    ipcRenderer.on('local-work-changed', listener);
    return () => {
      // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
      ipcRenderer.removeListener('local-work-changed', listener);
    };
  },
  // Open in worktree (docs/local-work.md): main runs the Git work; the renderer names a PR or a listed worktree.
  openPrWorktree: (request: { pr: import('../lib/pr-worktree').WorktreePr; remote?: string }): Promise<import('../lib/pr-worktree').OpenWorktreeResult> =>
    ipcRenderer.invoke('pr-worktree-open', request),
  cancelPrWorktree: (): Promise<void> => ipcRenderer.invoke('pr-worktree-cancel'),
  onWorktreeProgress: (callback: (progress: { phase: import('../lib/pr-worktree').WorktreePhase }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { phase: import('../lib/pr-worktree').WorktreePhase }) => callback(progress);
    ipcRenderer.on('pr-worktree-progress', listener);
    return () => {
      ipcRenderer.removeListener('pr-worktree-progress', listener);
    };
  },
  getWorktreeRemoval: (repo: string, path: string, prHeadSha?: string): Promise<import('../lib/pr-worktree').WorktreeRemoval> =>
    ipcRenderer.invoke('pr-worktree-removal', repo, path, prHeadSha),
  removeWorktree: (repo: string, path: string, request: { force?: boolean; token?: string; prHeadSha?: string }): Promise<import('../lib/pr-worktree').WorktreeRemoveResult> =>
    ipcRenderer.invoke('pr-worktree-remove', repo, path, request),
  deleteWorktreeBranch: (repo: string, branch: string, prHeadSha?: string): Promise<{ status: 'deleted' } | { status: 'kept'; message: string }> =>
    ipcRenderer.invoke('pr-worktree-delete-branch', repo, branch, prHeadSha),
  getWorktreeSync: (repo: string, path: string, pr: import('../lib/pr-worktree').WorktreePr, reason: 'open' | 'focus' | 'poll' | 'manual'): Promise<import('../lib/pr-worktree').WorktreeSync> =>
    ipcRenderer.invoke('pr-worktree-sync', repo, path, pr, reason),
  pullWorktree: (repo: string, path: string, pr: import('../lib/pr-worktree').WorktreePr, target: string): Promise<import('../lib/pr-worktree').WorktreeSync> =>
    ipcRenderer.invoke('pr-worktree-pull', repo, path, pr, target),
  addWorktreeForkRemote: (repo: string, path: string, pr: import('../lib/pr-worktree').WorktreePr): Promise<{ remote: string }> =>
    ipcRenderer.invoke('pr-worktree-add-fork-remote', repo, path, pr),
  getWorktreeSetup: (repo: string): Promise<{ suggestion?: string }> => ipcRenderer.invoke('pr-worktree-setup', repo),
  saveWorktreeSetup: (repo: string, setup: import('../lib/pr-worktree').WorktreeSetup): Promise<import('../lib/local-clone').LocalCloneStatus[]> =>
    ipcRenderer.invoke('pr-worktree-save-setup', repo, setup),
  runWorktreeSetup: (repo: string, path: string): Promise<import('../lib/terminal-sessions').TerminalInfo | undefined> =>
    ipcRenderer.invoke('pr-worktree-run-setup', repo, path),
  openWorktreeInEditor: (repo: string, path: string): Promise<import('../lib/editor-preference').OpenInEditorResult> =>
    ipcRenderer.invoke('pr-worktree-open-editor', repo, path),
  pickWorktreeFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-worktree-folder'),
  cloneForWorktree: (repo: string): Promise<{ status: 'cloned'; path: string } | { status: 'cancelled' } | { status: 'failed'; message: string }> =>
    ipcRenderer.invoke('pr-worktree-clone', repo),
  cancelCloneForWorktree: (): Promise<void> => ipcRenderer.invoke('pr-worktree-clone-cancel'),
  onCloneProgress: (callback: (progress: { repo: string; text: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { repo: string; text: string }) => callback(progress);
    ipcRenderer.on('pr-worktree-clone-progress', listener);
    return () => {
      ipcRenderer.removeListener('pr-worktree-clone-progress', listener);
    };
  },
  listRepoRefs: (
    repoPath: string
  ): Promise<{
    branches: string[];
    tags: string[];
    defaultBase: string | null;
    defaultHead: string | null;
    error?: string;
  }> => ipcRenderer.invoke('list-repo-refs', repoPath),
  validateLocalRepo: (
    repoPath: string,
    baseRef: string,
    headRef: string
  ): Promise<import('../lib/types').ValidateLocalRepoResult> => ipcRenderer.invoke('validate-local-repo', repoPath, baseRef, headRef),
  platform: process.platform,
  isPackaged: process.env.APP_IS_PACKAGED === '1',
  /** The scheme for links this build produces and accepts: `gnosis`, or `gnosis-dev` in development. */
  linkScheme: process.argv.includes('--gnosis-link-dev') ? 'gnosis-dev' : 'gnosis',
  // Startup marks for GNOSIS_PERF_TRACE, which main passes as an argument. Main converts the wall-clock time onto its own clock.
  perfMark: process.argv.includes('--gnosis-perf-trace')
    ? (name: string) => ipcRenderer.send('perf-mark', name, performance.timeOrigin + performance.now())
    : undefined,
  perfNote: process.argv.includes('--gnosis-perf-trace')
    ? (name: string, value: unknown) => ipcRenderer.send('perf-note', name, value)
    : undefined,
  // GNOSIS_PREDICT=off, read once at startup: measurement stays on, predictions never run.
  predictOff: process.argv.includes('--gnosis-predict-off'),
});
