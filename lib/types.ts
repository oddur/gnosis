import type { SvgIllustration } from './svg-illustration';
import type { MechanismScene } from './mechanism';
import type { ReviewSnapshot } from './workbench';
import type { ModelId, Provider } from './models';

export type SlideType = 'foundation' | 'feature' | 'refactor' | 'bugfix' | 'test' | 'config' | 'docs';

export interface CiCheck {
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: string | null;
  url: string | null;
}

export interface ReviewSummary {
  approved: number;
  changesRequested: number;
  commented: number;
}

export interface DiffHunk {
  filePath: string;
  hunkHeader: string;
  content: string;
  language: string;
  /**
   * The code theme's Shiki `<pre>` (lib/highlight.ts `codeThemeShell`), which readers take the theme from. Main sets it
   * on load; files saved before then hold the full highlighted hunk, which reads the same.
   */
  renderedHtml: string;
  /**
   * Focused sections (#562): the slice of the hunk this entry shows, as ranges of indexes into `content` lines. Unset
   * for a whole hunk. A renderer that doesn't read ranges shows the whole hunk, which is still correct (#563 draws them).
   */
  lineRanges?: { start: number; end: number }[];
  /** The slice's ID (`<hunkId>:<hash>`) and its symbol label, such as `fn supersede (impl EntityDrainState)`. */
  sliceId?: string;
  label?: string;
  /** A proven move: this is the new copy of a definition from `filePath`'s old lines. */
  movedFrom?: import('./explanation-focus').SliceMoveSource;
}

export interface ReviewCheck {
  text: string;
  filePath?: string;
  startLine?: number;
}

export interface EducationNote {
  concept: string;
  explanation: string;
}

export type SlideImportance = 'critical' | 'important' | 'minor';

export interface ExplainerIdea {
  title: string;
  description: string;
}

export interface InteractiveExplainer {
  version: 1;
  title: string;
  description: string;
  assumptions: string[];
  sources: { filePath: string; explanation: string }[];
  html: string;
  css: string;
  javascript: string;
}

export interface GenerateExplainerRequest {
  reviewId: string;
  slideId: string;
  refinement?: string;
}

export interface FileChangeSummary {
  filePath: string;
  summary: string;
}

export interface InlineExplanation {
  filePath: string;
  line: number;
  side: DiffSide;
  /** Exact source line, used to verify the generated location before display. */
  code: string;
  text: string;
}

/** Saved D2 source; named captions identify the overview or a native board path. */
export interface D2DiagramSpec {
  source: string;
  caption?: string;
  kind?: 'map' | 'walkthrough' | 'comparison';
  steps?: {
    board?: string;
    title: string;
    description: string;
    /** Exact D2 node or connection identifiers to spotlight on a shared board. */
    focus?: string[];
    /** The meaningful event or difference from the previous view. */
    change?: string;
    evidence?: { filePath: string; startLine: number };
  }[];
}

export interface Slide {
  id: string;
  slideNumber: number;
  /**
   * The section's id across versions (lib/section-ids.ts): a section kept after a push keeps it, a new or rewritten one
   * gets a fresh one. Links, the reading position and viewed state resolve through it. Absent in older explanations:
   * their ids come from their numbers (`sectionStableId`).
   */
  stableId?: string;
  title: string;
  slideType: SlideType;
  narrative: string;
  /**
   * Optional depth under the narrative, shown collapsed: edge cases, other triggers, what the tests assert. Markdown;
   * its excerpts follow the narrative's rules and share its limit (lib/explanation-excerpts.ts `normalizeSectionExcerpts`).
   */
  details?: string;
  /**
   * The optional prose cross-check's notes (lib/narrative-review.ts): a claim it could not correct in place ends with a
   * mark naming one of these. Absent when the check did not run or found nothing.
   */
  narrativeChecks?: import('./narrative-review').NarrativeCheck[];
  reviewFocus: string | null;
  /**
   * Sentences, checks or headings the grounding check removed from this section because they named code its sources do
   * not show (lib/explanation-grounding-pass.ts): the verification line names the section (lib/explanation-cant-tell.ts
   * `explanationVerificationNote`). Absent when none were removed, and in explanations written before the count was saved.
   */
  groundingRemoved?: number;
  diffHunks: DiffHunk[];
  /** Sections (1-based) that show hunks this topic lists but an earlier section owns (#560). */
  shownIn?: number[];
  /**
   * Code-class tags (lib/hunk-tags.ts): each shown entry's tag, by `hunkTagKey`, from the rules or the writer. Absent in
   * explanations written before tags, and when no entry has one. A kept section keeps its tags.
   */
  hunkTags?: Record<string, import('./hunk-tags').HunkTagEntry>;
  contextSnippets: string[];
  affectedFiles: string[];
  /** Short file header summaries scoped to the hunks in this topic. */
  fileSummaries?: FileChangeSummary[];
  /** Selective line notes of explanations written before symbol notes (`ReviewGuide.symbolNotes`): still shown. */
  inlineExplanations?: InlineExplanation[];
  dependsOn: string[];
  mermaidDiagram?: string | null;
  d2Diagram?: D2DiagramSpec | null;
  mechanism?: MechanismScene | null;
  svgIllustration?: SvgIllustration | null;
  /**
   * The section's diagrams (lib/explanation-diagrams.ts), shown above its code. Absent in explanations saved before
   * them: `mermaidDiagram` and `svgIllustration` are mapped into one diagram on read.
   */
  diagrams?: import('./explanation-diagrams').ExplanationDiagram[];
  /** The diagrams the plan asked for that are not drawn yet, for Draw (On request, or after a usage pause). */
  diagramPlan?: DiagramPlan;
  reviewChecks?: ReviewCheck[];
  /** Background notes of explanations saved before terms (lib/explanation-terms.ts); still shown as they were. */
  educationNotes?: EducationNote[];
  // AI-assigned importance. "critical" = auth, data integrity, API
  // contract changes. "important" = core logic, new features.
  // "minor" = config, docs, test boilerplate, import reordering.
  importance?: SlideImportance;
  explainerIdea?: ExplainerIdea | null;
  explainer?: InteractiveExplainer;
  /** Snapshot of relevant source at review time, used only on demand. */
  explainerContext?: string;
  /** Only in an explanation that is still generating: a topic that is not written yet. */
  draftStatus?: 'queued' | 'writing' | 'failed';
  draftError?: string;
}

// Intermediate types for raw AI response (before hunk resolution)
export interface AISlide {
  id: string;
  slideNumber: number;
  title: string;
  slideType: SlideType;
  narrative: string;
  details?: string;
  reviewFocus: string | null;
  diffHunkIds: string[];
  contextSnippets: string[];
  affectedFiles: string[];
  /** Short file header summaries scoped to the hunks in this topic. */
  fileSummaries?: FileChangeSummary[];
  dependsOn: string[];
  mermaidDiagram?: string | null;
  d2Diagram?: D2DiagramSpec | null;
  mechanism?: MechanismScene | null;
  svgIllustration?: SvgIllustration | null;
  reviewChecks?: ReviewCheck[];
  educationNotes?: EducationNote[];
  /** Terms this slide defines (lib/explanation-terms.ts); they join the review's `terms`. */
  terms?: import('./explanation-terms').SectionTerms;
  importance?: SlideImportance;
  explainerIdea?: ExplainerIdea | null;
}

export interface WebSource {
  url: string;
  title: string;
}

// Claude Code conventions discovered in the target repo — fed into
// the review prompt and surfaced on the overview slide so the user
// knows what the AI saw.
export interface ProjectClaudeContext {
  /** Full CLAUDE.md contents, truncated at a hard cap. */
  projectInstructions: string | null;
  /** CLAUDE.md size in bytes before any truncation — shown in the UI. */
  projectInstructionsBytes?: number;
  /** The guideline files in `projectInstructions`, in order (lib/claude-context.ts `collectGuidelines`). */
  guidelineSources?: string[];
  /** A PR's changed guideline files: `projectInstructions` holds their base version, never the PR's. */
  changedGuidelines?: string[];
  commands: { name: string; summary: string }[];
  agents: { name: string; summary: string }[];
  skills: { name: string; summary: string }[];
}

export interface AIReviewGuide {
  prTitle: string;
  prDescription: string;
  prUrl: string;
  author: string;
  summary: string;
  riskLevel: 'low' | 'medium' | 'high';
  riskRationale: string;
  totalFilesChanged: number;
  totalLinesChanged: number;
  /** The model's raw shape detection; parsing replaces it with `shapeInfo` (lib/explanation-shape.ts). */
  shapes?: unknown;
  /** A field of older answers; parsing drops it. */
  shape?: unknown;
  /** The detected shapes after the caps and fallbacks. Absent when the shape was set and nothing was detected. */
  shapeInfo?: import('./explanation-shape').ShapeInfo;
  slides: AISlide[];
  webSources?: WebSource[];
}

/** Planned diagrams a place has not drawn: their intents and the code a later Draw reads. */
export interface DiagramPlan {
  intents: import('./explanation-diagrams').DiagramIntent[];
  /** The diagram calls' context, kept so Draw works after the explanation is saved. Main keeps it to itself. */
  context?: string;
  /** Set in place of `context` on what the reader gets: the saved explanation has the code to draw from. */
  canDraw?: true;
  /** Intents that were drawn and dropped: no Draw button for them. */
  dropped?: string[];
  /** Only in an explanation that is still generating: the intents being drawn now (a placeholder holds their place). */
  drawing?: string[];
}

/** A proposed teaching goal, verified by the writer against the actual source. */
export interface DiagramBrief {
  question: string;
  takeaway: string;
  assumedKnowledge: string[];
  essentialConcepts: string[];
  omit: string[];
  visualApproach: string;
}

// Planner output for two-phase review generation
export interface TopicPlan {
  title: string;
  slideType: SlideType;
  importance: SlideImportance;
  hunkIds: string[];
  dependsOn: string[];
  order: number;
  narrativeBrief: string; // 1-2 sentence direction for the writer
  /** Plans saved before diagram intents; still read. Strings preserve plans saved by earlier versions. */
  diagramBrief?: DiagramBrief | string | null;
  /** The topic's planned diagrams (lib/explanation-diagrams.ts). */
  diagrams?: import('./explanation-diagrams').DiagramIntent[];
  /** Questions the diff alone cannot answer, for research (lib/research-prompt.ts). Absent in older plans. */
  openQuestions?: string[];
  /**
   * Cross-file research: the same questions typed, each with its kind and target (lib/research-questions.ts). Absent
   * when the planner was not asked for kinds.
   */
  typedQuestions?: import('./research-questions').TypedQuestion[];
  /** An update's planner: the kept section this topic follows ("K2") or "end" (lib/explanation-reuse.ts). */
  after?: string;
}

export interface PlannerOutput {
  summary: string;
  riskLevel: 'low' | 'medium' | 'high';
  riskRationale: string;
  storyArc: string; // Overall narrative thread connecting all topics
  /** The model's raw shape detection; parsing replaces it with `shapeInfo` (lib/explanation-shape.ts). */
  shapes?: unknown;
  /** A field of older plans; parsing drops it. */
  shape?: unknown;
  /** The detected shapes after the caps and fallbacks. Absent when the shape was set and nothing was detected. */
  shapeInfo?: import('./explanation-shape').ShapeInfo;
  topics: TopicPlan[];
  /** The overview's planned diagrams (lib/explanation-diagrams.ts). */
  overviewDiagrams?: import('./explanation-diagrams').DiagramIntent[];
  /** Reduce noise: hunks the planner judged not worth explaining (lib/explanation-noise.ts). Absent when the level is Off. */
  noise?: { hunkId: string; reason: string }[];
}

// Writer output for a single slide in two-phase generation
export interface WriterSlideOutput {
  title?: string; // Source-verified title; older writers fall back to the planner title.
  fileSummaries?: FileChangeSummary[];
  narrative: string;
  /** Optional collapsed depth under the narrative (`Slide.details`). */
  details?: string;
  reviewFocus: string | null;
  contextSnippets: string[];
  mermaidDiagram?: string | null;
  d2Diagram?: D2DiagramSpec | null;
  mechanism?: MechanismScene | null;
  svgIllustration?: SvgIllustration | null;
  reviewChecks?: ReviewCheck[];
  /** Written before terms replaced Education mode's notes; new writers return `terms`. */
  educationNotes?: EducationNote[];
  /** Terms this section defines (lib/explanation-terms.ts); they join the review's `terms`. */
  terms?: import('./explanation-terms').SectionTerms;
  explainerIdea?: ExplainerIdea | null;
  /** The writer's code-class tags for the hunks it shows, by hunk ID (lib/hunk-tags.ts `normalizeWriterHunkTags`). */
  hunkTags?: Record<string, import('./hunk-tags').WriterHunkTag>;
}

export interface FileMetadata {
  filename: string;
  previousFilename?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  // Last commit date for this file BEFORE the PR (ISO string).
  // null if the file is new (added in this PR).
  lastModified?: string | null;
  // How many commits in this PR touch this file. >1 = churn.
  prCommitCount?: number;
}

export interface ReviewGuide {
  /** A local work explanation: the comparison it covers, the worktree state it read and the files it left out. */
  local?: import('./local-explanation').LocalExplanationInfo;
  explanationOptions?: import('./explanation-options').ExplanationOptions;
  /** Reduce noise: the level and the hunks left out of the explanation, listed in the overview. */
  noiseReduction?: import('./explanation-noise').NoiseReduction;
  /**
   * Each file's kinds as generation classified them (Changes' inventory: generated headers, the reader's overrides then),
   * by the explanation's path, for files whose kinds differ from their path's. The code-class rule tags read them
   * (lib/hunk-tags-changes.ts `explanationFileRule`). Absent in explanations written before tags.
   */
  fileKinds?: Record<string, import('./file-kinds').FileKinds>;
  /**
   * Public API changes (#397, lib/public-api.ts): the files whose public signatures the change adds, removes or changes,
   * read when the explanation was written. Files without such changes, or in languages without rules, are not listed.
   */
  publicApi?: import('./public-api').PublicApiFile[];
  /**
   * The repository's explanation style when generation started (#480, lib/explanation-style.ts): when the explanation
   * used it and the repository's style changes later, the explanation is out of date. Absent in older explanations.
   */
  styleDefault?: import('./explanation-style').StyleDefault;
  /** Set when the repository's Focused sections setting was on (#562): the code no section shows. */
  focusedSections?: import('./explanation-focus').FocusedSections;
  /** Immutable revisions and eligible image paths for on-demand previews. */
  baseSha?: string;
  baseRepo?: string;
  headRepo?: string;
  imageFiles?: string[];
  snapshot?: ReviewSnapshot;
  /** Assigned by the local store when loading a saved review. */
  reviewId?: string;
  prTitle: string;
  prDescription: string;
  prUrl: string;
  author: string;
  summary: string;
  /** The overview's diagrams (lib/explanation-diagrams.ts), shown under the summary. */
  overviewDiagrams?: import('./explanation-diagrams').ExplanationDiagram[];
  /** The overview's planned diagrams not drawn yet, for Draw. */
  overviewDiagramPlan?: DiagramPlan;
  /**
   * The Brief (lib/explanation-brief.ts): a one-page summary for a reviewer who will not read the code, shown as section
   * 0 of the Explanation in place of the Change overview. Written only for two or more sections with "Write a Brief"
   * on, or later with Write Brief. Absent in older explanations, and when it was not written.
   */
  brief?: import('./explanation-brief').ExplanationBrief;
  /** Why the Brief is not there although it was wanted: it failed its checks, timed out or its call failed. */
  briefUnavailable?: string;
  riskLevel: 'low' | 'medium' | 'high';
  riskRationale: string;
  totalFilesChanged: number;
  totalLinesChanged: number;
  neighborFileCount?: number;
  excludedFiles?: string[];
  generationDurationMs?: number;
  /**
   * The provider and model the explanation was written with, for display (#573). A briefing has no model choice in
   * `explanationOptions`, so this is where its model shows.
   */
  generatedWith?: { provider: Provider; model: ModelId; effort?: import('./effort').Effort };
  /** When the explanation was written (ISO), for its provenance line. Absent in older explanations. */
  generatedAt?: string;
  /**
   * The primary shape (lib/explanation-shape.ts); absent for General. With `shapeSource`, one of today's shapes.
   * Without it, an explanation from #691 saved one of that release's five shapes, mapped when read
   * (`readExplanationShape`). An explanation saved before shapes has neither and shows no shape line.
   */
  shape?: string;
  /** Up to two extra shapes, which only add their required points. */
  shapeExtras?: import('./explanation-shape').ExplanationShape[];
  /** The planner's one-line reason for each applied shape; none for a shape the reader set. */
  shapeReasons?: Partial<Record<import('./explanation-shape').ExplanationShape, string>>;
  shapeConfidence?: Partial<Record<import('./explanation-shape').ExplanationShape, import('./explanation-shape').ShapeConfidence>>;
  /** Whether the planner detected the shapes, or the reader set the Shape option. */
  shapeSource?: import('./explanation-shape').ShapeSource;
  /**
   * Terms the sections define, by id (lib/explanation-terms.ts): the first definition of each, with the section that
   * gave it. Narratives mark a term as `[[id]]` or `[[id|shown text]]`. Absent in older explanations.
   */
  terms?: import('./explanation-terms').ExplanationTerms;
  slides: Slide[];
  /**
   * Set when this explanation updated an earlier one after a push (lib/explanation-reuse.ts): the explanation it
   * updated, its revision, and how many sections were kept or written. `units` maps the viewed-part ids of the kept
   * hunks, old to new, so parts seen there stay seen. Absent for an explanation written whole.
   */
  reuse?: import('./explanation-reuse').ReuseInfo;
  /** The PR's base branch when the explanation was written: an update onto another base writes every section. */
  baseBranch?: string;
  /** A short note above each changed symbol, in Explanation diffs and Changes (lib/symbol-notes.ts). */
  symbolNotes?: import('./symbol-notes').SymbolNote[];
  headSha?: string;
  webSources?: WebSource[];
  /**
   * The verification note (lib/explanation-verification.ts): the commits read, the context given and the grounding
   * check's counts, shown as one line at the end of the overview. Built in code. Absent in older explanations.
   */
  verification?: import('./explanation-verification').ExplanationVerification;
  /**
   * Checked research findings the text references as `[F3]` (lib/research-findings.ts): facts and author claims, for
   * the citation chips. Absent without research.
   */
  findings?: import('./research-findings').SavedFinding[];
  /** "Open points a reviewer may want to raise": research's open questions, never stated as facts. */
  openPoints?: string[];
  /**
   * What the grounding check removed from the overview (lib/explanation-grounding-pass.ts), apart from the sections'
   * `groundingRemoved`: the verification line names the overview when it lost claims (lib/explanation-cant-tell.ts).
   * Saved by every new explanation, 0 included; absent in older ones.
   */
  overviewGroundingRemoved?: number;
  projectClaudeContext?: ProjectClaudeContext;
  // Full list of changed files with metadata (age, churn). Used by
  // the Remaining Changes section (files not in any slide) and by
  // file age/churn badges on diff headers.
  changedFiles?: FileMetadata[];
  /**
   * Present while the explanation is still generating. Finished topics are drafts: their text is
   * checked and the overview is rewritten before the explanation is saved.
   */
  draft?: { completed: number; total: number };
}

export interface PrStatus {
  checkSnapshot?: import('./pr-checks').PrChecks;
  ciError?: string;
  signals?: import('./queue-signals').QueueSignals;
  labels: string[];
  mergeable: boolean | null;
  isDraft: boolean;
  ciChecks: CiCheck[];
  ciConclusion: 'success' | 'failure' | 'pending' | 'neutral';
  reviewSummary: ReviewSummary;
  baseBranch: string;
  commitCount: number;
  requestedReviewers: string[];
  requestedTeams: string[];
  mergeableState: string | null;
  autoMerge: { method: string } | null;
  milestone: { title: string; dueOn: string | null } | null;
  /** The head revision this status describes. */
  headSha?: string;
  /** When GitHub last confirmed the status core: labels, reviewers and review summary. */
  checkedAt?: number;
  /** A saved copy shown while GitHub is read again. It never reports mergeability. */
  stale?: boolean;
  /**
   * Open, merged or closed, from the GitHub read behind this status. Saved copies omit it. It wins over an
   * older queue or tab copy of the PR, which never learns of a merge on its own.
   */
  lifecycle?: import('./pr-lifecycle').PrLifecycle;
  /** The PR as the GitHub read behind this status reported it. Saved copies omit it. */
  metadata?: PrMetadata;
}

/** `cachedOnly` returns the saved status for `headSha`, or null, without a GitHub request. */
export interface PrStatusOptions {
  cachedOnly?: boolean;
  /**
   * The queue's head. An opened read starts checks and signals for it at once, and discards them
   * when GitHub reports another head.
   */
  headSha?: string;
  /** The user opened this PR. Its first read is exempt from automatic pacing. */
  opened?: boolean;
}

export type DiffSide = 'LEFT' | 'RIGHT';
export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export interface PendingReviewComment {
  startLine?: number;
  id: string;
  filePath: string;
  line: number;
  side: DiffSide;
  body: string;
  hunkHeader: string;
  codeSnippet: string;
  slideIndex: number;
  /**
   * The new-side lines `startLine`..`line` exactly, at the head the comment was written on. Changes saves them with a
   * comment on new lines, so a suggestion in it can render as a diff (lib/suggestions.ts `draftSuggestionTarget`).
   */
  targetLines?: string[];
}

export interface SubmitReviewRequest {
  baseSha?: string;
  baseBranch?: string;
  prUrl: string;
  headSha: string;
  event: ReviewEvent;
  body: string;
  comments: { path: string; line: number; startLine?: number; side: DiffSide; body: string }[];
}

export interface ReviewHistoryEntry {
  explanationOptions?: import('./explanation-options').ExplanationOptions;
  /** The repository's Reduce noise level when generation started: a later change to it makes this explanation out of date. */
  noiseDefault?: import('./explanation-options').NoiseLevel;
  /** The repository's explanation style when generation started (#480): Regenerate follows a later change when it did. */
  styleDefault?: import('./explanation-style').StyleDefault;
  /** The explanation has symbol notes to show: Changes reads it for them (lib/symbol-notes.ts). */
  symbolNotes?: boolean;
  /** Its sections tag hunks with code-class tags: Changes reads it for them (lib/hunk-tags.ts). */
  hunkTags?: boolean;
  snapshot?: ReviewSnapshot;
  id: string;
  prTitle: string;
  prUrl: string;
  author: string;
  riskLevel: 'low' | 'medium' | 'high';
  status?: 'generating' | 'completed' | 'failed'; // undefined defaults to 'completed' (backward compat)
  error?: string;
  model?: ModelId;
  generationDurationMs?: number;
  /** How many sections the generated explanation has, for Settings › Usage. Unset before it completes, and on older entries. */
  sections?: number;
  savedAt: string; // ISO date string
  unread?: boolean;
  prState?: 'open' | 'merged' | 'closed';
  prHeadSha?: string;
  /** First ~200 chars of the AI summary, used as article lede on the homepage. */
  summary?: string;
  /** True when this review was auto-regenerated by proactive mode because the PR head changed. */
  autoUpdated?: boolean;
  /** True when the review was imported from a .gr archive rather than generated locally. */
  imported?: boolean;
  /** When the optional prose cross-check last changed the saved explanation (lib/narrative-review.ts): the reader reloads it. */
  crossCheckedAt?: string;
  /** When a diagram was drawn into the saved explanation (Draw, lib/explanation-diagrams.ts): the reader reloads it. */
  diagramsAt?: string;
  /** When Write Brief saved a Brief, or the reason there is none, into the saved explanation: the reader reloads it. */
  briefAt?: string;
  /**
   * Set when the explanation updated an earlier one after a push (`ReviewGuide.reuse`, lib/explanation-reuse.ts): the
   * version it updated and how many sections it kept and wrote. "Since you read" (lib/since-read.ts) follows `from`
   * back to the version the reader opened; the queue says how many sections were rewritten.
   */
  reuse?: { from: string; kept: number; written: number };
}

export interface StartReviewResult {
  reviewId: string;
  prTitle: string;
  prUrl: string;
  author: string;
}

export type { ClaudeModel, CodexModel, ModelId, Provider } from './models';

export interface Preferences {
  localExplanationPreferences?: Record<string, import('./explanation-options').ExplanationPreferences>;
  checksView?: import('./checks-view').ChecksView;
  workflowGrouping?: import('./workflow-graph').WorkflowGrouping;
  repositorySettings?: import('./repository-settings').RepositorySettingsMap;
  /** Default per-repository cap. briefingDailyLimit remains the overall cap. */
  repositoryBriefingDailyLimit?: number;
  savedReviewSort?: import('./pr-list-sort').PrListSort;
  githubCacheSizeMB?: number;
  /**
   * Preload likely next pages: opening a PR warms its likely next tabs, and resting on any entry point, queue rows
   * included, prepares it. Undefined means on. See lib/preload-settings.ts for this and the next three.
   */
  predictNavigation?: boolean;
  /** How much an opened PR warms: light, normal (default) or eager. */
  preloadAmount?: import('./preload-settings').PreloadAmount;
  /** Prepare PRs near the top of the queue in the background. Undefined means on. */
  prepareQueue?: boolean;
  /** Percent of each hourly GitHub limit that preloading may spend: 3, 6 (default), 10 or 15. */
  preloadBudgetPercent?: number;
  ignoreDependabotPrs?: boolean;
  /** Days since the last PR update; zero disables the global inactivity limit. */
  prInactivityDays?: number;
  /** Default automation policy; individual repositories may override it. */
  autoBriefings?: boolean;
  /** Overall cap on automatic attempts. Explicit requests do not count. */
  briefingDailyLimit?: number;
  instructions: string;
  provider: Provider;
  model: ModelId;
  thinking: boolean;
  effort?: import('./effort').Effort;
  smartImports: boolean;
  reviewSuggestions: boolean;
  enableTools: boolean;
  enableWebResearch: boolean;
  proactiveMode: boolean;
  watchedRepos: string[];
  /** Applied at renderer startup, before any diffs mount. */
  diffHighlighter?: import('./diff-highlighter-preference').DiffHighlighter;
  codeTheme: string;
  codeFont: string;
  claudePath: string;
  codexPath: string;
  /** The desktop notification master switch: "Desktop notifications" in Settings › Notifications. */
  notifications: boolean;
  /** Settings › Notifications. See lib/notification-settings.ts. */
  notificationSettings?: import('./notification-settings').NotificationPreferences;
  diffLayout: 'unified' | 'split';
  stackChangesMode?: 'combined' | 'by-pr';
  diffAppearance?: import('./review-diff').DiffAppearance;
  /** Settings › Appearance › Code intelligence. See lib/code-intelligence.ts. */
  codeIntelligence?: import('./code-intelligence').CodeIntelligencePreferences;
  /** Settings › Integrations › Editor: what Open in editor launches. See lib/editor-preference.ts. */
  editor?: import('./editor-preference').EditorPreference;
  /** Open terminal's app (docs/terminal.md), chosen in its picker. See lib/terminal-apps.ts. */
  terminalApp?: import('./terminal-apps').TerminalAppKind;
  /** Settings › Integrations › "Refresh Changes while the terminal runs": on unless false. */
  terminalRefresh?: boolean;
  /** Settings › Integrations › Terminal: the worktree terminal's font. See lib/terminal-font.ts. */
  terminalFont?: import('./terminal-font').TerminalFontPreferences;
  showInlineExplanations?: boolean;
  /** Share link: whether "Post the link as a comment on the PR" was last on, per repository (`owner/name`). */
  shareCommentRepos?: Record<string, boolean>;
  /** Settings › Review › "Show changed symbols in the file tree" (Beta): on unless false. See lib/tree-symbols.ts. */
  treeSymbols?: boolean;
  /**
   * Settings › Review › "Mark a symbol viewed after you scroll through it" (Beta): off unless true, and only with
   * `treeSymbols`. See lib/symbol-auto-view.ts.
   */
  autoViewSymbols?: boolean;
  /**
   * Settings › Review › "Peek at a symbol when you rest the pointer on it" (Beta): on unless false, and only with
   * `treeSymbols`. Off, resting the pointer on a symbol row opens no peek; Space still does. See lib/review-peek.ts.
   */
  peekOnHover?: boolean;
  /**
   * Settings › Review › "Sync Viewed with GitHub": on unless false. Gnosis's Viewed marks and GitHub's "Viewed" boxes
   * follow each other for the signed-in viewer. See lib/viewed-sync.ts.
   */
  syncViewed?: boolean;
  /** Width of each chat surface's side panel, in pixels. See lib/chat-preferences.ts. */
  chatPanelWidths?: import('./chat-preferences').ChatPanelWidths;
  /** The model each chat surface sends its next question to. See lib/chat-preferences.ts. */
  chatModels?: import('./chat-preferences').ChatModels;
  /** "Chat context size": the tokens of PR context each chat question carries, for both chats. lib/chat-pr-context.ts. */
  chatContextTokens?: number;
  includeAllFiles: boolean;
  reviewSignature: boolean;
  firstRunSeen: boolean;
  theme: 'light' | 'dark' | 'system';
  trayEnabled: boolean;
  /** Settings › Notifications › Menu bar (macOS). See lib/menubar-settings.ts. */
  menubarSettings?: import('./menubar-settings').MenubarPreferences;
  maxPrsPerRepo: number;
  parallelReview: boolean;
  /**
   * "Research before writing" (lib/research-pipeline.ts): Automatic (the default, also when absent) researches the
   * planned topics' open questions before the writers run, scaled to the PR's size; only an explicit Off turns it off.
   */
  researchBeforeWriting?: 'automatic' | 'off';
  /**
   * Settings › Review › "Write a Brief" (lib/explanation-brief.ts): on unless false. One extra AI request per
   * explanation with two or more sections.
   */
  writeBrief?: boolean;
  analytics: boolean;
  /** Settings › Updates (#404). Missing or unknown values mean `'stable'`; see `normalizeUpdateChannel`. */
  updateChannel?: import('./update-channel').UpdateChannel;
  /** When true, proactive reviews use the proactiveProvider/Model/Thinking fields
   *  below instead of the regular provider/model/thinking. Lets users run a fast
   *  cheap model (e.g. Sonnet) for background reviews while keeping Opus for
   *  manual, hand-picked ones. */
  proactiveReviewOverrides: boolean;
  proactiveProvider: Provider;
  proactiveModel: ModelId;
  proactiveThinking: boolean;
  proactiveEffort?: import('./effort').Effort;
  educationMode: boolean;
  claudeContext: boolean;
  /** Keep the workspace available without a GitHub prompt after continuing signed out. */
  guestMode: boolean;
}

export interface SendSlideChatRequest {
  requestId?: string;
  prTitle: string;
  prDescription: string;
  summary: string;
  slideTitle: string;
  slideNarrative: string;
  slideReviewFocus: string | null;
  affectedFiles: string[];
  diffContent: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  question: string;
  provider: Provider;
  model: ModelId;
  effort?: import('./effort').Effort;
  /** The PR, for PR-wide context (lib/chat-pr-context.ts). A local review has none and keeps the topic's diff. */
  prUrl?: string;
  /** The topic's files: the anchor of its PR-wide context. */
  anchorFiles?: string[];
  /** The topic's own hunks, by path and new start line: they go first when a file does not fit whole. */
  anchorHunks?: Record<string, number[]>;
  /** The revision the explanation was written at: the context is read there when it still can be. */
  revision?: { baseSha?: string; headSha?: string };
  /** A worktree's explanation: the worktree state it was written at. Its context is that listing, or none. */
  localState?: string;
  /** A worktree's explanation: the files it left out (by the reader, or for privacy). Its chat never sends them. */
  excludedPaths?: string[];
  /** Tokens of PR context to send. */
  contextTokens?: number;
}

export interface GenerateReviewRequest {
  explanationOptions?: import('./explanation-options').ExplanationOptions;
  rememberExplanationOptions?: boolean;
  /** The reader chose the model in Generate explanation (#573): only then does "Remember" save it for the repository. */
  explanationModelChosen?: boolean;
  previousReviewId?: string;
  /**
   * An update after a push (lib/explanation-reuse.ts): keep the sections of `previousReviewId` whose code did not
   * change. Set by the automatic update and the stale banner's Refresh; never by Regenerate.
   */
  reuseSections?: boolean;
  standalone?: boolean;
  subjectId?: string;
  memberUrls?: string[];
  prUrl: string;
  provider: Provider;
  model: ModelId;
  instructions?: string;
  thinking?: boolean;
  effort?: import('./effort').Effort;
  smartImports?: boolean;
  reviewSuggestions?: boolean;
  webResearch?: boolean;
  educationMode?: boolean;
  claudeContext?: boolean;
  excludedFiles?: string[];
  /** Local reviews only. When true, Claude runs with cwd=repoPath and can
   *  discover the repo's project-local config (.mcp.json, .claude/settings.json,
   *  skills) plus run read-only shell tools like tests. Ignored for GitHub URLs. */
  localTools?: boolean;
  /**
   * Local work (docs/local-work.md, item 6): explain a worktree's Branch scope. `prUrl` is its worktree url. `state` is
   * the worktree state the Explain dialog listed; generation refuses a worktree that moved since. `update` keeps the
   * previous explanation's (`previousReviewId`) sections whose code did not change.
   */
  localWork?: { repo: string; path: string; base: import('./local-work-base').LocalBase; state?: string; update?: boolean };
}

export interface GenerateReviewResponse {
  review: ReviewGuide;
}

export interface ChangedFile {
  sha?: string;
  filename: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  previous_filename?: string;
  patch?: string;
  /** A local clone's language-aware hunk headers, one per hunk of `patch` (lib/local-clone.ts). */
  hunkHeaders?: string[];
}

export interface FreshnessCommit {
  sha: string;
  message: string;
  authorLogin: string;
  authorDate: string;
}

export type FreshnessResult =
  | { status: 'current' }
  | { status: 'stale'; aheadBy: number; commits: FreshnessCommit[]; reason?: string }
  | { status: 'force-pushed' }
  | { status: 'unknown'; reason: string };

export interface PrSearchResult {
  number: number;
  title: string;
  url: string;
  repoOwner: string;
  repoName: string;
  author: string;
  updatedAt: string;
  isDraft: boolean;
  /** GitHub search results carry their state; queue searches only return open PRs. */
  state?: 'open' | 'closed';
  merged?: boolean;
  role: 'author' | 'assigned' | 'review-requested' | 'watched';
}

export interface RepoSearchResult {
  fullName: string;
  description: string | null;
}

export interface UpdateInfo {
  version: string;
  releaseUrl: string;
  /** A pre-release build, offered only on the Pre-release update channel (#404). */
  prerelease?: boolean;
}

/** The outcome of the last update check, for Settings › Updates (#404). */
export interface UpdateCheckResult {
  at: number;
  outcome: 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'available' | 'failed';
  /** The newer version, when there is one. */
  version?: string;
  prerelease?: boolean;
  /** The release page, for a build that must be downloaded by hand. */
  releaseUrl?: string;
  message: string;
}

/** Settings › Updates: the running build, the chosen channel and the last check (#404). */
export interface UpdateChannelInfo {
  version: string;
  /** The running build is a pre-release. */
  prerelease: boolean;
  channel: import('./update-channel').UpdateChannel;
  /** Squirrel installs updates on this platform (macOS and Windows, packaged). Linux offers a download instead. */
  autoUpdate: boolean;
  lastCheck: UpdateCheckResult | null;
}

export interface PrLabel {
  name: string;
  color?: string;
  description?: string;
}

export interface PrMetadata {
  /** Archive state of the target repository; absent in older saved reviews. */
  repoArchived?: boolean;
  /** Conversation comments, excluding inline review threads. Optional for older snapshots. */
  commentCount?: number;
  /** Inline review comments, including replies; supplied by the existing PR detail read. */
  reviewCommentCount?: number;
  changedFileCount?: number;
  additions?: number;
  deletions?: number;
  headRepo?: string;
  baseRepo?: string;
  title: string;
  description: string;
  author: string;
  assignees?: string[];
  baseBranch: string;
  headBranch: string;
  baseSha: string;
  headSha: string;
  merged: boolean;
  /**
   * The head branch is gone, such as deleted after the merge (GraphQL's `headRef` is null). Only GraphQL reads say;
   * absent when unknown. A merged PR whose branch is gone is a stack parent whatever the branch's name.
   */
  headRefDeleted?: boolean;
  /** GitHub returned no head repository, such as for a deleted fork. Absent when it did. */
  headRepoUnknown?: true;
  /** When the PR merged. Absent when it hasn't, or in copies from before this was read. */
  mergedAt?: string;
  state: 'open' | 'closed';
  createdAt: string;
  updatedAt: string;
  url: string;
  labels: string[];
  labelDetails?: PrLabel[];
  mergeable: boolean | null;
  isDraft: boolean;
  commitCount: number;
  requestedReviewers: string[];
  requestedTeams: string[];
  mergeableState: string | null;
  autoMerge: { method: string } | null;
  milestone: { title: string; dueOn: string | null } | null;
  /** Which API produced this copy. GraphQL comment counts may run ahead of REST's counters. Absent in older copies. */
  source?: 'graphql' | 'rest';
}

export type ValidateLocalRepoResult =
  | {
      ok: true;
      baseSha: string;
      headSha: string;
      /** Merge-base SHA of base & head — the fork point three-dot diff uses. */
      mergeBase: string | null;
      /** Changed file count in the three-dot diff. Surfaced so the reviewer
       *  can spot a runaway diff (stale main, wrong base) before starting. */
      changedFileCount: number;
      files: { path: string; additions: number; deletions: number }[];
    }
  | {
      ok: false;
      reason: 'not-a-repo' | 'same-refs' | 'unknown-ref' | 'other';
      message: string;
      /** For 'unknown-ref', which ref failed (the user-supplied string). */
      ref?: string;
    };
