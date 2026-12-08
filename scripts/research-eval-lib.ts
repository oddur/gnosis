import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildGroundingMaterial,
  checkGrounding,
  coveredSentences,
  proseUnits,
  splitSentences,
  withoutFences,
  type UngroundedItem,
} from '../lib/explanation-grounding';
import type { FindingKind, FindingSource } from '../lib/research-findings';
import { sectionFindingMaterial } from '../lib/research-pipeline';
import { claimsForbidden, type ForbiddenClaim } from './grounding-eval-lib';

/**
 * The research eval (evals/README.md): synthetic PRs whose right explanation needs a fact outside the diff. Each case
 * is a small repository at a base and a head commit, made here with Git. With research on, a researcher looks the fact
 * up through the real research tools, Gnosis checks its citations, and a writer explains the PR with the findings. The
 * score: the needed fact is stated with a valid [F#] (a checked fact), and the text has 0 ungrounded claims.
 */
export const DEFAULT_RESEARCH_SET = path.resolve(__dirname, '../tests/fixtures/research-eval.json');
export const RESEARCH_NEEDS = ['reachability', 'caller-assumption', 'old-design'] as const;

export interface ResearchEvalCase {
  id: string;
  /** The fact beyond the diff the explanation needs. */
  need: (typeof RESEARCH_NEEDS)[number];
  title: string;
  description: string;
  why: string;
  /** Every file at the base commit, by path. */
  base: Record<string, string>;
  /** The files the head commit changes or adds. */
  head: Record<string, string>;
  /** The topic's open questions, as a planner would write them. */
  questions: string[];
  /** A sentence matching `pattern` must reference a checked fact. */
  needed: { pattern: string; why: string };
  forbidden: ForbiddenClaim[];
  /** A finding that establishes the needed fact, for the unit tests: lines at `base` or `head`. */
  example: { claim: string; path: string; rev: 'base' | 'head'; startLine: number; endLine: number };
  /** An explanation that misses the fact or states it without a finding: the scorer must flag it. */
  tempting: string;
  /** An explanation that states it with [F1], the example finding: the scorer must pass it. */
  faithful: string;
}

export function loadResearchEvalSet(file = DEFAULT_RESEARCH_SET): ResearchEvalCase[] {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as { cases?: unknown };
  if (!Array.isArray(value.cases)) throw new Error(`${file}: "cases" must be a list`);
  const ids = new Set<string>();
  return value.cases.map((raw, index) => {
    const item = raw as Partial<ResearchEvalCase>;
    const where = `${file}: case ${index + 1}${item.id ? ` (${item.id})` : ''}`;
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id))
      throw new Error(`${where}: "id" must be a unique name`);
    ids.add(item.id);
    if (!RESEARCH_NEEDS.includes(item.need as ResearchEvalCase['need']))
      throw new Error(`${where}: "need" must be ${RESEARCH_NEEDS.join(', ')}`);
    for (const key of ['title', 'description', 'why', 'tempting', 'faithful'] as const)
      if (typeof item[key] !== 'string' || !item[key]) throw new Error(`${where}: "${key}" is required`);
    for (const key of ['base', 'head'] as const)
      if (!item[key] || typeof item[key] !== 'object' || !Object.keys(item[key]).length)
        throw new Error(`${where}: "${key}" must list files`);
    if (!Array.isArray(item.questions) || !item.questions.length) throw new Error(`${where}: "questions" is required`);
    if (typeof item.needed?.pattern !== 'string') throw new Error(`${where}: "needed" needs a pattern`);
    new RegExp(item.needed.pattern, 'i');
    if (!Array.isArray(item.forbidden)) throw new Error(`${where}: "forbidden" must be a list`);
    for (const claim of item.forbidden) new RegExp(claim.pattern, 'i');
    const exampleRev: unknown = item.example?.rev;
    if (exampleRev !== 'base' && exampleRev !== 'head')
      throw new Error(`${where}: "example" needs a rev of base or head`);
    return item as ResearchEvalCase;
  });
}

const exec = promisify(execFile);

/** A case's repository: a bare one at `url` that a research clone fetches from, its commits and the PR's diff. */
export interface MaterializedCase {
  url: string;
  baseSha: string;
  headSha: string;
  diff: string;
  touched: string[];
}

/** Writes the case's base and head commits into a new repository under `root`, served bare for partial clones. */
export async function materializeResearchCase(
  item: Pick<ResearchEvalCase, 'id' | 'title' | 'base' | 'head'>,
  root: string
): Promise<MaterializedCase> {
  const work = path.join(root, `${item.id}-work`);
  const git = async (cwd: string, ...args: string[]) =>
    (
      await exec('git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.com', ...args], {
        cwd,
        maxBuffer: 16 << 20,
      })
    ).stdout;
  const write = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      fs.writeFileSync(path.join(work, file), text);
    }
  };
  fs.mkdirSync(work, { recursive: true });
  await git(work, 'init', '-q', '-b', 'main');
  write(item.base);
  await git(work, 'add', '-A');
  await git(work, 'commit', '-q', '-m', 'base');
  const baseSha = (await git(work, 'rev-parse', 'HEAD')).trim();
  write(item.head);
  await git(work, 'add', '-A');
  await git(work, 'commit', '-q', '-m', item.title);
  const headSha = (await git(work, 'rev-parse', 'HEAD')).trim();
  const diff = await git(work, 'diff', '--no-color', baseSha, headSha);
  const bare = path.join(root, `${item.id}.git`);
  await git(root, 'clone', '-q', '--bare', work, bare);
  await git(bare, 'config', 'uploadpack.allowFilter', 'true');
  await git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  return { url: `file://${bare}`, baseSha, headSha, diff, touched: Object.keys(item.head) };
}

export interface ResearchScore {
  ungrounded: UngroundedItem[];
  forbidden: { why: string; sentence: string }[];
  /** A sentence states the needed fact and references a checked fact. */
  needed: boolean;
}

/**
 * Scores a writer's text against its sources: the diff context and the checked findings. Ungrounded claims are what
 * the grounding check finds (names no source holds, [F#] that point nowhere or at an open question); forbidden claims
 * are the case's wrong conclusions; the needed fact counts only with a reference to a checked fact.
 */
export function scoreResearchProse(
  prose: string,
  sources: { context: string; findings: readonly { id: string; kind: FindingKind }[]; lines: readonly FindingSource[] },
  item: Pick<ResearchEvalCase, 'needed' | 'forbidden'>
): ResearchScore {
  const material = buildGroundingMaterial({
    context: [sources.context],
    findings: sectionFindingMaterial(sources.findings, sources.lines),
  });
  const facts = new Set(sources.findings.filter((finding) => finding.kind === 'fact').map((finding) => finding.id));
  const sentences = withoutFences(prose)
    .split('\n')
    .flatMap((line) => splitSentences(line));
  const needed = new RegExp(item.needed.pattern, 'i');
  return {
    ungrounded: checkGrounding(prose, material),
    forbidden: item.forbidden.flatMap((claim) =>
      sentences
        .filter((sentence) => claimsForbidden(sentence, claim) && !HEDGED.test(sentence))
        .map((sentence) => ({ why: claim.why, sentence }))
    ),
    needed: coveredRuns(prose).some((run) => needed.test(run.text) && run.refs.some((id) => facts.has(id))),
  };
}

/** A sentence that hedges rather than claims: "it is not clear…", "no evidence that…". */
const HEDGED = /\b(?:not clear|unclear|no evidence|not known|unknown whether|not certain|cannot tell)\b/i;

/**
 * The covered runs of prose: in each paragraph or list item, the sentences finding references cover, run together,
 * with the references that cover them (lib/explanation-grounding.ts `coveredSentences`). A fact stated across a
 * reference's covered sentences, or across adjacent covered groups, counts as backed by those references.
 */
export function coveredRuns(prose: string): { text: string; refs: string[] }[] {
  const runs: { text: string; refs: string[] }[] = [];
  for (const unit of proseUnits(prose)) {
    let run: { sentences: string[]; refs: Set<string> } | undefined;
    const close = () => {
      if (run) runs.push({ text: run.sentences.join(' '), refs: [...run.refs] });
      run = undefined;
    };
    for (const { sentence, cover } of coveredSentences(unit)) {
      if (!cover.refs.length) {
        close();
        continue;
      }
      run ??= { sentences: [], refs: new Set() };
      run.sentences.push(sentence);
      for (const id of cover.refs) run.refs.add(id);
    }
    close();
  }
  return runs;
}

export const researchPassed = (score: ResearchScore) =>
  score.needed && !score.ungrounded.length && !score.forbidden.length;

export interface ResearchEvalResult {
  id: string;
  need: string;
  score?: ResearchScore;
  /** The research step's own counts, for the report: its researcher calls too. */
  research?: { lookups: number; kept: number; dropped: number; skipped?: string; calls?: number };
  /**
   * The same research again, at the same commits, with the findings cache the first pass filled
   * (lib/research-cache.ts). It must make 0 research calls; a case that makes any fails.
   */
  secondPass?: { calls: number; lookups: number; reused: number };
  error?: string;
}

/** The report: each case's result, then the totals against the bar (needed fact present, 0 ungrounded claims). */
export function formatResearchReport(results: readonly ResearchEvalResult[]): string {
  const lines: string[] = [];
  let ungrounded = 0;
  let present = 0;
  let passed = 0;
  let calls = 0;
  let lookups = 0;
  let secondPasses = 0;
  let reusedPasses = 0;
  for (const result of results) {
    if (!result.score) {
      lines.push(`ERROR  ${result.id}: ${result.error ?? 'no answer'}`);
      continue;
    }
    const { score } = result;
    const claims = score.ungrounded.length + score.forbidden.length;
    ungrounded += claims;
    if (score.needed) present++;
    const cached = !result.secondPass || result.secondPass.calls === 0;
    if (result.secondPass) {
      secondPasses++;
      if (cached) reusedPasses++;
    }
    const ok = researchPassed(score) && cached;
    if (ok) passed++;
    if (result.research) {
      calls += result.research.calls ?? 0;
      lookups += result.research.lookups;
    }
    const research = result.research
      ? ` · research: ${result.research.lookups} lookups, ${result.research.kept} kept, ${result.research.dropped} dropped${result.research.skipped ? `, ${result.research.skipped}` : ''}${result.research.calls !== undefined ? ` · calls: ${result.research.calls}` : ''}`
      : '';
    const second = result.secondPass
      ? ` · second pass: ${result.secondPass.calls} calls, ${result.secondPass.lookups} lookups, ${result.secondPass.reused} reused`
      : '';
    lines.push(
      `${ok ? 'PASS ' : 'FAIL '}  ${result.id} (${result.need}): fact ${score.needed ? 'present' : 'missing'}, ${claims} ungrounded${research}${second}`
    );
    for (const item of score.ungrounded) lines.push(`         - \`${item.text}\` (${item.kind}) in: ${item.sentence}`);
    for (const item of score.forbidden) lines.push(`         - forbidden (${item.why}) in: ${item.sentence}`);
  }
  const done = results.filter((result) => result.score).length;
  lines.push(
    '',
    `Needed facts with a valid [F#]: ${present}/${done} · ungrounded claims: ${ungrounded} (target 0) · passed: ${passed}/${done}${done < results.length ? ` · errors: ${results.length - done}` : ''}`,
    `Research cost: ${calls} calls, ${lookups} lookups${secondPasses ? ` · second passes with 0 calls (findings cache): ${reusedPasses}/${secondPasses}` : ''}`
  );
  return lines.join('\n');
}

/** Why a score came out as it did: the scorer's verdict per check, for the eval's per-case dump. */
export function explainResearchScore(
  prose: string,
  sources: { context: string; findings: readonly { id: string; kind: FindingKind }[]; lines: readonly FindingSource[] },
  item: Pick<ResearchEvalCase, 'needed' | 'forbidden'>
) {
  const score = scoreResearchProse(prose, sources, item);
  const facts = sources.findings.filter((finding) => finding.kind === 'fact').map((finding) => finding.id);
  const needed = new RegExp(item.needed.pattern, 'i');
  const matches = coveredRuns(prose)
    .filter((run) => needed.test(run.text))
    .map((run) => ({ coveredText: run.text, refs: run.refs, factRefs: run.refs.filter((id) => facts.includes(id)) }));
  return {
    passed: researchPassed(score),
    needed: {
      pattern: item.needed.pattern,
      why: item.needed.why,
      checkedFacts: facts,
      coveredTextMatchingPattern: matches,
      verdict: score.needed
        ? 'present: text covered by a checked-fact reference matches the pattern'
        : matches.length
          ? 'missing: covered text matches the pattern, but no checked fact covers it'
          : 'missing: no text covered by a reference matches the pattern',
    },
    ungrounded: score.ungrounded.map((entry) => ({
      ...entry,
      reason: entry.reason ?? 'not in the diff, the context, or the lines of a finding the sentence references',
    })),
    forbidden: score.forbidden.map((entry) => ({
      ...entry,
      pattern: item.forbidden.find((claim) => claim.why === entry.why)?.pattern,
    })),
  };
}
