import {
  BRIEF_DIRECTIVE,
  BRIEF_TIGHTEN_DIRECTIVE,
  briefProblemReason,
  checkBrief,
  normalizeBrief,
  type BriefProblem,
  type ExplanationBrief,
} from './explanation-brief';
import { buildGroundingMaterial, removeUngroundedSentences, type GroundingSources } from './explanation-grounding';
import { parseModelJson } from './json-repair';
import { PROSE_FORM_RULES } from './prose-style';
import type { GenerateOptions } from './provider';

/**
 * Writes the Brief (lib/explanation-brief.ts) after the sections and the overview are finished: one call that reads
 * their text, the PR's title and description and the research findings, never the code. Then the fixed checks:
 * 1. A draft that passes is the Brief.
 * 2. A draft that fails gets one "tighten" rewrite, told the specific problems.
 * 3. After it, sentences that still name code the sources do not show are removed (the grounding pass's rule), and the
 *    checks run again. A Brief that still fails is not saved: the result is unavailable, with the reason.
 * A failed call, an unreadable reply or the deadline end the same way. Cancellation still cancels: it throws.
 */

export interface BriefInput {
  title: string;
  description: string;
  overview: string;
  sections: readonly { title: string; narrative: string; details?: string }[];
  /** Checked research findings: what the research established, with their ids. */
  findings?: readonly { id: string; kind: string; claim: string }[];
  /** What the sections' writers were given, for the grounding check on the Brief's code names. */
  sources: GroundingSources;
}

export interface BriefOptions {
  model: GenerateOptions['model'];
  effort?: GenerateOptions['effort'];
  /**
   * The user's and the repository's own conventions, below the Brief's rules. Never the explanation's style
   * instructions: their "structured Markdown" and "essential code" fight the Brief's checks.
   */
  conventions?: string;
  signal?: AbortSignal;
  generate: (options: GenerateOptions) => Promise<string>;
  /** Both calls together must finish within this. */
  deadlineMs?: number;
}

export type BriefResult =
  | { brief: ExplanationBrief; rewritten: boolean }
  | { unavailable: string };

export const BRIEF_DEADLINE_MS = 90_000;

/** The call's content: the finished explanation as data. Section numbers are the ones "section" must name. */
export function briefContent(input: BriefInput): string {
  return JSON.stringify({
    title: input.title,
    description: input.description.slice(0, 8000),
    overview: input.overview,
    sections: input.sections.map((section, index) => ({
      section: index + 1,
      title: section.title,
      narrative: section.narrative,
      ...(section.details ? { details: section.details } : {}),
    })),
    ...(input.findings?.length
      ? { researchFindings: input.findings.map(({ id, kind, claim }) => ({ id, kind, claim })) }
      : {}),
  });
}

const problemList = (problems: readonly BriefProblem[]) =>
  problems
    .map((problem) =>
      problem.items?.length
        ? `- ${problem.message}\n${problem.items.map((item) => `  - \`${item.text}\` in: ${item.sentence.slice(0, 300)}`).join('\n')}`
        : `- ${problem.message}`
    )
    .join('\n');

/** The Brief with every sentence that names ungrounded code removed, field by field. Pure. */
export function removeUngroundedFromBrief(
  brief: ExplanationBrief,
  material: ReturnType<typeof buildGroundingMaterial>
): ExplanationBrief {
  const strip = (text: string) => (text ? removeUngroundedSentences(text, material).text : text);
  return {
    headline: strip(brief.headline),
    lede: strip(brief.lede),
    whatChanged: brief.whatChanged.map((idea) => ({ ...idea, title: strip(idea.title), text: strip(idea.text) })),
    why: strip(brief.why),
    whatItMeans: strip(brief.whatItMeans),
    takeaways: brief.takeaways.map(strip).filter(Boolean),
  };
}

export async function writeExplanationBrief(input: BriefInput, options: BriefOptions): Promise<BriefResult> {
  options.signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(options.deadlineMs ?? BRIEF_DEADLINE_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const sections = input.sections.length;
  const material = buildGroundingMaterial(input.sources);
  const preferences = options.conventions?.trim()
    ? `\nUser and repository conventions. Follow them where they do not conflict with the Brief's rules above:\n${options.conventions.trim()}`
    : '';
  const content = briefContent(input);
  const call = async (systemPrompt: string, extra = '') => {
    const response = await options.generate({
      usageKind: extra ? 'brief-tighten' : 'brief',
      model: options.model,
      effort: options.effort,
      thinking: false,
      isolated: true,
      signal,
      systemPrompt: systemPrompt + preferences,
      content: content + extra,
    });
    options.signal?.throwIfAborted();
    let value: unknown;
    try {
      value = parseModelJson(response);
    } catch {
      throw new UnreadableBrief();
    }
    return normalizeBrief(value);
  };
  let draft: ExplanationBrief | undefined;
  try {
    draft = await call(`${BRIEF_DIRECTIVE}\n${PROSE_FORM_RULES}`);
  } catch (error) {
    options.signal?.throwIfAborted();
    return { unavailable: unavailableReason(error, deadline) };
  }
  const first = checkBrief(draft, sections, material);
  if (!first.length && draft) return { brief: draft, rewritten: false };
  let tightened: ExplanationBrief | undefined;
  try {
    tightened = await call(
      BRIEF_TIGHTEN_DIRECTIVE,
      `\n\nDRAFT BRIEF (to fix):\n${JSON.stringify(draft ?? {})}\n\nPROBLEMS:\n${problemList(first)}`
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    // The rewrite failed: the draft may still pass once its ungrounded sentences go.
    if (deadline.aborted) return { unavailable: unavailableReason(error, deadline) };
  }
  const candidate = tightened ?? draft;
  if (!candidate) return { unavailable: briefProblemReason(first) };
  const cleaned = removeUngroundedFromBrief(candidate, material);
  const last = checkBrief(cleaned, sections, material);
  return last.length ? { unavailable: briefProblemReason(last) } : { brief: cleaned, rewritten: !!tightened };
}

class UnreadableBrief extends Error {}

function unavailableReason(error: unknown, deadline: AbortSignal): string {
  if (deadline.aborted) return 'The Brief took too long to write.';
  if (error instanceof UnreadableBrief) return 'The Brief could not be written: the reply was not a valid Brief.';
  const message = error instanceof Error ? error.message : '';
  return /rate limit|usage limit/i.test(message)
    ? 'The Brief was not written: the AI provider’s usage limit was reached.'
    : 'The Brief could not be written: the AI call failed.';
}
