import type { ExplanationSnapshot, SnapshotDiagram } from './explanation-snapshot';
import { shareLinkUrl } from './share-crypto';
import { PR_ARTIFACTS_API_VERSION } from './pr-artifacts';

/**
 * Attach to PR (components/ShareLinkDialog.tsx): an explanation's summary as a GitHub pull request artifact, with a link
 * to the full explanation on gnosis.to. Pure, so the main process (src/pr-artifact-publish.ts, src/share-service.ts) and
 * the tests agree. API facts: docs/research/pr-artifacts-spike.md.
 *
 * The artifact is Markdown (`generic`): GitHub draws Mermaid in it, and runs no scripts. Anyone who can read the PR
 * and has the preview can read it, so it holds only the summary and the link. Every piece of explanation text is
 * escaped: no raw HTML, no images, and only https links.
 */

/** The one name Gnosis writes under. A PUT by name creates it once, then adds a version each time. */
export const ARTIFACT_NAME = 'Gnosis explanation';
/** The REST version the artifact endpoints were tried with, as Checks reads them (lib/pr-artifacts.ts). */
export const ARTIFACT_API_VERSION = PR_ARTIFACTS_API_VERSION;
/** The first line of every body: finds Gnosis's artifact whatever its name, and its format. Hidden by GitHub. */
export const ARTIFACT_MARKER = '<!-- gnosis-explanation v1 -->';
/**
 * The body's budget in bytes. GitHub stores far more (writes from about 3.5 MB answer 503), but a summary this size
 * already reads as a document, and stays well clear of the storage errors.
 */
export const ARTIFACT_MAX_BYTES = 200 * 1024;
/** One field of explanation text, at most: the Brief's fields are far shorter (lib/explanation-brief.ts). */
const FIELD_MAX = 6000;

/** The link the artifact points to: `key` absent means the link needs a passphrase, which the artifact never holds. */
export interface ArtifactLink {
  origin: string;
  id: string;
  key?: string;
}

/** The PR's change size, from the app's changed-files list; absent when unknown. */
export interface ArtifactStats {
  files: number;
  additions: number;
  deletions: number;
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** A field cut to `max` characters, on a word where it can, with an ellipsis. */
function clip(text: string, max = FIELD_MAX): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Escapes text that is not in a code span: `&`, `<` and `>` always, so no HTML tag or entity can form; backslashes and
 * backticks, so no escape or code span can start in it; `[` and `]`, so no link, image or reference definition can form
 * (only the https links `safeInline` rebuilds survive); bare `http://`, `ftp://` and `www.` links; and mentions.
 */
function escapeProse(text: string): string {
  return (
    text
      .replace(/\\/g, '\\\\')
      .replace(/`/g, '\\`')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/[[\]]/g, '\\$&')
      // GitHub links bare addresses after parsing, so escapes don't stop it: a zero-width space does. Only https stays.
      .replace(/\b(https?|ftp)(?=:\/\/)/gi, (scheme: string) => (scheme.toLowerCase() === 'https' ? scheme : `${scheme}\u200b`))
      .replace(/\bwww\./gi, (www: string) => `${www.slice(0, 3)}\u200b.`)
      // GitHub would render `@name` as a mention, and `a@b.c` as a mail link.
      .replace(/@(?=[\w-])/g, '@\u200b')
  );
}

/**
 * One line of explanation Markdown, made safe: code spans stay as written, links keep their text and only an https
 * target, `[[term]]` reads as its text, and everything else is escaped. Line breaks become spaces.
 */
export function safeInline(text: string, max = FIELD_MAX): string {
  const flat = clip(text.replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\s+/g, ' ').trim(), max);
  const out: string[] = [];
  // Code spans (a whole run of backticks, closed by a run of the same length), then links (`[text](target)`), then the
  // prose between them. A run that isn't closed is prose, and its backticks are escaped there.
  const pattern = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)|\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})\)/g;
  let last = 0;
  for (let match = pattern.exec(flat); match; match = pattern.exec(flat)) {
    out.push(escapeProse(flat.slice(last, match.index)));
    last = match.index + match[0].length;
    if (match[1]) {
      out.push(match[0]);
      continue;
    }
    // `![…](…)` is an image: the `!` before a link is escaped.
    const before = out.length - 1;
    if (out[before]?.endsWith('!')) out[before] = `${out[before].slice(0, -1)}\\!`;
    const label = safeInline(match[3], 500);
    const target = match[4];
    out.push(/^https:\/\/[^\s<>"'`]+$/.test(target) ? `[${label}](${target})` : label);
  }
  out.push(escapeProse(flat.slice(last)));
  // A line that starts like a heading, quote, list, table or rule would change the block: its first mark is escaped.
  // An ordered-list number keeps its digits and escapes its delimiter, so "3.5 MB" reads without a backslash.
  return out
    .join('')
    .replace(/^([#>+\-*|=])/, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

/** Text that goes inside link text, such as a section title: its own links read as their text, so nothing nests. */
export function safeLinkText(text: string, max = FIELD_MAX): string {
  return safeInline(text.replace(/!?\[([^\]\n]{0,500})\]\([^)\n]{0,2000}\)/g, '$1'), max);
}

/** The first sentence of a paragraph: up to the first `.`, `!` or `?` that ends a sentence, or the whole line. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const match = /^.+?[.!?](?=\s+[A-Z`*_"“(]|$)/.exec(flat);
  return clip(match ? match[0] : flat, 400);
}

/** A fenced code block whose fence is longer than any run of backticks in the source, so it can't be closed early. */
function fence(language: string, source: string): string {
  const longest = Math.max(2, ...(source.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${language}\n${source.replace(/\s+$/, '')}\n${ticks}`;
}

/**
 * Mermaid source as GitHub may draw it: no `click` lines (links and callbacks out of the diagram), and no init
 * directives that change how it is drawn. GitHub draws Mermaid in its own sandboxed frame, so labels stay as written.
 */
function safeMermaid(source: string): string {
  const body = source
    // Front matter (`---` … `---`) sets the title and config: dropped, as init directives are.
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');
  // Statements end at a newline or `;`: each one is checked, and a dropped one takes its separator with it.
  const parts = body.split(/(;|\n)/);
  const kept: string[] = [];
  for (let at = 0; at < parts.length; at += 2) {
    const statement = parts[at];
    if (/^\s*(?:click|call|href)\b/i.test(statement) || /^\s*%%\s*\{/.test(statement)) {
      // Keep a newline the dropped statement ended with, so the next statement stays on its own line.
      if (parts[at + 1] === '\n' && kept.length && !kept[kept.length - 1].endsWith('\n')) kept.push('\n');
      continue;
    }
    kept.push(statement + (parts[at + 1] ?? ''));
  }
  return kept.join('');
}

interface Diagram {
  title: string;
  source?: string;
}

/** The link to the explanation, or to one of its sections (`s=N`, with the stable id so it survives renumbering). */
function linkTo(link: ArtifactLink, section?: { number: number; stableId?: string }): string {
  if (!link.key) return `${link.origin.replace(/\/+$/, '')}/e/${encodeURIComponent(link.id)}`;
  if (!section) return shareLinkUrl(link.origin, link.id, link.key);
  const extra = new Map([['s', String(section.number)]]);
  if (section.stableId) extra.set('sid', section.stableId);
  return shareLinkUrl(link.origin, link.id, link.key, extra);
}

function diagramsOf(snapshot: ExplanationSnapshot): Diagram[] {
  const all: SnapshotDiagram[] = [...(snapshot.overview?.diagrams ?? []), ...snapshot.sections.flatMap((section) => section.diagrams)];
  const seen = new Set<string>();
  return all
    .filter((diagram) => !seen.has(diagram.id) && !!seen.add(diagram.id))
    .map((diagram) => ({ title: diagram.title, source: diagram.mermaid?.source?.trim() || undefined }));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The artifact's Markdown. With `link.key`, every link opens the explanation; without, the links go to its page and
 * say to ask the author for the passphrase. The body stays under `ARTIFACT_MAX_BYTES`: diagrams go first, then
 * "What to check" items, then section lines, each with a note.
 */
export function explanationArtifactMarkdown(
  snapshot: ExplanationSnapshot,
  link: ArtifactLink,
  options: { stats?: ArtifactStats; model?: string; maxBytes?: number } = {}
): string {
  const maxBytes = options.maxBytes ?? ARTIFACT_MAX_BYTES;
  const keyed = !!link.key;
  const sections = snapshot.sections.map((section, at) => ({
    number: at + 1,
    title: safeLinkText(section.title, 300),
    first: safeInline(firstSentence(section.narrative), 400),
    href: keyed ? linkTo(link, { number: at + 1, stableId: section.stableId }) : undefined,
    checks: section.checks.map((check) => safeInline(check, 600)),
  }));
  const diagrams = diagramsOf(snapshot);
  const drawable = diagrams.filter((diagram) => diagram.source);
  const undrawable = diagrams.length - drawable.length;

  // The head: marker, link, and the one-line state.
  const head: string[] = [ARTIFACT_MARKER, ''];
  head.push(`## [Read the full explanation in Gnosis →](${linkTo(link)})`);
  if (!keyed) head.push('', 'The link needs a passphrase. Ask the author for the passphrase.');
  const state: string[] = [];
  const sha = snapshot.meta.headSha;
  if (sha) state.push(`Explains \`${sha.slice(0, 7)}\``);
  if (options.stats)
    state.push(`${plural(options.stats.files, 'file')} changed, +${options.stats.additions} −${options.stats.deletions}`);
  state.push(plural(snapshot.sections.length, 'section'));
  if (options.model?.trim()) state.push(`Written with ${safeInline(options.model, 80)}`);
  head.push('', state.join(' · '));

  // The Brief, or the overview's summary when the explanation has none.
  const brief: string[] = [];
  const b = snapshot.brief;
  if (b) {
    brief.push('', `# ${safeInline(b.headline, 300)}`, '', safeInline(b.lede));
    if (b.whatChanged.length) {
      brief.push('', '### What changed', '');
      for (const idea of b.whatChanged) {
        const section = sections[idea.section - 1];
        const ref = section ? (section.href ? ` ([§ ${idea.section}](${section.href}))` : ` (§ ${idea.section})`) : '';
        brief.push(`- **${safeInline(idea.title, 300)}**${ref}: ${safeInline(idea.text)}`);
      }
    }
    if (b.why.trim()) brief.push('', '### Why', '', safeInline(b.why));
    if (b.whatItMeans.trim()) brief.push('', '### What it means', '', safeInline(b.whatItMeans));
    if (b.takeaways.length) brief.push('', '### Key takeaways', '', ...b.takeaways.map((item) => `- ${safeInline(item, 600)}`));
  } else {
    brief.push('', `# ${safeInline(snapshot.meta.title, 300)}`);
    const summary = snapshot.overview?.summary ?? snapshot.sections[0]?.narrative ?? '';
    if (summary.trim()) brief.push('', safeInline(summary));
  }

  const foot = ['', '---', '', '<sub>Generated by Gnosis · [gnosis.to](https://gnosis.to)</sub>', ''];

  // Each listed item's lines, measured once.
  const sectionLines = sections.map((section) => {
    const title = section.href ? `[${section.title}](${section.href})` : section.title;
    return `${section.number}. **${title}**${section.first ? `: ${section.first}` : ''}`;
  });
  const diagramBlocks = drawable.map((diagram) => ['', `**${safeInline(diagram.title, 300)}**`, '', fence('mermaid', safeMermaid(diagram.source ?? ''))].join('\n'));
  const checkLines = sections.flatMap((section) => section.checks.map((check) => `- ${check} (§ ${section.number})`));

  const render = (shownSections: number, shownDiagrams: number, shownChecks: number) => {
    const lines = [...head, ...brief];
    if (sections.length) {
      lines.push('', '### Sections', '', ...sectionLines.slice(0, shownSections));
      if (shownSections < sections.length) lines.push('', `_${plural(sections.length - shownSections, 'more section')} in the full explanation._`);
    }
    if (diagrams.length) {
      lines.push('', '### Diagrams', ...diagramBlocks.slice(0, shownDiagrams));
      const left = drawable.length - shownDiagrams;
      const notes: string[] = [];
      if (left) notes.push(`${plural(left, 'more diagram')} left out to keep this short.`);
      if (undrawable) notes.push(`${plural(undrawable, 'diagram')} that GitHub can’t draw ${undrawable === 1 ? 'is' : 'are'} in the full explanation.`);
      if (notes.length) lines.push('', `_${notes.join(' ')}_`);
    }
    if (checkLines.length) {
      lines.push('', '### What to check', '', ...checkLines.slice(0, shownChecks));
      if (shownChecks < checkLines.length) lines.push('', `_${plural(checkLines.length - shownChecks, 'more item')} in the full explanation._`);
    }
    return [...lines, ...foot].join('\n');
  };

  let body = render(sectionLines.length, diagramBlocks.length, checkLines.length);
  let over = bytes(body) - maxBytes;
  if (over > 0) {
    // Cut whole items from the end of each list, diagrams first, then checks, then sections, by their measured sizes
    // (each line plus its newline), with room for the notes that say what was cut. One render, then one check.
    const NOTES = 400;
    over += NOTES;
    const cut = (sizes: number[]) => {
      let shown = sizes.length;
      while (over > 0 && shown > 0) over -= sizes[--shown];
      return shown;
    };
    const lineSizes = (lines: string[]) => lines.map((line) => bytes(line) + 1);
    const shownDiagrams = cut(lineSizes(diagramBlocks));
    const shownChecks = cut(lineSizes(checkLines));
    const shownSections = cut(lineSizes(sectionLines));
    body = render(shownSections, shownDiagrams, shownChecks);
  }
  // Only the head and the Brief left, and still too long: cut on a line, and close with the footer.
  if (bytes(body) > maxBytes) {
    const footer = foot.join('\n');
    const room = maxBytes - bytes(footer) - bytes('\n\n_Cut to fit._');
    const lines = body.slice(0, body.length - footer.length).split('\n');
    const kept: string[] = [];
    let size = 0;
    for (const line of lines) {
      if (size + bytes(line) + 1 > room) break;
      kept.push(line);
      size += bytes(line) + 1;
    }
    body = `${kept.join('\n')}\n\n_Cut to fit._${footer}`;
  }
  return body;
}

// ── The publish guard ─────────────────────────────────────────────────────────────────────────────────────────────

/** The PR as GitHub reports it just before the write. */
export interface ArtifactPrState {
  state: string;
  merged?: boolean;
  headSha: string;
}

/** What the explanation was built from. */
export interface ArtifactExplained {
  headSha: string;
}

export type ArtifactGuard =
  | { ok: true }
  | { ok: false; code: 'closed'; message: string }
  | { ok: false; code: 'moved'; message: string; head: string };

/**
 * Whether to write now: never to a closed PR. When the PR's head moved since the explanation was built, only with
 * `allowOlder`, the user's choice to attach it for the commit it explains. The artifact is always pinned to that commit,
 * so GitHub marks it Outdated. A base branch that moved is no reason to stop: the explained commits are the same.
 */
export function artifactGuard(pr: ArtifactPrState, explained: ArtifactExplained, options: { allowOlder?: boolean } = {}): ArtifactGuard {
  if (pr.state !== 'open')
    return { ok: false, code: 'closed', message: pr.merged ? 'This PR was merged, so Gnosis didn’t attach the explanation.' : 'This PR is closed, so Gnosis didn’t attach the explanation.' };
  if (pr.headSha.toLowerCase() !== explained.headSha.toLowerCase() && !options.allowOlder)
    return {
      ok: false,
      code: 'moved',
      head: pr.headSha,
      message: `The PR has new commits since this explanation (${explained.headSha.slice(0, 7)} → ${pr.headSha.slice(0, 7)}).`,
    };
  return { ok: true };
}

// ── Results ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** One attached artifact, as this device remembers it for a PR. */
export interface AttachedArtifact {
  number: number;
  url: string;
  /** The commit it is pinned to. */
  headSha: string;
  attachedAt: number;
}

/** Why an attach didn't happen. */
export interface AttachFailure {
  ok: false;
  code: 'unavailable' | 'pr-missing' | 'forbidden' | 'conflict' | 'closed' | 'moved' | 'failed';
  message: string;
  /** For `moved`: the PR's head now. */
  head?: string;
}

export type AttachResult = ({ ok: true; created: boolean } & AttachedArtifact) | AttachFailure;

/** An artifact's own page on GitHub. */
export const artifactUrl = (repo: string, pr: number, number: number) => `https://github.com/${repo}/pull/${pr}/artifacts/${number}`;

/** What each GitHub failure says. Every one keeps the link, so it can still be posted as a comment. */
export const ATTACH_MESSAGES = {
  unavailable:
    'GitHub didn’t find pull request artifacts for your account. Turn on the preview in GitHub’s Feature preview › Pull Request Artifacts, then try again. Your link still works.',
  prMissing: 'GitHub couldn’t find this PR, or your sign-in can’t read it. Your link still works.',
  forbidden: 'GitHub didn’t let Gnosis attach to this PR. Your sign-in may need more access. Your link still works.',
  conflict: 'GitHub refused the artifact: another artifact named “Gnosis explanation” is in the way. Your link still works.',
  invalid: 'GitHub refused the artifact as it was sent. Your link still works.',
  timeout: 'GitHub didn’t answer in time, and the artifact isn’t there. Try again. Your link still works.',
  storage: 'GitHub’s artifact storage didn’t answer, and the artifact isn’t there. Try again later. Your link still works.',
} as const;

/** The public-repository confirmation, as the comment option's (lib/share-comment.ts). */
export function attachHint(isPrivate: boolean | null): { text: string; confirm: boolean } {
  const base = 'Anyone who can read this PR can read this explanation summary and open the full explanation.';
  if (isPrivate === true) return { text: base, confirm: false };
  if (isPrivate === false) return { text: 'This repository is public: anyone can read this explanation summary and open the full explanation.', confirm: true };
  return { text: `Gnosis couldn’t check whether this repository is private. ${base} If it is public, that is anyone.`, confirm: true };
}

/** Whether a snapshot can be attached: one GitHub PR, with the full commit it explains. */
export function attachableHead(snapshot: Pick<ExplanationSnapshot, 'meta'> | undefined): string | undefined {
  const meta = snapshot?.meta;
  if (!meta || meta.scope !== 'pr' || meta.prs.length !== 1) return undefined;
  const sha = meta.headSha ?? meta.prs[0].headSha;
  return sha && /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : undefined;
}
