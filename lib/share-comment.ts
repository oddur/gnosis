/**
 * "Post the link as a comment on the PR" (components/ShareLinkDialog.tsx): the comment's text, and what the option warns.
 * Pure, so the main process (src/share-service.ts) and the dialog agree, and tests can check both.
 */

/** The comment: the full link, key included, and one muted line saying where it came from. */
export function shareCommentBody(url: string): string {
  return `Explanation of this PR: ${url}\n\n<sub>Shared from Gnosis.</sub>`;
}

export interface ShareCommentHint {
  text: string;
  /** Whether posting needs an explicit confirmation besides the option. */
  confirm: boolean;
}

/**
 * The option's warning for a repository that GitHub says is private (true), public (false), or couldn't tell (null).
 * Anyone who can read the PR can read the explanation; a public or unknown repository means anyone at all, so posting
 * needs a second, explicit confirmation.
 */
export function shareCommentHint(isPrivate: boolean | null): ShareCommentHint {
  if (isPrivate === true) return { text: 'Anyone who can read this PR can then read the explanation.', confirm: false };
  if (isPrivate === false) return { text: 'This repository is public: anyone can read the explanation.', confirm: true };
  return { text: 'Gnosis couldn’t check whether this repository is private. If it is public, anyone can read the explanation.', confirm: true };
}

/**
 * `owner/name` and the number of a GitHub PR URL, or null. A trailing path, query or fragment is allowed, as
 * explanationRepos (components/ExplanationExportDialog.tsx) reads a PR URL.
 */
export function prOfUrl(url: string): { repo: string; number: number } | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#]|$)/.exec(url);
  return match ? { repo: match[1], number: Number(match[2]) } : null;
}

/** GitHub's repository names ignore case: compare them this way. */
export const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
