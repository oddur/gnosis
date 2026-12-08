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
import { buildExplanationSource, refineExplanationText } from '../../lib/review-refinement';
import type { ChangedFile, DiffHunk, PlannerOutput, PrMetadata, ReviewCheck, Slide } from '../../lib/types';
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
 * reader reads text only; research before writing is off, since it needs a repository. Every model call goes through
 * the provider (`getProvider(provider).generate`), where the eval counts it and applies the variant.
 *
 * `stage` labels the model calls of each step for the call count (scripts/comprehension-eval/calls.ts).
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
}

export interface PipelineResult {
  explanation: EvalExplanation;
  plan: PlannerOutput;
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
    planReview(hunkIndex, plannerContext, provider, model, undefined, false, signal, { effort }, 'off')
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

  const written = await stage('writers', () =>
    Promise.all(
      topics.map(async (topic, index) => {
        const output = await generateSlide({
          topicContext: contexts[index],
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
          } as Slide,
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
        sources: { diff: slide.diffHunks, context: [contexts[index], explanationSource] },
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
            sources: { diff: slides.flatMap((slide) => slide.diffHunks), context: [explanationSource, ...contexts] },
          },
        ],
        groundingOptions
      )
    );
    overview = groundedOverview.sections[0].narrative;
  }

  return {
    plan,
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
