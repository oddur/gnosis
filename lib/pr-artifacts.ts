/**
 * GitHub pull request artifacts (public preview, REST API version 2026-03-10): Markdown (`generic`) or HTML
 * (`embedded_html`) documents attached to a PR, optionally pinned to a commit. Gnosis shows them read-only in Checks.
 * The spike that found how the API behaves: docs/research/pr-artifacts-spike.md.
 */

/** The REST API version that serves artifacts. */
export const PR_ARTIFACTS_API_VERSION = '2026-03-10';

export type PrArtifactType = 'generic' | 'embedded_html';

export interface PrArtifact {
  /** The artifact's number within the PR. Stable across versions. */
  number: number;
  name: string;
  type: PrArtifactType;
  /** Markdown for `generic`, HTML source for `embedded_html`. */
  body: string;
  /** The commit the newest version is pinned to, or null when it is pinned to none. */
  commitOid: string | null;
  /** Who created the artifact. */
  creator: string | null;
  /** Who wrote the newest version. */
  updatedBy: string | null;
  /** When the newest version was written. GitHub's list gives both timestamps for the selected version. */
  updatedAt: string;
}

export interface PrArtifactsTarget {
  url: string;
  headSha: string;
}

export type PrArtifactsResult =
  | { state: 'ok'; url: string; headSha: string; artifacts: PrArtifact[]; checkedAt: number }
  /** GitHub answered 404: the preview is off for this user, or the API is not there. The feature hides. */
  | { state: 'unavailable'; url: string }
  /** GitHub refused the read (403). The view offers the sign-in scope prompt. */
  | { state: 'forbidden'; url: string; message: string };

const login = (value: unknown): string | null =>
  value && typeof value === 'object' && typeof (value as { login?: unknown }).login === 'string'
    ? (value as { login: string }).login
    : null;

/** One artifact from GitHub's list, or undefined when a field Gnosis needs is missing or of an unknown type. */
export function parsePrArtifact(raw: unknown): PrArtifact | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.number !== 'number' || !Number.isInteger(value.number)) return undefined;
  if (typeof value.name !== 'string' || !value.name) return undefined;
  if (value.type !== 'generic' && value.type !== 'embedded_html') return undefined;
  if (typeof value.body !== 'string') return undefined;
  const commitOid =
    typeof value.commit_oid === 'string' && /^[a-f\d]{40}(?:[a-f\d]{24})?$/i.test(value.commit_oid)
      ? value.commit_oid.toLowerCase()
      : null;
  const updatedAt =
    typeof value.updated_at === 'string' ? value.updated_at : typeof value.created_at === 'string' ? value.created_at : '';
  return {
    number: value.number,
    name: value.name,
    type: value.type,
    body: value.body,
    commitOid,
    creator: login(value.creator),
    updatedBy: login(value.updated_by_actor),
    updatedAt,
  };
}

/** GitHub's list response: artifacts Gnosis can show, newest first, then by number. Unknown entries are left out. */
export function parsePrArtifacts(data: unknown): PrArtifact[] {
  if (!Array.isArray(data)) return [];
  return data
    .map(parsePrArtifact)
    .filter((artifact): artifact is PrArtifact => !!artifact)
    .sort(newestArtifactFirst);
}

/** Newest version first, then by number, so the order does not depend on GitHub's paging. */
export const newestArtifactFirst = (a: PrArtifact, b: PrArtifact) =>
  b.updatedAt.localeCompare(a.updatedAt) || a.number - b.number;

/**
 * An artifact is stale when its newest version is pinned to a commit that is not the PR's head. An artifact pinned
 * to no commit is never stale: it describes the PR, not one revision.
 */
export function artifactStale(artifact: Pick<PrArtifact, 'commitOid'>, headSha: string): boolean {
  return !!artifact.commitOid && artifact.commitOid !== headSha.toLowerCase();
}

/** The PR's Artifacts tab on GitHub. */
export function artifactsWebUrl(prUrl: string): string {
  return `${prUrl.replace(/\/+$/, '')}/artifacts`;
}

export const artifactTypeLabel = (type: PrArtifactType) => (type === 'embedded_html' ? 'HTML' : 'Markdown');

/**
 * The frame's sandbox. Scripts run, but the document has an opaque origin: no `allow-same-origin`, so it cannot
 * reach the app's DOM, storage or preload. No forms, popups, downloads, modals or top navigation.
 */
export const ARTIFACT_FRAME_SANDBOX = 'allow-scripts';

/**
 * The policy every HTML artifact runs under. Inline scripts and styles run. Nothing loads from the network: no
 * fetch, images, fonts, frames or form posts, so the page cannot send what it shows anywhere.
 */
export const ARTIFACT_FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/**
 * The `srcdoc` for an HTML artifact. The policy comes first, before any of the artifact's own markup, so it covers
 * every script; a later policy can only narrow it. A light color scheme gives the page an opaque light canvas in a
 * dark window, as on GitHub. A leading doctype is kept first, so the page stays in standards mode.
 */
export function artifactFrameDocument(html: string): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const rest = doctype ? html.slice(doctype[0].length) : html;
  return (
    '<!doctype html>' +
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_FRAME_CSP}">` +
    '<meta name="color-scheme" content="light">' +
    '<meta name="referrer" content="no-referrer">' +
    rest
  );
}
