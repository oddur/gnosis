import type { Octokit } from '@octokit/rest';
import { getPrMetadata, parsePrUrl } from '../lib/github';
import { mapBounded, settleInOrder } from '../lib/bounded';
import { parsePatchValidLines } from '../lib/diff-lines';
import type { SubmitReviewRequest } from '../lib/types';
import type { CreateReviewCommentRequest } from '../lib/review-threads';
import { hasSuggestion, suggestionRangeProblem } from '../lib/suggestions';

type Comment = SubmitReviewRequest['comments'][number];
export function validCommentRange(comment: Comment, lines?: Set<string>) {
  const start = comment.startLine ?? comment.line;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(comment.line) || start < 1 || start > comment.line)
    return false;
  // A range may not span an omitted section of the patch.
  if (!lines || comment.line - start >= lines.size) return false;
  for (let n = start; n <= comment.line; n++) if (!lines.has(`${n}:${comment.side}`)) return false;
  return true;
}
/**
 * The rule for a comment that holds a suggestion (#405), on top of `validCommentRange`: GitHub applies suggestions to
 * the new (RIGHT) side only, so a suggestion on deleted lines is refused before anything is posted. The composer reads
 * the same rule, with its reason, from lib/suggestions.ts `suggestionRangeProblem`.
 */
export function validSuggestionRange(comment: Comment, lines?: Set<string>) {
  return validCommentRange(comment, lines) && !suggestionRangeProblem(comment, lines);
}
const SUGGESTION_SIDE = 'Suggestions replace new lines. Move the suggestion to lines on the new side. Your drafts are kept.';
function validateBody(body: string) {
  if (typeof body !== 'string' || !body.trim() || body.length > 65536)
    throw new Error('Enter a comment of at most 65,536 characters.');
}
async function assertRevision(
  client: Octokit,
  req: Pick<SubmitReviewRequest, 'prUrl' | 'headSha' | 'baseSha' | 'baseBranch'>
) {
  const { owner, repo, pullNumber } = parsePrUrl(req.prUrl);
  const current = await getPrMetadata(client, owner, repo, pullNumber, true);
  if (
    !req.headSha ||
    current.headSha !== req.headSha ||
    (req.baseSha && current.baseSha !== req.baseSha) ||
    (req.baseBranch && current.baseBranch !== req.baseBranch)
  )
    throw new Error('This PR or its parent changed. Update changes before posting. Your drafts are kept.');
  if (current.merged || current.state !== 'open') throw new Error('This PR is no longer open for review.');
  return { target: { owner, repo, pull_number: pullNumber }, changedFileCount: current.changedFileCount };
}
/**
 * The revision check and the line inventory are independent reads, so they run together. A changed revision is
 * reported first, as when the check ran alone. A PR with more than one page of files loads its other pages together,
 * once the check has given the file count.
 */
async function revisionAndLines(
  client: Octokit,
  req: Pick<SubmitReviewRequest, 'prUrl' | 'headSha' | 'baseSha' | 'baseBranch'>,
  needLines = true
) {
  const { owner, repo, pullNumber } = parsePrUrl(req.prUrl);
  const revision = assertRevision(client, req);
  // `null`: the check failed, so the post fails with it and the inventory's other pages are not read.
  const count = () => revision.then((current) => current.changedFileCount, () => null);
  const [{ target }, lines] = await settleInOrder([
    revision,
    needLines ? lineInventory(client, { owner, repo, pull_number: pullNumber }, count) : Promise.resolve(new Map<string, Set<string>>()),
  ] as const);
  return { target, lines };
}
const FILE_PAGE = 100;
/** GitHub lists at most 3,000 files of a PR. */
const FILE_PAGES = 30;
async function lineInventory(
  client: Octokit,
  target: { owner: string; repo: string; pull_number: number },
  count: () => Promise<number | undefined | null>
) {
  const read = async (page: number) =>
    (await client.pulls.listFiles({ ...target, per_page: FILE_PAGE, page, headers: { 'cache-control': 'no-cache' } })).data;
  const files = await read(1);
  let last = files;
  if (last.length === FILE_PAGE) {
    const total = await count();
    if (total === null) return new Map<string, Set<string>>();
    // The count only chooses which pages load together. It can lag behind the list, so a full page is never the end.
    const known = total && total > FILE_PAGE ? Math.min(FILE_PAGES, Math.ceil(total / FILE_PAGE)) : 1;
    const pages = await mapBounded(Array.from({ length: known - 1 }, (_, i) => i + 2), 4, read);
    for (const data of pages) {
      last = data;
      files.push(...data);
      // A short page is the end. Later pages of a stale count are empty.
      if (data.length < FILE_PAGE) break;
    }
    // A full last page reads on one page at a time, as before, until a short page.
    for (let page = known + 1; last.length === FILE_PAGE && page <= FILE_PAGES; page++) {
      last = await read(page);
      files.push(...last);
    }
  }
  return new Map(files.filter((f) => f.patch).map((f) => [f.filename, parsePatchValidLines(f.patch ?? '')]));
}
const coordinates = (c: Comment) => ({
  path: c.path,
  line: c.line,
  side: c.side,
  body: c.body,
  ...(c.startLine !== undefined && c.startLine !== c.line ? { start_line: c.startLine, start_side: c.side } : {}),
});

export async function createReviewComment(client: Octokit, req: CreateReviewCommentRequest) {
  validateBody(req.body);
  if (hasSuggestion(req.body) && req.side !== 'RIGHT') throw new Error(SUGGESTION_SIDE);
  const { target, lines } = await revisionAndLines(client, req);
  const valid = hasSuggestion(req.body) ? validSuggestionRange : validCommentRange;
  if (!valid(req, lines.get(req.path)))
    throw new Error('These lines are outside GitHub’s current diff. Select lines in a changed section.');
  // The file list can belong to a newer head than the first check saw. This check, just before the write, rules that out.
  await assertRevision(client, req);
  const { data } = await client.pulls.createReviewComment({ ...target, commit_id: req.headSha, ...coordinates(req) });
  // The comment's GraphQL id, as review threads report it, so the optimistic copy is replaced and never doubled.
  return { id: data.node_id, url: data.html_url };
}

export async function submitPrReview(client: Octokit, req: SubmitReviewRequest, signature: boolean) {
  if (!['COMMENT', 'APPROVE', 'REQUEST_CHANGES'].includes(req.event)) throw new Error('Unknown review action.');
  for (const comment of req.comments) validateBody(comment.body);
  // A suggestion folded into the review's body (below) would lose its lines, so one on the wrong side stops the review.
  if (req.comments.some((c) => hasSuggestion(c.body) && c.side !== 'RIGHT')) throw new Error(SUGGESTION_SIDE);
  const { target, lines } = await revisionAndLines(client, req, req.comments.length > 0);
  // A suggestion folded into the body would read as broken text and lose its lines: one that left the diff stops the
  // review instead, and its draft is kept.
  const lost = req.comments.filter((c) => hasSuggestion(c.body) && !validSuggestionRange(c, lines.get(c.path)));
  if (lost.length)
    throw new Error(
      `${lost.length === 1 ? 'A suggestion is' : `${lost.length} suggestions are`} on lines outside GitHub’s current diff (${lost.map((c) => `${c.path}:${c.startLine ? `${c.startLine}–` : ''}${c.line}`).join(', ')}). Move or remove ${lost.length === 1 ? 'it' : 'them'} in Drafts. Your drafts are kept.`
    );
  const valid = req.comments.filter((c) => validCommentRange(c, lines.get(c.path)));
  const dropped = req.comments.filter((c) => !valid.includes(c));
  let body = req.body;
  if (dropped.length)
    body +=
      `\n\n---\n_${dropped.length} comment(s) could not be posted inline (lines outside the diff range):_\n\n` +
      dropped.map((c) => `**${c.path}:${c.startLine ? `${c.startLine}–` : ''}${c.line}** — ${c.body}`).join('\n\n');
  if (signature) body += '\n\n---\n_Reviewed using [gnosis.to](https://gnosis.to)_';
  if (req.comments.length) await assertRevision(client, req);
  const { data } = await client.pulls.createReview({
    ...target,
    commit_id: req.headSha,
    event: req.event,
    body,
    comments: valid.map(coordinates),
  });
  return { reviewUrl: data.html_url, droppedCommentCount: dropped.length };
}
