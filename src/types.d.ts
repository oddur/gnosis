import type { GitHubTokenKind } from '../lib/github-access';
import type { AppUpdateStatus } from './update-state';
import type { WorkflowRuns, WorkflowGraph, WorkflowGraphInput } from '../lib/workflow-graph';
import type { CheckHistory, CheckHistoryRequest } from '../lib/check-estimates';
import type { GitHubSyncInterest, GitHubSyncEvent } from '../lib/github-sync';
import type { OpenTarget } from '../lib/pr-open-targets';
import type { OnboardingState, SetupDraft } from '../lib/onboarding';
import type { HarnessEnvironment, EnvironmentVariable } from '../lib/harness-environment';
import type { CheckTarget, CheckSelection, ChecksOptions, PrChecks, CheckDetails, CheckLog } from '../lib/pr-checks';
import type { ExplanationMarkdownRequest } from '../lib/explanation-markdown';
import type { MarkdownReviewRequest, MarkdownReview } from '../lib/markdown-review';
import type { FileKinds, FileFilterState } from '../lib/file-kinds';
import type { FileFilterAction } from './file-filter-state';
import type { ReviewStateWrite, FileProgressPatch } from '../lib/review-state';
import type { MarkPrReadRequest } from '../lib/pr-read-state';
import type { PreparedInventories } from '../lib/pr-inspection-cache';
import type { InspectionRevision, InspectionLoadOptions } from '../lib/pr-changes';
import type { MutePrRequest } from '../lib/muted-prs';
import type { SnoozeRequest, SnoozeResult } from '../lib/snooze';
import type { StarPrRequest } from '../lib/starred-prs';
import type { PrCommits, CommitSelection } from '../lib/pr-commits';
import type { PrChanges, PrFileRequest, PrFileContents, FileChatRequest, SuggestionDraftRequest, SuggestionDraftResult } from '../lib/pr-changes';
import type { GitHubProfile } from '../lib/github-profile';
import type { QueueSignalRequest, QueueSignals, QueueSignalOptions } from '../lib/queue-signals';
import type { LocalSearchResponse } from './command-search-service';
import type { GitHubDevicePrompt } from '../lib/github-auth';
import type { QueueViewAction } from '../lib/saved-views';
import type { QueueFilters } from '../lib/queue-filters';
import type { GitHubReviewThread, GitHubReviewThreads, ReviewThreadAction, ReviewCommentAction, CreateReviewCommentRequest } from '../lib/review-threads';
import type { ActivityTask, ActivityAction } from '../lib/activity';
import type { WorkbenchQueue, GroupingOverride, ReviewSnapshot } from '../lib/workbench';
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

declare global {
  interface Window {
    electronAPI: {
      githubSyncVersion?: 1;
      watchGitHub?: (id: string, interest: GitHubSyncInterest | null) => void;
      prOpenPreload?: (targets: OpenTarget[]) => void;
      prOpenIntent?: (targets: OpenTarget[] | null) => void;
      /** Committed predictions: the open PR's threads and failing check details. Resolves when they have run. */
      prOpenCommitted?: (targets: OpenTarget[] | null, label: string) => Promise<void>;
      predictWorkflowGraph?: (targets: CheckTarget[], label: string) => Promise<void>;
      predictionState?: () => Promise<import('../lib/navigation-predictor').PredictionState>;
      onPredictionState?: (callback: (state: import('../lib/navigation-predictor').PredictionState) => void) => () => void;
      onGitHubSync?: (callback: (event: GitHubSyncEvent) => void) => () => void;
      onGitHubOptimistic?: (callback: (event: { url: string; discussion: GitHubReviewThreads }) => void) => () => void;
      onGitHubWriteRefreshed?: (callback: (event: import('../lib/github-write-refresh').GitHubWriteEvent) => void) => () => void;
      onPrHeadChanged?: (callback: (change: import('../lib/pr-heads').HeadChange) => void) => () => void;
      onWorkbenchChanged?: (callback: (revisions?: import('../lib/workbench-revision').WorkbenchRevisions) => void) => () => void;
      onActivityChanged?: (callback: () => void) => () => void;
      clearGitHubCache: () => Promise<void>;
      /** Database file sizes, including their write-ahead logs. */
      storageSizes: () => Promise<{ savedWorkBytes: number; githubCacheBytes: number }>;
      usageHistorySize?: () => Promise<{ calls: number; bytes: number }>;
      clearUsageHistory?: () => Promise<{ calls: number; bytes: number }>;
      usageReport?: (days: import('../lib/model-usage-report').UsagePeriod) => Promise<import('../lib/model-usage-report').UsageReport>;
      exportUsageCsv?: (days: import('../lib/model-usage-report').UsagePeriod) => Promise<string | null>;
      onUsageHistoryChanged?: (callback: () => void) => () => void;
      getPreparedInventories: (revisions: InspectionRevision[]) => Promise<PreparedInventories>;
      preparePrReview: (url: string, revision: { baseSha: string; headSha: string }) => Promise<void>;
      getPrCommits: (url: string, refresh?: boolean, options?: InspectionLoadOptions) => Promise<PrCommits>;
      getCommitComparison: (selection: CommitSelection, background?: import('../lib/pr-changes').InspectionMode) => Promise<PrChanges>;
      renderMarkdownReview: (request: MarkdownReviewRequest | ExplanationMarkdownRequest) => Promise<MarkdownReview>;
      dependencyGraph: (request: import('../lib/dependency-graph').DependencyGraphRequest) => Promise<import('../lib/dependency-graph').DependencyGraph>;
      schemaReport: (request: import('../lib/schema-diff').SchemaReportRequest) => Promise<import('../lib/schema-diff').SchemaReport>;
      getStackChanges: (subject: ReviewSubject, refresh?: boolean, options?: InspectionLoadOptions) => Promise<PrChanges>;
      getPrChanges: (url: string, refresh?: boolean, options?: InspectionLoadOptions) => Promise<PrChanges>;
      cancelInspection: (requestId: string) => Promise<void>;
      getPrChangeFile: (request: PrFileRequest, background?: import('../lib/pr-changes').InspectionMode) => Promise<PrFileContents>;
      getPrChangeFileAfter: (request: PrFileRequest, background?: import('../lib/pr-changes').InspectionMode) => Promise<import('../lib/pr-changes').PrFileSide>;
      checkPrChanges: (url: string) => Promise<{ baseSha: string; headSha: string }>;
      cancelChat: (requestId: string) => Promise<void>;
      onFileChatProgress: (callback: (event: { requestId: string; chunk: string }) => void) => () => void;
      askPrFile: (request: FileChatRequest) => Promise<string>;
      /** Suggest a change… (#405): replacement lines drafted by the chat model, for the composer only. */
      draftPrSuggestion: (request: SuggestionDraftRequest) => Promise<SuggestionDraftResult>;
      getGitHubProfile: (login:string) => Promise<GitHubProfile>;
      getQueueSignals: (requests: QueueSignalRequest[], options?: QueueSignalOptions) => Promise<QueueSignals[]>;
      commandSearch: (query: string, includeBots?: boolean, recentIds?: string[]) => Promise<LocalSearchResponse>;
      commandGitHubSearch: (query: string) => Promise<PrSearchResult[]>;
      reviewStateStorageVersion: 1;
      loadReviewState: (legacy: Record<string,string>) => Promise<Record<string,unknown>>;
      saveReviewState: (value: ReviewStateWrite) => Promise<void>;
      saveFileProgress: (value: FileProgressPatch) => Promise<void>;
      /** Main calls this at quit, before it closes saved data. The promise ends when pending saves are answered. */
      onFlushReviewState: (callback: () => Promise<void>) => void;
      listActivity: () => Promise<ActivityTask[]>;
      activityAction: (id:string, action:ActivityAction) => Promise<void>;
      /** Optional: older test fixtures do not provide it. */
      clearFailedActivity?: () => Promise<void>;
      workbenchSnapshot: (withSignals?: boolean) => Promise<WorkbenchQueue>;
      workbenchRenameStack: (id: string, name: string, account?: string) => Promise<WorkbenchQueue>;
      workbenchMutePrs: (request: MutePrRequest) => Promise<WorkbenchQueue & { unmuteUndo?: string }>;
      workbenchSnoozePrs: (request: SnoozeRequest) => Promise<SnoozeResult<WorkbenchQueue>>;
      workbenchMarkPrRead: (request: MarkPrReadRequest) => Promise<WorkbenchQueue>;
      onPrReadStateChanged: (callback: () => void) => () => void;
      workbenchStarPrs: (request: StarPrRequest) => Promise<WorkbenchQueue>;
      workbenchViewAction: (action: QueueViewAction) => Promise<WorkbenchQueue>;
      workbenchSnapshotDelta?: (
        base: string
      ) => Promise<{ queue: WorkbenchQueue } | { delta: import('../lib/workbench-delta').WorkbenchQueueDelta } | { same: true }>;
      workbenchSetFilters: (filters: QueueFilters) => Promise<WorkbenchQueue>;
      workbenchQueue: (force?: boolean) => Promise<WorkbenchQueue>;
      workbenchGroup: (correction: GroupingOverride) => Promise<WorkbenchQueue>;
      workbenchBriefing: (id: string) => Promise<WorkbenchQueue>;
      workbenchFreshness: (snapshot: ReviewSnapshot) => Promise<FreshnessResult>;
      generateExplainer: (req: GenerateExplainerRequest) => Promise<InteractiveExplainer>;
      cancelExplainer: (req: GenerateExplainerRequest) => Promise<void>;
      getExplanationPatch: (req: import('../lib/explanation-options').ExplanationPreviewRequest) => Promise<string | undefined>;
      getExplanationSetup: (req: GenerateReviewRequest) => Promise<import('../lib/explanation-options').ExplanationSetup>;
      /** GitHub's answer for a setup that came from saved data. Returns the unsubscribe function. */
      onExplanationSetupUpdate?: (
        callback: (update: import('../lib/explanation-options').ExplanationSetupUpdate) => void
      ) => () => void;
      startReview: (req: GenerateReviewRequest) => Promise<StartReviewResult>;
      cancelReview: (reviewId: string) => Promise<void>;
      getConfig: () => Promise<{ githubToken: string | null }>;
      githubAuthOptions: () => Promise<{ web: boolean }>;
      startOAuth: () => Promise<void>;
      cancelOAuth: () => Promise<void>;
      beginGitHubSignIn: () => Promise<GitHubDevicePrompt>;
      completeGitHubSignIn: (id: string) => Promise<string>;
      cancelGitHubSignIn: (id: string) => Promise<void>;
      getAuthState: () => Promise<{ authenticated: boolean; login: string | null; scopes?: string[] | null; tokenKind?: GitHubTokenKind }>;
      onGitHubAccessChanged?: (callback: (access: { login: string | null; scopes?: string[] | null; tokenKind?: GitHubTokenKind }) => void) => () => void;
      signOut: () => Promise<void>;
      savePat: (token: string, prUrl?: string) => Promise<string>;
      listReviews: () => Promise<ReviewHistoryEntry[]>;
      loadReview: (id: string) => Promise<ReviewGuide>;
      /** Finished topics of a running explanation, with placeholders; null once it has finished. */
      loadDraftReview: (id: string) => Promise<ReviewGuide | null>;
      /** Draws one planned diagram of a saved explanation and saves it (docs/diagrams.md). */
      drawExplanationDiagram: (
        reviewId: string,
        placeId: string,
        intentId: string
      ) => Promise<{ status: 'ready' | 'dropped' | 'skipped'; reason?: string }>;
      /**
       * Write Brief (src/brief-service.ts): the Brief pass alone on a saved explanation. Saves the Brief, or the reason
       * there is none; the reader reloads on the history entry's `briefAt`.
       */
      writeExplanationBrief: (reviewId: string) => Promise<import('../components/ExplanationBrief').WriteBriefOutcome>;
      cancelExplanationBrief: (reviewId: string) => Promise<void>;
      deleteReview: (id: string) => Promise<void>;
      deleteAllReviews: () => Promise<void>;
      exportReview: (id: string) => Promise<string | null>;
      explanationExportInfo: (repos: string[]) => Promise<import('../lib/explanation-snapshot').ExplanationExportInfo>;
      exportExplanationHtml: (snapshot: unknown, options?: { passphrase?: string }) => Promise<string | null>;
      shareStatus: () => Promise<import('./share-service').ShareStatus>;
      shareBeginSignIn: () => Promise<import('./share-service').ShareSignInPrompt>;
      shareCompleteSignIn: (id: string) => Promise<import('./share-service').ShareStatus>;
      shareSignInMethod: () => Promise<'web' | 'code'>;
      shareBeginWebSignIn: () => Promise<import('./share-service').ShareWebSignIn>;
      shareCompleteWebSignIn: (id: string) => Promise<import('./share-service').ShareStatus>;
      shareCancelSignIn: (id?: string) => Promise<void>;
      shareSignOut: () => Promise<void>;
      shareResetSignIn: () => Promise<void>;
      shareLinks: () => Promise<import('./share-service').SharedLinksList>;
      shareCopyLink: (id: string) => Promise<void>;
      sharePostComment: (id: string, prUrl: string, options?: { retry?: boolean }) => Promise<{ commentId: number }>;
      shareCommentChoice: (repo: string) => Promise<boolean>;
      saveShareCommentChoice: (repo: string, on: boolean) => Promise<void>;
      shareDeleteLink: (id: string, options?: { deleteComment?: boolean; deleteArtifact?: boolean }) => Promise<{ commentError?: string; artifactError?: string }>;
      shareCreateLink: (
        snapshot: unknown,
        options: import('./share-service').ShareLinkOptions,
        repos: string[]
      ) => Promise<import('./share-service').ShareLinkResult>;
      shareAttachArtifact: (
        id: string,
        prUrl: string,
        snapshot: unknown,
        options: import('./share-service').AttachOptions
      ) => Promise<import('../lib/pr-artifact-attach').AttachResult>;
      shareAttachedArtifact: (prUrl: string) => Promise<import('../lib/pr-artifact-attach').AttachedArtifact | null>;
      importReview: () => Promise<ReviewHistoryEntry | null>;
      /** Settings › Diagnostics › Sync health. Optional: preview fixtures may leave it out. */
      syncHealth?: () => Promise<import('../lib/sync-health').SyncHealthSnapshot>;
      checkSyncHealth?: (urls: string[]) => Promise<import('../lib/sync-health').SyncHealthSnapshot>;
      setSyncHealthEnabled?: (enabled: boolean) => Promise<import('../lib/sync-health').SyncHealthSnapshot>;
      clearSyncHealth?: () => Promise<import('../lib/sync-health').SyncHealthSnapshot>;
      onSyncHealthChanged?: (callback: () => void) => () => void;
      diagnosticsReport?: () => Promise<unknown>;
      /** Saves one diagnostics file: app, system and startup details, sync health, and the renderer's slow interactions. Resolves to the path, or null if cancelled. */
      exportDiagnostics?: (
        renderer?: import('../lib/diagnostics').RendererDiagnostics,
        options?: { includeUsageTargets?: boolean }
      ) => Promise<string | null>;
      /** The reader switched to these PRs or returned to Gnosis. Main reads them again, at most every 30 s each. */
      refreshOpenPr?: (urls: string[]) => void;
      /** The reader switched to a queue view: main reads its first screenful of rows, skipping any read within 30 s. */
      refreshQueueRows?: (urls: string[]) => void;
      /** Resting on a saved view or sidebar section: prepare its top rows at queue priority. An empty list cancels. */
      prOpenViewHover?: (targets: OpenTarget[]) => void;
      onReviewProgress: (callback: (reviewId: string, chunk: string, isThinking: boolean) => void) => void;
      offReviewProgress: () => void;
      onReviewToolUse: (callback: (reviewId: string, toolName: string) => void) => void;
      offReviewToolUse: () => void;
      onReviewPhase: (callback: (reviewId: string, phase: string) => void) => void;
      offReviewPhase: () => void;
      onReviewCompleted: (callback: (reviewId: string) => void) => void;
      offReviewCompleted: () => void;
      onReviewFailed: (callback: (reviewId: string, error: string) => void) => void;
      offReviewFailed: () => void;
      onReviewStats: (callback: (reviewId: string, inputBytes: number) => void) => void;
      offReviewStats: () => void;
      takeDeepLinks?: () => Promise<import('./deep-link-service').DeepLinkDelivery[]>;
      onDeepLink?: (callback: (item: import('./deep-link-service').DeepLinkDelivery) => void) => () => void;
      onNotification?: (callback: (message: import('../lib/notification-routing').NotificationMessage) => void) => () => void;
      /** The PR shown in this window's active workspace. */
      notificationContext?: (activeUrl?: string) => void;
      notificationAction?: (kind: import('../lib/notification-routing').NotificationKind, action: 'clicked' | 'dismissed' | 'timedOut') => void;
      notificationIntroduce: (accept: boolean) => Promise<'desktop' | 'toast' | 'none'>;
      sendTestNotification: () => Promise<'desktop' | 'toast' | 'none'>;
      /** A pause choice, or `false` to resume. `true` is the hour, for older callers. */
      pauseNotifications: (paused: import('../lib/notification-settings').PauseChoice | boolean) => Promise<import('../lib/notification-settings').NotificationPreferences>;
      /** "Snooze 1 h" or "Mark read" on a notification toast. Local only. */
      notificationQuickAction?: (action: import('../lib/notification-actions').QuickAction, delivery: import('../lib/notification-routing').NotificationDelivery) => Promise<void>;
      /** Sends a reply typed in a notification again, after GitHub refused it. */
      notificationReply?: (reply: import('../lib/notification-events').NotificationReplyTarget, text: string) => Promise<void>;
      notificationStatus: () => Promise<{ supported: boolean; blocked: boolean }>;
      /** Which System Settings panes this system can open for notifications and the menu bar. */
      systemSettingsPanes: () => Promise<import('../lib/desktop-setup').SystemSettingsPanes>;
      /** Opens an allow-listed System Settings pane. False when there is none, or it did not open. */
      openSystemSettings: (pane: import('../lib/desktop-setup').SystemSettingsPane) => Promise<boolean>;
      /** Opens the menu bar summary panel under the icon (macOS). */
      showMenubarPanel: () => Promise<import('../lib/desktop-setup').MenubarShowResult>;
      getPrBadgePreview: (url: string) => Promise<import('../lib/pr-badge-preview').PrBadgePreview | null>;
      loadFileFilters: () => Promise<FileFilterState>;
      updateFileFilters: (action:FileFilterAction) => Promise<FileFilterState>;
      getFileClassifications: (request:PrFileRequest) => Promise<Record<string,FileKinds>>;
      onFileFiltersChanged: (callback:(state:FileFilterState)=>void) => () => void;
      onFileClassificationsChanged: (callback:(key:string,kinds:Record<string,FileKinds>)=>void) => () => void;
      onWorkspaceShortcut: (callback: (action: NonNullable<ReturnType<typeof import('../lib/workspace-tabs').workspaceShortcut>>) => void) => () => void;
      onHistoryNavigate: (callback: (direction: -1 | 1) => void) => () => void;
      /** Whether macOS has hidden the traffic lights for full screen. Absent in browser fixtures. */
      isFullScreen?: () => Promise<boolean>;
      onFullScreenChange?: (callback: (fullScreen: boolean) => void) => () => void;
      /** Recolours the Windows and Linux caption buttons drawn over the title bar row. */
      setWindowChromeTheme?: (dark: boolean) => void;
      sendSlideChat: (req: SendSlideChatRequest) => Promise<string>;
      onChatProgress: (callback: (chunk: string) => void) => void;
      offChatProgress: () => void;
      onChatTrace: (
        callback: (event: {
          requestId?: string;
          steps: import('../lib/chat-trace').ChatTraceStep[];
          /** New-side lines the PR-wide context sent, by path: the only lines citations may point at. */
          citable?: Record<string, [number, number][]>;
        }) => void
      ) => () => void;
      conflictResolution: (request: import('../lib/conflict-resolution').ConflictRequest) => Promise<import('../lib/conflict-resolution').ConflictReply>;
      /** Asks the selected model about one conflict (lib/conflict-model.ts). Each request answers on its own. */
      conflictModel?: (request: import('../lib/conflict-model').ConflictModelRequest) => Promise<import('../lib/conflict-model').ConflictModelOutcome>;
      /** Stops one conflict's model request, waiting or running. */
      cancelConflictModel?: (request: import('../lib/conflict-model').ConflictModelRequest) => Promise<void>;
      /** The PR header's conflict line (lib/conflict-header.ts); asking also prepares the PR's conflicts in the background. */
      conflictHeader: (url: string, headSha: string) => Promise<import('../lib/conflict-header').ConflictHeader | null>;
      conflictTypeCheck: (id: string) => Promise<import('../lib/conflict-resolution').ConflictTypeCheck | null | undefined>;
      cancelConflictTypeCheck: (id: string) => Promise<void>;
      /** The saved draft as it is now, while it is being edited (#517). */
      conflictDraft?: (id: string) => Promise<import('../lib/conflict-resolution').ConflictSession | null>;
      onConflictTypeCheckChanged: (callback: (id: string) => void) => () => void;
      conflictPushed?: (url: string, headSha: string) => Promise<import('../lib/conflict-undo').PushedUpdate | null>;
      /** Local counts for Settings › Diagnostics › Conflict resolution stats (lib/conflict-stats.ts). Fire and forget. */
      recordConflictChoice?: (choice: import('../lib/conflict-stats').ConflictChoice) => void;
      conflictStats?: () => Promise<import('../lib/conflict-stats').ConflictStats>;
      resetConflictStats?: () => Promise<import('../lib/conflict-stats').ConflictStats>;
      /** Bytes the research clones use (src/research-repo.ts), and Clear, which returns the size after. */
      researchClonesSize?: () => Promise<number>;
      clearResearchClones?: () => Promise<number>;
      onConflictHeaderChanged: (callback: (url: string) => void) => () => void;
      /** The cascade preview before a push (lib/conflict-cascade.ts); asking starts it once per draft version. */
      conflictCascade?: (id: string, version: number, retry?: boolean) => Promise<import('../lib/conflict-cascade').CascadeState | null>;
      onConflictCascadeChanged?: (callback: (id: string) => void) => () => void;
      getPrActionState: (url: string, force?: boolean) => Promise<import('../lib/pr-actions').PrActionState>;
      /** Who may change the PR's reviewers, assignees, labels and milestone. */
      getPrPeopleAccess: (url: string) => Promise<import('../lib/pr-people').PrPeopleAccess>;
      getPrPeopleCandidates: (request: import('../lib/pr-people').PrPeopleCandidateRequest) => Promise<import('../lib/pr-people').PrPeopleCandidates>;
      editPrPeople: (edit: import('../lib/pr-people').PrPeopleEdit) => Promise<import('../lib/pr-people').PrPeopleEditResult>;
      /** Every PR's action state from one aliased read per repository; each entry fails alone. */
      getPrActionStates: (
        urls: string[],
        force?: boolean
      ) => Promise<({ state: import('../lib/pr-actions').PrActionState } | { error: string })[]>;
      getStackMergePlan: (urls: string[]) => Promise<import('../lib/pr-actions').PrMergePlan>;
      performPrAction: (request: import('../lib/pr-actions').PrActionRequest) => Promise<import('../lib/pr-actions').PrActionResult>;
      /** The Overview's "Since yesterday" events after `since` (#390). Local only. */
      getOverviewSince?: (since: number) => Promise<import('../lib/since-log').SinceEvent[]>;
      /** The generated summary of the changed sections (lib/since-review-summary.ts); null when it can't be had. */
      sinceReviewSummary?: (request: import('./since-review-service').SummaryRequest) => Promise<import('./since-review-service').SummaryResult | null>;
      /** The PR's changed files at the review baseline (lib/since-review.ts `revertedFiles`); null when they can't be read. */
      sinceReviewBaselineFiles?: (request: { url: string; baseSha: string; baseline: string }) => Promise<string[] | null>;
      /** "Changes since your review" (lib/since-review.ts): the comparison from a baseline commit to the head; null when signed out. */
      sinceReviewInterdiff?: (request: { url: string; from: string; to: string }) => Promise<import('../lib/since-review').Interdiff | null>;
      /** Lines changed since your review, one compare read per PR, cached (#390). */
      getRereviewLines?: (targets: import('../lib/rereview-lines').RereviewTarget[]) => Promise<import('../lib/rereview-lines').RereviewLines[]>;
      submitReview: (req: SubmitReviewRequest) => Promise<{ reviewUrl: string; droppedCommentCount: number }>;
      checkPrFreshness: (prUrl: string, headSha: string | undefined) => Promise<FreshnessResult>;
      loadOnboarding: () => Promise<OnboardingState>;
      saveOnboarding: (state: OnboardingState, account: string | null) => Promise<void>;
      applyOnboarding: (draft: SetupDraft, account: string | null) => Promise<Preferences>;
      loadHarnessEnvironment: () => Promise<HarnessEnvironment>;
      saveHarnessEnvironment: (provider: import('../lib/models').Provider, variables: EnvironmentVariable[]) => Promise<void>;
      onPreferencesChanged?: (callback: (prefs: Preferences) => void) => () => void;
      loadPreferences: () => Promise<Preferences>;
      savePreferences: (prefs: Preferences) => Promise<void>;
      /** Chat's panel widths and model choices only, without the settings side effects (lib/chat-preferences.ts). */
      saveChatPreferences: (
        patch: Partial<Pick<Preferences, 'chatPanelWidths' | 'chatModels' | 'chatContextTokens'>>
      ) => Promise<void>;
      searchPullRequests: () => Promise<PrSearchResult[]>;
      searchRepos: (query: string) => Promise<RepoSearchResult[]>;
      reRenderHunks: (review: ReviewGuide) => Promise<ReviewGuide>;
      prepareWorkflowGraph?: (target?: CheckTarget) => Promise<void>;
      getWorkflowRuns: (target: CheckTarget, options?: ChecksOptions) => Promise<WorkflowRuns | undefined>;
      /** Past job durations of the PR's running workflows, for check estimates. Optional: fixtures may leave it out. */
      getCheckHistory?: (input: CheckHistoryRequest) => Promise<CheckHistory>;
      getWorkflowGraph: (input: WorkflowGraphInput, options?: ChecksOptions) => Promise<WorkflowGraph | undefined>;
      getPrChecks: (target: CheckTarget, options?: ChecksOptions) => Promise<PrChecks | undefined>;
      /** PR artifacts (GitHub preview). Optional: fixtures without it show none. */
      getPrArtifacts?: (target: import('../lib/pr-artifacts').PrArtifactsTarget, options?: { force?: boolean; user?: boolean }) => Promise<import('../lib/pr-artifacts').PrArtifactsResult>;
      getCachedCheckDetails: (target: CheckSelection) => Promise<CheckDetails | undefined>;
      getCheckDetails: (target: CheckSelection, options?: { force?: boolean }) => Promise<CheckDetails>;
      getCheckLog: (target: CheckSelection) => Promise<CheckLog>;
      /** Starts a completed Actions job's log read when Checks selects it. Absent in fixtures. */
      prefetchCheckLog?: (target: CheckSelection) => void;
      rerunChecks: (target: CheckSelection & { mode: 'failed' | 'all' }) => Promise<void>;
      getPrStatus: {
        /** The saved status for this head revision, or null. Never contacts GitHub. */
        (prUrl: string, force: boolean, options: PrStatusOptions & { cachedOnly: true; headSha: string }): Promise<PrStatus | null>;
        (prUrl: string, force?: boolean, options?: Omit<PrStatusOptions, 'cachedOnly'>): Promise<PrStatus>;
      };
      getPrMetadata: (prUrl: string) => Promise<PrMetadata>;
      loadReviewImages: (reviewId: string, filePath: string, downloadLfs?: boolean) => Promise<import('../lib/review-images').ReviewImageComparison>;
      loadPrImage: (url: string) => Promise<string>;
      getCachedReviewThreads: (prUrl: string) => Promise<import('../lib/review-threads').GitHubReviewThreads | undefined>;
      feedbackAction: (req: import('../lib/review-threads').FeedbackAction) => Promise<void>;
      /** `revalidate` refreshes a displayed saved copy at foreground priority. */
      getReviewThreads: (prUrl: string, refresh?: boolean, options?: { revalidate?: boolean }) => Promise<GitHubReviewThreads>;
      createReviewComment: (req: CreateReviewCommentRequest) => Promise<void>;
      reviewCommentAction: (req: ReviewCommentAction) => Promise<GitHubReviewThread>;
      reviewThreadAction: (req: ReviewThreadAction) => Promise<GitHubReviewThread>;
      previewSuggestionCommit: (
        req: import('../lib/suggestion-commit').SuggestionCommitRequest
      ) => Promise<import('../lib/suggestion-commit').SuggestionCommitPreview>;
      commitSuggestions: (
        req: import('../lib/suggestion-commit').SuggestionCommitWrite
      ) => Promise<import('../lib/suggestion-commit').SuggestionCommitResult>;
      openStagedEdit: (
        req: import('../lib/staged-edits').StagedEditOpenRequest
      ) => Promise<import('../lib/staged-edits').StagedEditOpened>;
      saveStagedEdit: (req: import('../lib/staged-edits').StagedEditSaveRequest) => Promise<import('../lib/staged-edits').StagedEdit[]>;
      stagedEdits: (req: import('../lib/staged-edits').StagedEditListRequest) => Promise<import('../lib/staged-edits').StagedEdit[]>;
      discardStagedEdits: (
        req: import('../lib/staged-edits').StagedEditDiscardRequest
      ) => Promise<import('../lib/staged-edits').StagedEdit[]>;
      onUpdateAvailable: (callback: (info: UpdateInfo) => void) => void;
      offUpdateAvailable: () => void;
      onUpdateStatus: (callback: (status: AppUpdateStatus) => void) => void;
      offUpdateStatus: () => void;
      dismissUpdate: (version: string) => Promise<void>;
      getUpdateStatus: () => Promise<AppUpdateStatus>;
      installUpdate: () => Promise<AppUpdateStatus>;
      /** Settings › Updates (#404). */
      getUpdateChannel: () => Promise<UpdateChannelInfo>;
      setUpdateChannel: (channel: UpdateChannel) => Promise<UpdateChannelInfo>;
      checkForUpdateNow: () => Promise<UpdateChannelInfo>;
      onUpdateChannelChanged: (callback: (info: UpdateChannelInfo) => void) => () => void;
      openExternal: (url: string) => Promise<void>;
      openLogsDirectory: () => Promise<void>;
      /** Open in editor (#405): a PR file at a line, from the repository's linked local clone. */
      openInEditor: (
        request: import('../lib/editor-preference').OpenInEditorRequest
      ) => Promise<import('../lib/editor-preference').OpenInEditorResult>;
      openReviewPrompt: (id: string) => Promise<void>;
      detectBinaryPath: (name: string) => Promise<string>;
      checkCliInstalled: (provider: string, refresh?: boolean) => Promise<{ installed: boolean; resolvedPath: string }>;
      onShowTrayPrompt: (callback: () => void) => void;
      offShowTrayPrompt: () => void;
      onNewReviewInHistory: (callback: () => void) => void;
      offNewReviewInHistory: () => void;
      markReviewRead: (id: string) => Promise<void>;
      getPrState: (prUrl: string) => Promise<{ prState: 'open' | 'merged' | 'closed'; headSha: string }>;
      getPrFiles: (prUrl: string) => Promise<ChangedFile[]>;
      pickRepoDir: () => Promise<string | null>;
      getLocalClones: () => Promise<import('../lib/local-clone').LocalCloneStatus[]>;
      connectLocalClone: (repo: string, directory: string) => Promise<import('../lib/local-clone').LocalCloneStatus[]>;
      disconnectLocalClone: (repo: string) => Promise<import('../lib/local-clone').LocalCloneStatus[]>;
      setLocalCloneTypeCheck: (repo: string, on: boolean) => Promise<import('../lib/local-clone').LocalCloneStatus[]>;
      getLocalWork: () => Promise<import('../lib/local-work').LocalWorkSnapshot>;
      refreshLocalWork: (reason: import('../lib/local-work').LocalWorkRefreshReason) => Promise<import('../lib/local-work').LocalWorkSnapshot>;
      getLocalWorkChanges: (request: import('../lib/local-work-base').LocalChangesRequest) => Promise<import('../lib/local-work-base').LocalChanges>;
      getLocalWorkState: (repo: string, path: string) => Promise<string>;
      getLocalWorkBases: (repo: string, path: string) => Promise<import('../lib/local-work-base').LocalWorkBases>;
      /** The Commits tab of a worktree (docs/local-work.md, iteration 3). */
      getLocalWorkCommits: (request: import('../lib/local-commits').LocalCommitsRequest) => Promise<import('../lib/local-commits').LocalCommits>;
      getLocalWorkCommit: (request: import('../lib/local-commits').LocalCommitRequest) => Promise<import('../lib/pr-changes').PrChanges>;
      /** Local work's viewed versions (lib/local-viewed.ts): kept by blob SHA in the app's storage. */
      reportViewed?: (report: import('../lib/viewed-sync').ViewedReport) => void;
      onViewedPull?: (callback: (pull: import('../lib/viewed-sync').ViewedPull) => void) => () => void;
      getViewedSyncStatus?: () => Promise<import('../lib/viewed-sync').ViewedSyncStatus>;
      onViewedSyncStatus?: (callback: (status: import('../lib/viewed-sync').ViewedSyncStatus) => void) => () => void;
      getLocalViewedHistory: (url: string) => Promise<import('../lib/local-viewed').LocalViewedListed[]>;
      saveLocalViewed: (entry: import('../lib/local-viewed').LocalViewedSave) => Promise<boolean>;
      readLocalViewed: (sha: string) => Promise<string | undefined>;
      onLocalWorkChanged: (callback: (snapshot: import('../lib/local-work').LocalWorkSnapshot) => void) => () => void;
      /** Worktree terminals (docs/terminal.md): asked for by repository and worktree only. */
      openTerminal: (repo: string, path: string, size?: { cols: number; rows: number }) => Promise<import('../lib/terminal-sessions').TerminalInfo>;
      listTerminals: (repo: string, path: string) => Promise<import('../lib/terminal-sessions').TerminalInfo[]>;
      attachTerminal: (repo: string, path: string, id: string) => Promise<import('../lib/terminal-sessions').TerminalAttach>;
      writeTerminal: (id: string, data: string) => void;
      resizeTerminal: (id: string, cols: number, rows: number) => void;
      closeTerminal: (repo: string, path: string, id: string) => Promise<boolean>;
      onTerminalActivity: (callback: (activity: { folder: string }) => void) => () => void;
      onTerminalOutput: (callback: (output: import('../lib/terminal-sessions').TerminalOutput) => void) => () => void;
      onTerminalExit: (callback: (exit: { id: string; exitCode: number | null }) => void) => () => void;
      /** Whether a worktree terminal has focus, so main gives it the zoom keys (src/terminal-zoom.ts). */
      setTerminalFocus?: (focused: boolean) => void;
      /** Find on this screen (⌘F, src/find-bar.ts). Absent in browser fixtures without the find bridge. */
      find?: import('../lib/find-in-page').FindPageApi;
      saveTerminalFont: (patch: import('../lib/terminal-font').TerminalFontPreferences) => Promise<void>;
      onTerminalZoom?: (callback: (zoom: import('../lib/terminal-font').TerminalZoom) => void) => () => void;
      getTerminalApps: () => Promise<{ apps: import('../lib/terminal-apps').TerminalApp[]; preferred?: import('../lib/terminal-apps').TerminalAppKind }>;
      openTerminalApp: (
        repo: string,
        path: string,
        choose?: import('../lib/terminal-apps').TerminalAppKind
      ) => Promise<import('../lib/terminal-apps').OpenTerminalAppResult>;
      /** Open in worktree (docs/local-work.md). */
      openPrWorktree: (request: { pr: import('../lib/pr-worktree').WorktreePr; remote?: string }) => Promise<import('../lib/pr-worktree').OpenWorktreeResult>;
      cancelPrWorktree: () => Promise<void>;
      onWorktreeProgress: (callback: (progress: { phase: import('../lib/pr-worktree').WorktreePhase }) => void) => () => void;
      getWorktreeRemoval: (repo: string, path: string, prHeadSha?: string) => Promise<import('../lib/pr-worktree').WorktreeRemoval>;
      removeWorktree: (repo: string, path: string, request: { force?: boolean; token?: string; prHeadSha?: string }) => Promise<import('../lib/pr-worktree').WorktreeRemoveResult>;
      deleteWorktreeBranch: (repo: string, branch: string, prHeadSha?: string) => Promise<{ status: 'deleted' } | { status: 'kept'; message: string }>;
      getWorktreeSync: (repo: string, path: string, pr: import('../lib/pr-worktree').WorktreePr, reason: 'open' | 'focus' | 'poll' | 'manual') => Promise<import('../lib/pr-worktree').WorktreeSync>;
      pullWorktree: (repo: string, path: string, pr: import('../lib/pr-worktree').WorktreePr, target: string) => Promise<import('../lib/pr-worktree').WorktreeSync>;
      addWorktreeForkRemote: (repo: string, path: string, pr: import('../lib/pr-worktree').WorktreePr) => Promise<{ remote: string }>;
      getWorktreeSetup: (repo: string) => Promise<{ suggestion?: string }>;
      saveWorktreeSetup: (repo: string, setup: import('../lib/pr-worktree').WorktreeSetup) => Promise<import('../lib/local-clone').LocalCloneStatus[]>;
      runWorktreeSetup: (repo: string, path: string) => Promise<import('../lib/terminal-sessions').TerminalInfo | undefined>;
      openWorktreeInEditor: (repo: string, path: string) => Promise<import('../lib/editor-preference').OpenInEditorResult>;
      pickWorktreeFolder: () => Promise<string | null>;
      cloneForWorktree: (repo: string) => Promise<{ status: 'cloned'; path: string } | { status: 'cancelled' } | { status: 'failed'; message: string }>;
      cancelCloneForWorktree: () => Promise<void>;
      onCloneProgress: (callback: (progress: { repo: string; text: string }) => void) => () => void;
      listRepoRefs: (
        repoPath: string,
      ) => Promise<{
        branches: string[];
        tags: string[];
        defaultBase: string | null;
        defaultHead: string | null;
        error?: string;
      }>;
      validateLocalRepo: (
        repoPath: string,
        baseRef: string,
        headRef: string,
      ) => Promise<import('../lib/types').ValidateLocalRepoResult>;
      platform: NodeJS.Platform;
      isPackaged: boolean;
      linkScheme?: string;
      /** Present only when GNOSIS_PERF_TRACE is set. */
      perfMark?: (name: string) => void;
      /** Present only when GNOSIS_PERF_TRACE is set. Prints `[perf] <name> <value>` in main. */
      perfNote?: (name: string, value: unknown) => void;
      /** GNOSIS_PREDICT=off: navigation predictions never run. */
      predictOff?: boolean;
    };
  }
}

export {};
