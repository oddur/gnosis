import { finalizeReviewOverview, generateSlide, planReview } from '../../lib/agent';
import { buildPlannerContext, buildTopicContext } from '../../lib/context-builder';
import { parseDiffLines } from '../../lib/diff-lines';
import { buildIndexedHunks, formatHunkIndexForPrompt } from '../../lib/diff-parse';
import type { Effort } from '../../lib/effort';
import { excerptTally, normalizeSectionExcerpts } from '../../lib/explanation-excerpts';
import { groundExplanationSections } from '../../lib/explanation-grounding-pass';
import { DEFAULT_EXPLANATION_PREFERENCES, explanationInstructions } from '../../lib/explanation-options';
import { explanationPublicApi } from '../../lib/explanation-outlines';
import { GENERAL_DETECTED } from '../../lib/explanation-shape';
import { hunkOwners, ownedHunkIds, resolveDiffHunks, shownElsewhere } from '../../lib/hunk-ownership';
import type { ModelId, Provider } from '../../lib/models';
import { getProvider, type GenerateOptions } from '../../lib/provider';
import type { ResearchSummary } from '../../lib/explanation-verification';
import type { Finding, FindingSource, ResearchPr } from '../../lib/research-findings';
import { runTopicResearch, sectionFindingMaterial, type ResearchDeps } from '../../lib/research-pipeline';
import { findingsBlock } from '../../lib/research-prompt';
import { buildExplanationSource, refineExplanationText } from '../../lib/review-refinement';
import { writeExplanationBrief, type BriefResult } from '../../lib/explanation-brief-pass';
import type { ChangedFile, DiffHunk, PlannerOutput, PrMetadata, ReviewCheck } from '../../lib/types';
import type { EvalExplanation } from './render';

/**
 * Explains a case's diff the way the app's two-phase path does (src/main.ts, `prefs.parallelReview`), with the same
 * library calls in the same order:
 *
 *   planReview → per topic buildTopicContext + generateSlide (in parallel) → excerpt check → refineExplanationText
 *   → groundExplanationSections → excerpt check → finalizeReviewOverview → grounding of the overview
 *
 * with the app's default explanation options (Concise style, review checks on, no education mode). What differs, and
 * why: the cases are diffs only, so there are no file contents, neighbours or definitions (outlines) beside the hunks,
 * as in the diagram eval; Reduce noise is off, since its rule step needs file contents; diagrams are off, since the
 * reader reads text only. Research before writing is off unless `research` is set (`--research`): then the planner
 * lists open questions, runTopicResearch runs the real research step against the case's repository
 * (scripts/comprehension-eval/repo.ts), each writer gets its topic's checked findings, and the grounding pass accepts
 * them, as main does. The writers still get no file contents, so the two modes differ only by research. Every model
 * call goes through the provider (`getProvider(provider).generate`), where the eval counts it and applies the variant.
 *
 * `stage` labels the model calls of each step for the call count (scripts/comprehension-eval/calls.ts).
 *
 * With `brief` (`--brief`), the Brief follows the overview as main writes it (lib/explanation-brief-pass.ts): one call
 * from the finished text, its fixed checks, one tighten rewrite, fail closed. Unlike main, it is written for a single
 * section too, so every case compares the Brief with the overview.
 */
export interface PipelineInput {
  title: string;
  description: string;
  diff: string;
  provider: Provider;
  model: ModelId;
  effort?: Effort;
  signal?: AbortSignal;
  /** Runs a step with its calls labelled. The identity by default. */
  stage?: <T>(name: string, run: () => Promise<T>) => Promise<T>;
  /** Research before writing: the research tools and the case's PR in its repository. */
  research?: { deps: ResearchDeps; pr: ResearchPr };
  /** Write the Brief after the overview. */
  brief?: boolean;
}

export interface PipelineResult {
  explanation: EvalExplanation;
  plan: PlannerOutput;
  /** With research: what it did, and every finding and open question. */
  research?: { summary: ResearchSummary; findings: Finding[]; openQuestions: Finding[] };
  /** With `brief`: the Brief, or why there is none. */
  brief?: BriefResult;
}

export async function explainCase(input: PipelineInput): Promise<PipelineResult> {
  const { provider, model, effort, signal } = input;
  const stage = input.stage ?? (<T>(_: string, run: () => Promise<T>) => run());
  const generate = (options: GenerateOptions) => getProvider(provider).generate(options);

  const hunks = buildIndexedHunks(input.diff, {}, {});
  if (!hunks.length) throw new Error('The diff has no hunks');
  const hunkMap = new Map(hunks.map((hunk) => [hunk.id, hunk]));
  const files = new Map<string, ChangedFile>();
  for (const hunk of hunks) {
    const file = files.get(hunk.filePath) ?? {
      filename: hunk.filePath,
      status: hunk.fileStatus,
      additions: 0,
      deletions: 0,
    };
    file.additions += hunk.additions;
    file.deletions += hunk.deletions;
    files.set(hunk.filePath, file);
  }
  const prData = {
    title: input.title,
    description: input.description,
    author: 'eval',
    baseBranch: 'main',
  } as PrMetadata;
  const instructions = explanationInstructions(DEFAULT_EXPLANATION_PREFERENCES);
  const hunkIndex = formatHunkIndexForPrompt(hunks);
  const publicApi = explanationPublicApi(hunks, new Map());

  const plannerContext =
    buildPlannerContext(prData, [...files.values()], hunkIndex, '', null, hunks, [], publicApi) +
    `\n\n<explanation_instructions>\n${instructions}\n</explanation_instructions>`;
  const plan = await stage('planner', () =>
    planReview(
      hunkIndex,
      plannerContext,
      provider,
      model,
      undefined,
      false,
      signal,
      { effort, openQuestions: !!input.research },
      'off'
    )
  );
  const topics = [...plan.topics].sort((a, b) => a.order - b.order);
  const writerShape = plan.shapeInfo ?? GENERAL_DETECTED;
  const owners = hunkOwners(
    topics.map((topic) => topic.hunkIds),
    hunkMap
  );
  const contexts = topics.map((topic, index) =>
    buildTopicContext(
      topic,
      hunkMap,
      {},
      {},
      {},
      input.title,
      input.description,
      plan.storyArc,
      topics,
      null,
      [],
      shownElsewhere(topic.hunkIds, owners, index),
      undefined,
      undefined,
      publicApi,
      undefined,
      [],
      []
    )
  );

  const topicId = (index: number) => `slide-${index + 1}`;
  const research = input.research;
  const outcome = research
    ? await stage('research', () =>
        runTopicResearch({
          topics: topics.map((topic, index) => ({
            id: topicId(index),
            title: topic.title,
            narrativeBrief: topic.narrativeBrief,
            openQuestions: topic.openQuestions,
            files: [...new Set(topic.hunkIds.flatMap((id) => hunkMap.get(id)?.filePath ?? []))],
          })),
          pr: research.pr,
          deps: research.deps,
          model: { provider, model, effort },
          signal,
        })
      )
    : undefined;
  // Checked findings sit beside the diff, as main adds them (lib/research-prompt.ts); the grounding pass accepts them.
  const writerContexts = contexts.map(
    (context, index) =>
      context + findingsBlock(outcome?.findings.get(topicId(index)) ?? [], outcome?.sources.get(topicId(index)) ?? [])
  );
  const allFindingIds = outcome
    ? [...[...outcome.findings.values()].flat(), ...outcome.openQuestions].map((finding) => ({
        id: finding.id,
        kind: finding.kind,
      }))
    : [];
  const findingSources = (own: readonly FindingSource[] | undefined) =>
    outcome ? { findings: sectionFindingMaterial(allFindingIds, own) } : {};

  const written = await stage('writers', () =>
    Promise.all(
      topics.map(async (topic, index) => {
        const output = await generateSlide({
          topicContext: writerContexts[index],
          providerName: provider,
          model,
          instructions,
          reviewSuggestions: true,
          thinking: false,
          effort,
          educationMode: false,
          shape: writerShape,
          signal,
        });
        const diffHunks = resolveDiffHunks(ownedHunkIds(topic.hunkIds, owners, index), hunkMap);
        return {
          slide: {
            id: `slide-${index + 1}`,
            slideNumber: index + 1,
            title: output.title || topic.title,
            slideType: topic.slideType,
            narrative: output.narrative,
            ...(output.details ? { details: output.details } : {}),
            reviewFocus: output.reviewFocus,
            diffHunks,
            contextSnippets: output.contextSnippets,
            affectedFiles: [...new Set(diffHunks.map((hunk) => hunk.filePath))],
            dependsOn: topic.dependsOn,
            reviewChecks: output.reviewChecks,
            importance: topic.importance,
          },
          terms: output.terms,
        };
      })
    )
  );
  let slides = written.map((item) => item.slide);

  // The excerpt check, as main runs it before and after the text passes.
  const tally = excerptTally();
  const excerptPass = (last: boolean) => {
    for (const [index, slide] of slides.entries()) {
      const text = normalizeSectionExcerpts(slide, slide.diffHunks, {}, tally.judge(String(index), last));
      slide.narrative = text.narrative;
      if (text.details) slide.details = text.details;
      else delete slide.details;
    }
  };
  excerptPass(false);
  const explanationSource = buildExplanationSource(hunks);
  slides = await stage('text-edit', () =>
    refineExplanationText({ drafts: slides, source: explanationSource, model, effort, instructions, signal, generate })
  );
  const groundingOptions = { model, effort, instructions, signal, generate };
  const grounded = await stage('grounding', () =>
    groundExplanationSections(
      slides.map((slide, index) => ({
        draft: slide,
        sources: {
          diff: slide.diffHunks,
          context: [writerContexts[index], explanationSource],
          ...findingSources(outcome?.sources.get(topicId(index))),
        },
        fallbackTitle: topics[index].title,
        position: index + 1,
      })),
      groundingOptions
    )
  );
  slides = grounded.sections;
  excerptPass(true);

  let overview = await stage('overview', () =>
    finalizeReviewOverview({
      providerName: provider,
      model,
      effort,
      title: input.title,
      draft: plan.summary,
      riskRationale: plan.riskRationale,
      topics: slides,
      instructions,
      signal,
    })
  );
  if (overview.trim()) {
    const groundedOverview = await stage('grounding', () =>
      groundExplanationSections(
        [
          {
            draft: { narrative: overview },
            sources: {
              diff: slides.flatMap((slide) => slide.diffHunks),
              context: [explanationSource, ...writerContexts],
              ...findingSources(outcome ? [...outcome.sources.values()].flat() : undefined),
            },
          },
        ],
        groundingOptions
      )
    );
    overview = groundedOverview.sections[0].narrative;
  }

  const brief = input.brief
    ? await stage('brief', () =>
        writeExplanationBrief(
          {
            title: input.title,
            description: input.description,
            overview,
            sections: slides,
            findings: outcome ? [...outcome.findings.values()].flat() : [],
            sources: {
              diff: slides.flatMap((slide) => slide.diffHunks),
              context: [explanationSource, ...writerContexts],
              ...findingSources(outcome ? [...outcome.sources.values()].flat() : undefined),
            },
          },
          { model, effort, instructions, signal, generate }
        )
      )
    : undefined;

  const rev = (sha: string) => (research && sha === research.pr.baseSha ? 'base' : 'head');
  return {
    plan,
    ...(brief ? { brief } : {}),
    ...(outcome
      ? {
          research: {
            summary: outcome.summary,
            findings: [...outcome.findings.values()].flat(),
            openQuestions: outcome.openQuestions,
          },
        }
      : {}),
    explanation: {
      overview,
      sections: slides.map((slide, index) => ({
        title: slide.title,
        narrative: slide.narrative,
        ...(slide.details ? { details: slide.details } : {}),
        // The writer's JSON is not checked field by field: a check may be anything.
        checks: ((Array.isArray(slide.reviewChecks) ? slide.reviewChecks : []) as unknown[])
          .filter((check): check is ReviewCheck => !!check && typeof check === 'object')
          .map((check) => anchoredCheck(check, slide.diffHunks)),
        diffHunks: slide.diffHunks,
        ...(written[index].terms ? { terms: written[index].terms } : {}),
        ...(outcome?.findings.get(topicId(index))?.length
          ? {
              findings: (outcome.findings.get(topicId(index)) ?? []).map((finding) => ({
                id: finding.id,
                claim: finding.claim,
                where: finding.citations.map(
                  (citation) => `${citation.path}:${citation.startLine}-${citation.endLine} (${rev(citation.rev)})`
                ),
              })),
            }
          : {}),
      })),
    },
  };
}

/**
 * A check as main saves it (src/main.ts, "Sanitize reviewChecks"): its anchor stays only when the file is one of the
 * section's and the line is in one of that file's hunks (`parseDiffLines`); otherwise it is text only.
 */
export function anchoredCheck(check: ReviewCheck, hunks: readonly DiffHunk[]): ReviewCheck {
  const { filePath, startLine } = check;
  const anchored =
    !!filePath &&
    typeof startLine === 'number' &&
    startLine > 0 &&
    hunks
      .filter((hunk) => hunk.filePath === filePath)
      .some((hunk) => parseDiffLines(hunk.hunkHeader, hunk.content).some((line) => line.lineNumber === startLine));
  return anchored ? check : { text: check.text };
}
