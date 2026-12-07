import type { GroundingStats } from './explanation-grounding-pass';

/**
 * The verification note: one quiet, deterministic line at the end of the overview that says what the explanation read
 * and what Gnosis checked. Code builds it from saved facts; no model writes it. Step B adds research findings to it.
 */
export interface ExplanationVerification {
  /** The commits read. Absent for a local working tree (`worktree`). */
  head?: string;
  base?: string;
  /** A local explanation of the working tree. */
  worktree?: boolean;
  /** What the writers were given beside the diff. */
  context: { definitions?: boolean; fileContents?: boolean; importedFiles?: number };
  /** The grounding check's counts (lib/explanation-grounding-pass.ts). */
  grounding: GroundingStats;
  /** Step A runs no research step; step B sets this when it runs. */
  research?: boolean;
  /** The writer could search the web, or read GitHub (the single-pass writer's tools). */
  web?: boolean;
  github?: boolean;
  /** Local tool mode: the writer could read the tree and run commands, tests included. */
  tools?: boolean;
}

/**
 * What the writers could reach beyond their sources, from the tools they ran with. Local tool mode allows WebFetch and
 * WebSearch too (src/main.ts LOCAL_REVIEW_TOOLS), on both the planned and the single-pass path.
 */
export function writerAccess(run: {
  localTools: boolean;
  webTools: boolean;
  githubTools: boolean;
  webSources: number;
}): Pick<ExplanationVerification, 'web' | 'github' | 'tools'> {
  return {
    ...(run.webTools || run.localTools || run.webSources > 0 ? { web: true } : {}),
    ...(run.githubTools ? { github: true } : {}),
    ...(run.localTools ? { tools: true } : {}),
  };
}

const short = (sha: string) => sha.slice(0, 7);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function contextText(context: ExplanationVerification['context']): string {
  const parts = ['the diff'];
  if (context.definitions) parts.push('the enclosing definitions');
  else if (context.fileContents) parts.push('the changed files around it');
  if (context.importedFiles) parts.push(plural(context.importedFiles, 'imported file'));
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

function groundingText(grounding: GroundingStats): string {
  if (!grounding.checked) return 'Named code was not checked';
  const parts: string[] = [];
  if (grounding.removed) parts.push(`${plural(grounding.removed, 'claim')} removed that we couldn't trace to the code`);
  if (grounding.rewritten) parts.push(`${plural(grounding.rewritten, 'section')} corrected from the code`);
  return parts.length ? `Named code checked against it: ${parts.join(', ')}` : 'All named code traced to the source';
}

/** The note's text: commits read, context given, grounding results, and what was not done. */
export function verificationNote(v: ExplanationVerification): string {
  const commits = v.worktree
    ? `Read the working tree${v.base ? ` against base ${short(v.base)}` : ''}`
    : v.head
      ? `Read head ${short(v.head)}${v.base ? ` against base ${short(v.base)}` : ''}`
      : 'Read the change';
  const consulted = [v.github && 'GitHub', v.web && 'web'].filter(Boolean).join(' and ');
  const notDone = [
    consulted && `the writer could consult ${consulted} sources`,
    v.tools && 'the writer could use local tools, tests included',
    !v.research && 'no research step',
    !v.tools && 'tests not run',
  ]
    .filter(Boolean)
    .join('; ');
  return [
    `${commits}, with ${contextText(v.context)}.`,
    `${groundingText(v.grounding)}.`,
    notDone ? `${notDone.charAt(0).toUpperCase()}${notDone.slice(1)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** A saved note, checked when read: anything malformed reads as no note. */
export function readVerification(value: unknown): ExplanationVerification | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Partial<ExplanationVerification>;
  const g = v.grounding as Partial<GroundingStats> | undefined;
  const count = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined);
  if (!g || !v.context || typeof v.context !== 'object') return undefined;
  const grounding = {
    checked: count(g.checked),
    grounded: count(g.grounded),
    rewritten: count(g.rewritten),
    removed: count(g.removed),
    ungrounded: count(g.ungrounded),
  };
  if (Object.values(grounding).some((n) => n === undefined)) return undefined;
  const sha = (s: unknown) => (typeof s === 'string' && /^[0-9a-f]{7,64}$/i.test(s) ? s : undefined);
  return {
    ...(sha(v.head) ? { head: sha(v.head) } : {}),
    ...(sha(v.base) ? { base: sha(v.base) } : {}),
    ...(v.worktree === true ? { worktree: true } : {}),
    context: {
      definitions: v.context.definitions === true,
      fileContents: v.context.fileContents === true,
      importedFiles: count(v.context.importedFiles) ?? 0,
    },
    grounding: grounding as GroundingStats,
    research: v.research === true,
    ...(v.web === true ? { web: true } : {}),
    ...(v.github === true ? { github: true } : {}),
    ...(v.tools === true ? { tools: true } : {}),
  };
}
