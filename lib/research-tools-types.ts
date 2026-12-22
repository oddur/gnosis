/**
 * The research tools' names, inputs and results: the one module the researcher, the findings checks and the MCP server
 * share. The tools read a Gnosis-managed clone pinned to one PR's base and head commits (src/research-repo.ts), and
 * GitHub through the main process (src/research-github.ts). See the research design, Q1 and "The MCP server".
 */

/** The MCP server's name. Claude names its tools `mcp__gnosis_research__<tool>`. */
export const RESEARCH_SERVER_NAME = 'gnosis_research';

export const RESEARCH_CODE_TOOLS = ['search', 'read', 'list', 'references', 'tests_for'] as const;
export const RESEARCH_GITHUB_TOOLS = [
  'gh_pr_discussion',
  'gh_issue',
  'gh_history',
  'gh_blame',
  'gh_related_prs',
  'gh_file',
] as const;
/**
 * Web lookups, for external questions only (lib/research-web-filter.ts). `web_fetch` is a tool the MCP server lists
 * when the run has web pages in its budget. `web_search` is never listed: it is the check the main process makes before
 * the provider's own web search runs (Claude's WebSearch, through a PreToolUse hook, src/research-mcp-start.ts).
 */
export const RESEARCH_WEB_TOOLS = ['web_fetch', 'web_search'] as const;
/** The tools every run's MCP server lists. */
export const RESEARCH_REPO_TOOLS = [...RESEARCH_CODE_TOOLS, ...RESEARCH_GITHUB_TOOLS] as const;
export const RESEARCH_TOOL_NAMES = [...RESEARCH_REPO_TOOLS, ...RESEARCH_WEB_TOOLS] as const;
export type ResearchCodeToolName = (typeof RESEARCH_CODE_TOOLS)[number];
export type ResearchGitHubToolName = (typeof RESEARCH_GITHUB_TOOLS)[number];
export type ResearchWebToolName = (typeof RESEARCH_WEB_TOOLS)[number];
export type ResearchToolName = (typeof RESEARCH_TOOL_NAMES)[number];

export const isResearchToolName = (value: unknown): value is ResearchToolName =>
  typeof value === 'string' && (RESEARCH_TOOL_NAMES as readonly string[]).includes(value);

/** The PR a run is pinned to. Tools accept only its repository and its two commits. */
export interface ResearchRunSpec {
  /** `owner/name`: the base repository. */
  repo: string;
  /** The head repository when it is a fork, `owner/name`. */
  headRepo?: string;
  number: number;
  baseSha: string;
  headSha: string;
  /** The files the PR touches. Searches stay in their folders unless a call asks for the whole repository. */
  touchedPaths: string[];
}

/** Per-run limits, set by the main process and enforced by the MCP server (and again by the main process). */
export interface ResearchBudget {
  /** Tool uses. A whole-repository search costs `WHOLE_REPO_COST`. */
  toolUses: number;
  /** Bytes of tool results, summed over the run. */
  resultBytes: number;
  /** Milliseconds from the server's start. */
  wallMs: number;
  /** Web pages `web_fetch` may read. Absent or 0: the run has no web tools. */
  webPages?: number;
  /** Web searches the provider may run. Absent or 0: none. */
  webSearches?: number;
}

/** Whether a run's budget gives it web lookups. */
export const hasWebBudget = (budget: Pick<ResearchBudget, 'webPages'>) => (budget.webPages ?? 0) > 0;

/** What a whole-repository search costs, in tool uses. */
export const WHOLE_REPO_COST = 3;

/** The tool uses one call costs. */
export const researchToolCost = (tool: ResearchToolName, input: unknown) =>
  (tool === 'search' || tool === 'references' || tool === 'tests_for') &&
  !!input &&
  typeof input === 'object' &&
  (input as { wholeRepo?: unknown }).wholeRepo === true
    ? WHOLE_REPO_COST
    : 1;

/**
 * Where a result comes from: a file at one of the PR's commits, and its lines (from 1, inclusive). A result about a
 * whole file or folder (list, gh_history) has `startLine` and `endLine` 0.
 */
export interface ResearchLocation {
  repo: string;
  path: string;
  /** A full commit SHA: the PR's base or head, or for gh_file the commit the ref named. */
  rev: string;
  startLine: number;
  endLine: number;
}

/** A GitHub item that is not a file: a PR, an issue, a comment, a review thread, a commit. */
export interface GitHubSource {
  repo: string;
  url: string;
}

// ── Inputs ────────────────────────────────────────────────────────────────────

/** `rev` is the PR's base or head SHA, or the words `base` and `head`. Anything else is refused. */
export type ResearchRev = string;

export interface SearchInput {
  /** A POSIX extended regular expression (`git grep -E`). */
  pattern: string;
  rev: ResearchRev;
  /** Folders or files to search, inside the touched folders unless `wholeRepo`. */
  paths?: string[];
  /** Search the whole repository: capped, and costs WHOLE_REPO_COST tool uses. */
  wholeRepo?: boolean;
  /** Match case-insensitively. */
  ignoreCase?: boolean;
}
export interface ReadInput {
  path: string;
  rev: ResearchRev;
  /** From 1, inclusive. Defaults to the start of the file. */
  startLine?: number;
  /** Inclusive. Defaults to READ_LINE_LIMIT lines after `startLine`. */
  endLine?: number;
}
export interface ListInput {
  /** A folder; '' or '.' is the repository root. */
  dir: string;
  rev: ResearchRev;
}
export interface ReferencesInput {
  /** An identifier: letters, digits, `_` and `$`. */
  symbol: string;
  rev: ResearchRev;
  paths?: string[];
  wholeRepo?: boolean;
}
export type TestsForInput = ReferencesInput;
/** The PR's own discussion: no input. */
export type GhPrDiscussionInput = Record<string, never>;
export interface GhIssueInput {
  number: number;
  /** `owner/name`; defaults to the PR's repository. */
  repo?: string;
}
export interface GhHistoryInput {
  path: string;
  rev: ResearchRev;
}
export interface GhBlameInput {
  path: string;
  rev: ResearchRev;
  startLine?: number;
  endLine?: number;
}
export interface GhRelatedPrsInput {
  path: string;
}
export interface GhFileInput {
  /** `owner/name`. In the PR's own repository only its base and head are accepted. */
  repo: string;
  path: string;
  /** A branch, tag or SHA in another repository. */
  ref: string;
  startLine?: number;
  endLine?: number;
}

export interface ResearchToolInputs {
  search: SearchInput;
  read: ReadInput;
  list: ListInput;
  references: ReferencesInput;
  tests_for: TestsForInput;
  gh_pr_discussion: GhPrDiscussionInput;
  gh_issue: GhIssueInput;
  gh_history: GhHistoryInput;
  gh_blame: GhBlameInput;
  gh_related_prs: GhRelatedPrsInput;
  gh_file: GhFileInput;
  web_fetch: WebFetchInput;
  web_search: WebSearchInput;
}

/** An https address. Its host must be public; its words must be public names (lib/research-web-filter.ts). */
export interface WebFetchInput {
  url: string;
}
/** The query the provider's web search is about to send. */
export interface WebSearchInput {
  query: string;
}

// ── Results ───────────────────────────────────────────────────────────────────

/** One matching line. */
export interface SearchMatch extends ResearchLocation {
  text: string;
}
export interface SearchResult {
  matches: SearchMatch[];
  /** The folders searched: the touched folders, the asked paths, or [''] for the whole repository. */
  scope: string[];
  /** True when a cap cut the matches. */
  truncated: boolean;
}
export interface ReadResult extends ResearchLocation {
  /** The lines `startLine`–`endLine`, each as `<line number>\t<text>`. */
  text: string;
  totalLines: number;
  truncated: boolean;
}
export interface ListEntry extends ResearchLocation {
  type: 'file' | 'dir' | 'symlink' | 'submodule';
}
export interface ListResult {
  entries: ListEntry[];
  truncated: boolean;
}
/** A syntax-checked reference: a call, construction or type use named exactly `symbol`. */
export interface ReferenceMatch extends ResearchLocation {
  /** The tag capture: `call`, `class`, `type`, `implementation`, `send`, … */
  kind: string;
  text: string;
}
export interface ReferencesResult {
  symbol: string;
  references: ReferenceMatch[];
  /** Files that name `symbol` in a language Gnosis cannot parse: not checked, so not listed as references. */
  unchecked: string[];
  scope: string[];
  truncated: boolean;
  /** Why the result is partial, when a cap cut what was searched. */
  note?: string;
}
export type TestsForResult = ReferencesResult;

export interface DiscussionComment extends GitHubSource {
  author: string;
  createdAt: string;
  body: string;
}
export interface ReviewThread extends GitHubSource {
  /** The commented file and lines, at the commit GitHub anchors them to. */
  location?: ResearchLocation;
  resolved: boolean;
  outdated: boolean;
  comments: DiscussionComment[];
}
export interface GhPrDiscussionResult extends GitHubSource {
  title: string;
  author: string;
  body: string;
  comments: DiscussionComment[];
  reviewThreads: ReviewThread[];
  /** Issues the PR closes, from GitHub's links. */
  linkedIssues: number[];
  truncated: boolean;
}
export interface GhIssueResult extends GitHubSource {
  number: number;
  title: string;
  state: string;
  author: string;
  body: string;
  comments: DiscussionComment[];
  truncated: boolean;
}
export interface HistoryCommit extends GitHubSource {
  sha: string;
  author: string;
  date: string;
  message: string;
}
export interface GhHistoryResult extends ResearchLocation {
  commits: HistoryCommit[];
  truncated: boolean;
}
export interface BlameRange extends ResearchLocation {
  commit: HistoryCommit;
}
export interface GhBlameResult {
  ranges: BlameRange[];
  truncated: boolean;
}
export interface RelatedPr extends GitHubSource {
  number: number;
  title: string;
  state: string;
  mergedAt: string | null;
  author: string;
}
export interface GhRelatedPrsResult {
  path: string;
  prs: RelatedPr[];
  truncated: boolean;
}
export type GhFileResult = ReadResult;

export interface ResearchToolResults {
  search: SearchResult;
  read: ReadResult;
  list: ListResult;
  references: ReferencesResult;
  tests_for: TestsForResult;
  gh_pr_discussion: GhPrDiscussionResult;
  gh_issue: GhIssueResult;
  gh_history: GhHistoryResult;
  gh_blame: GhBlameResult;
  gh_related_prs: GhRelatedPrsResult;
  gh_file: GhFileResult;
  web_fetch: WebFetchResult;
  web_search: WebSearchResult;
}

/** A fetched page as text. A web finding cites `url` and quotes a passage of `text`. */
export interface WebFetchResult {
  url: string;
  /** Where the page was read, after redirects. */
  finalUrl: string;
  title: string;
  text: string;
  truncated: boolean;
}
export interface WebSearchResult {
  allowed: true;
}

// ── Caps ──────────────────────────────────────────────────────────────────────

export const SEARCH_MATCH_LIMIT = 100;
export const SEARCH_LINE_CHARACTERS = 300;
export const READ_LINE_LIMIT = 400;
export const READ_BYTE_LIMIT = 64 * 1024;
/** Larger files are not read. */
export const FILE_BYTE_LIMIT = 1024 * 1024;
export const LIST_ENTRY_LIMIT = 500;
export const REFERENCE_FILE_LIMIT = 60;
export const REFERENCE_LIMIT = 100;
/** File contents fetched for one search; a larger scope is refused, so ask for narrower paths. */
export const SEARCH_BLOB_LIMIT = 5_000;
export const GITHUB_ITEM_LIMIT = 30;
export const GITHUB_BODY_CHARACTERS = 4_000;
/** Bytes of a web page read from the network, before decompression and after it. */
export const WEB_BYTE_LIMIT = 2 * 1024 * 1024;
/** Characters of a page's text returned to the researcher. */
export const WEB_TEXT_LIMIT = 40_000;
export const WEB_TIMEOUT_MS = 10_000;
export const WEB_REDIRECT_LIMIT = 3;

// ── The channel between the MCP server and the main process ─────────────────

/** Environment variables the main process gives the MCP server. None of them is a GitHub credential. */
export const RESEARCH_ENV = {
  socket: 'GNOSIS_RESEARCH_SOCKET',
  token: 'GNOSIS_RESEARCH_TOKEN',
  budget: 'GNOSIS_RESEARCH_BUDGET',
} as const;

/** One newline-delimited JSON request on the channel. `token` is the run's random secret. */
export interface ResearchChannelRequest {
  id: number;
  token: string;
  tool: ResearchToolName;
  input: unknown;
}
/** `uncharged`: refused for size, so the call costs no tool use. */
export type ResearchChannelResponse =
  | { id: number; result: unknown }
  | { id: number; error: string; uncharged?: boolean };

// ── Tool definitions, for the MCP server's tools/list ────────────────────────

const rev = {
  type: 'string',
  description: "The PR's base or head commit: its SHA, or the word `base` or `head`. Other revisions are refused.",
};
const paths = {
  type: 'array',
  items: { type: 'string' },
  description: 'Folders or files to search. Defaults to the folders the PR touches.',
};
const wholeRepo = {
  type: 'boolean',
  description: `Search the whole repository instead of the PR's folders. Capped, and costs ${WHOLE_REPO_COST} tool uses.`,
};
const lines = {
  startLine: { type: 'integer', minimum: 1 },
  endLine: { type: 'integer', minimum: 1 },
};

export interface ResearchToolDefinition {
  name: ResearchToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const RESEARCH_REPO_TOOL_DEFINITIONS: readonly ResearchToolDefinition[] = [
  {
    name: 'search',
    description: `Search file contents at one of the PR's commits with a regular expression (git grep -E). At most ${SEARCH_MATCH_LIMIT} matches.`,
    inputSchema: object({ pattern: { type: 'string' }, rev, paths, wholeRepo, ignoreCase: { type: 'boolean' } }, [
      'pattern',
      'rev',
    ]),
  },
  {
    name: 'read',
    description: `Read lines of a file at one of the PR's commits. At most ${READ_LINE_LIMIT} lines per call; each line is prefixed with its number.`,
    inputSchema: object({ path: { type: 'string' }, rev, ...lines }, ['path', 'rev']),
  },
  {
    name: 'list',
    description: "List a folder at one of the PR's commits.",
    inputSchema: object({ dir: { type: 'string' }, rev }, ['dir', 'rev']),
  },
  {
    name: 'references',
    description:
      'Find calls and other syntactic references to an identifier, checked with a parser: comments, strings and similar names are left out.',
    inputSchema: object({ symbol: { type: 'string' }, rev, paths, wholeRepo }, ['symbol', 'rev']),
  },
  {
    name: 'tests_for',
    description: "Find references to an identifier in the repository's test files.",
    inputSchema: object({ symbol: { type: 'string' }, rev, paths, wholeRepo }, ['symbol', 'rev']),
  },
  {
    name: 'gh_pr_discussion',
    description: "The PR's description, comments and review threads, and the issues it links.",
    inputSchema: object({}),
  },
  {
    name: 'gh_issue',
    description: "An issue and its comments. `repo` defaults to the PR's repository.",
    inputSchema: object({ number: { type: 'integer', minimum: 1 }, repo: { type: 'string' } }, ['number']),
  },
  {
    name: 'gh_history',
    description: "Recent commits that changed a file, up to one of the PR's commits.",
    inputSchema: object({ path: { type: 'string' }, rev }, ['path', 'rev']),
  },
  {
    name: 'gh_blame',
    description: "Which commits last changed lines of a file, at one of the PR's commits.",
    inputSchema: object({ path: { type: 'string' }, rev, ...lines }, ['path', 'rev']),
  },
  {
    name: 'gh_related_prs',
    description: 'Earlier pull requests that changed a file.',
    inputSchema: object({ path: { type: 'string' } }, ['path']),
  },
  {
    name: 'gh_file',
    description:
      "Read a file in another repository you can read, at a branch, tag or commit. In the PR's own repository use `read`.",
    inputSchema: object({ repo: { type: 'string' }, path: { type: 'string' }, ref: { type: 'string' }, ...lines }, [
      'repo',
      'path',
      'ref',
    ]),
  },
];

/** The web tool a run with web pages in its budget lists beside the others. */
export const RESEARCH_WEB_TOOL_DEFINITIONS: readonly ResearchToolDefinition[] = [
  {
    name: 'web_fetch',
    description:
      'Read a public https page as text, for an [external] question only. The address may carry public names only: package names, versions, public API names, error strings. Never code, file paths or names from this repository: such an address is refused. Cite the page by its url and quote a passage of its text.',
    inputSchema: object({ url: { type: 'string' } }, ['url']),
  },
];

/** The tools a run's MCP server lists: the repository's, and the web tool when its budget has web pages. */
export const researchToolDefinitions = (budget: Pick<ResearchBudget, 'webPages'>): readonly ResearchToolDefinition[] =>
  hasWebBudget(budget)
    ? [...RESEARCH_REPO_TOOL_DEFINITIONS, ...RESEARCH_WEB_TOOL_DEFINITIONS]
    : RESEARCH_REPO_TOOL_DEFINITIONS;
