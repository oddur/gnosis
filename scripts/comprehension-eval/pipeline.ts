import { finalizeReviewOverview, generateSlide, planReview } from '../../lib/agent';
import { buildPlannerContext, buildTopicContext } from '../../lib/context-builder';
import { parseDiffLines } from '../../lib/diff-lines';
import { buildIndexedHunks, formatHunkIndexForPrompt } from '../../lib/diff-parse';
import type { Effort } from '../../lib/effort';
import { excerptTally, normalizeSectionExcerpts } from '../../lib/explanation-excerpts';
import { groundExplanationSections } from '../../lib/explanation-grounding-pass';
import { DEFAULT_EXPLANATION_PREFERENCES, explanationInstructions } from '../../lib/explanation-options';
import { explanationPublicApi, outlineFiles, readExplanationOutlines } from '../../lib/explanation-outlines';
import { GENERAL_DETECTED } from '../../lib/explanation-shape';
import { hunkOwners, ownedHunkIds, resolveDiffHunks, shownElsewhere } from '../../lib/hunk-ownership';
import type { ModelId, Provider } from '../../lib/models';
import { getProvider, type GenerateOptions } from '../../lib/provider';
import type { ResearchSummary } from '../../lib/explanation-verification';
import type { Finding, FindingSource, ResearchPr } from '../../lib/research-findings';
import { runTopicResearch, sectionFindingMaterial, topicRisk, type ResearchDeps } from '../../lib/research-pipeline';
import { findingsBlock } from '../../lib/research-prompt';
import { researchCoveredLine } from '../../lib/research-questions';
import {
  collectImpact,
  impactPromptSection,
  memoryImpactLookups,
  topicImpactSignals,
  writerImpactSection,
  type ImpactMap,
} from '../../lib/impact-map';
import { prAffectedSymbols } from '../../lib/explanation-context';
import type { SyntaxDefinition, SyntaxReference } from '../../lib/syntax-scope';
import type { CaseRepoFiles } from './repo';
import { buildExplanationSource, refineExplanationText } from '../../lib/review-refinement';
import { writeExplanationBrief, type BriefResult } from '../../lib/explanation-brief-pass';
import type { ChangedFile, DiffHunk, PlannerOutput, PrMetadata, ReviewCheck, Slide, TopicPlan } from '../../lib/types';
import { extractDiagramIntents } from '../../lib/diagram-intents';
import { capDiagramContext, DIAGRAM_CONCURRENCY, drawDiagrams, type RenderableDiagram } from '../../lib/diagram-pipeline';
import { capDiagramIntents, type ExplanationDiagram } from '../../lib/explanation-diagrams';
import { evidenceInSection } from '../../lib/diagram-evidence';
import type { GenerationImage } from '../../lib/provider';
import {
  countedSections,
  matchPushSections,
  placeSections,
  sectionGist,
  plannedPlacement,
  staleNameCheck,
  tooFewKept,
  withoutDanglingRefs,
  type KeptSection,
} from '../../lib/explanation-reuse';
import { findingRefs } from '../../lib/explanation-grounding';
import { keptText } from '../../lib/research-findings';
import type { SectionTerms } from '../../lib/explanation-terms';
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
 *
 * With `previous` (`--update`), it explains the diff as an update after a push, as main does for a PR
 * (lib/explanation-reuse.ts): the previous explanation's sections whose hunks are unchanged, and that still ground
 * against the new diff, are kept as they are; the planner sees them as fixed and plans only the other hunks; the
 * written sections are placed among the kept ones; the overview is written again from all of them. Fewer than
 * `REUSE_MIN_SHARE` kept writes everything, as main does.
 *
 * With `crossFile` (`--cross-file`'s new arm, with `research`), cross-file research runs as main runs it: the impact
 * map before planning, typed open questions, lookups by risk, and each writer's research-covered line.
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
  /**
   * Cross-file research, as main runs it when it is on (the `--cross-file` comparison's new arm; needs `research`):
   * the impact map from the case's repository before planning (outlines from its base and head files), typed open
   * questions, lookups by risk, each researcher's part of the map, and the research-covered line for the writers.
   * Without it, the pipeline is today's: the comparison's baseline arm.
   */
  crossFile?: {
    files: CaseRepoFiles;
    definitions: (path: string, text: string) => Promise<SyntaxDefinition[] | undefined>;
    references?: (path: string, text: string, symbol: string) => Promise<SyntaxReference[] | undefined>;
  };
  /**
   * Diagrams in Automatic mode, as the app's default: `render` is the eval's renderer (scripts/diagram-eval/render.ts),
   * PNGs for the diagram reviewer or a throw with the parse or lint error. Off when unset.
   */
  diagrams?: { render: (diagram: RenderableDiagram, signal?: AbortSignal) => Promise<{ images: GenerationImage[] }> };
  /**
   * An update after a push: the explanation of the previous revision, whose unchanged sections are kept, with the terms
   * each of its sections defined (by index), which kept sections keep as main's `carriedTerms` does.
   */
  previous?: { slides: Slide[]; overview: string; description: string; terms?: (SectionTerms | undefined)[] };
}

export interface PipelineResult {
  explanation: EvalExplanation;
  plan: PlannerOutput;
  /** With research: what it did, and every finding and open question. */
  research?: { summary: ResearchSummary; findings: Finding[]; openQuestions: Finding[] };
  /** Each written section's narrative as its writer wrote it, after the text edit, and after the grounding pass. */
  trace?: { drafts: string[]; edited: string[]; grounded: string[] };
  /** With `crossFile`: the impact map the planner and researchers saw, and what research covered per section. */
  crossFile?: { impact: ImpactMap; plannerSection: string; covered: Record<string, string> };
  /** With `brief`: the Brief, or why there is none. */
  brief?: BriefResult;
  /** The sections as main would save them, for a later update (`previous`). */
  slides: Slide[];
  /** With `diagrams`: the overview's diagrams that were shown. */
  overviewDiagrams?: ExplanationDiagram[];
  /** With `previous`: what the update kept and wrote, or why it wrote every section. */
  reuse?: { kept: number; total: number; written: number; reason?: string };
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
  // An update keeps the earlier sections whose hunks did not change and that still ground (src/main.ts
  // `pushUpdateSections`). The cases have no file contents: the diff and the description are the current code.
  let kept: KeptSection[] = [];
  let reuse: PipelineResult['reuse'];
  if (input.previous) {
    const total = countedSections(input.previous.slides);
    const matched = matchPushSections(
      input.previous.slides,
      hunks.map((hunk) => ({ id: hunk.id, filePath: hunk.filePath, hunkHeader: hunk.expandedHunkHeader, content: hunk.expandedContent }))
    );
    const sources = { diff: hunks.map((hunk) => ({ filePath: hunk.filePath, content: hunk.expandedContent })), author: [input.description] };
    const descriptionChanged = input.previous.description !== input.description;
    const stale = staleNameCheck(sources);
    kept = withoutDanglingRefs(
      matched.kept.filter(({ slide }) => !(descriptionChanged && findingRefs(keptText(slide)).length) && !stale(slide).length)
    );
    if (tooFewKept(kept.length, total)) {
      reuse = { kept: 0, total, written: 0, reason: kept.length ? `only ${kept.length} of ${total} sections are unchanged` : 'no section is unchanged' };
      kept = [];
    } else reuse = { kept: kept.length, total, written: 0 };
  }
  const keptCount = kept.length;
  const keptHunks = new Set(kept.flatMap((section) => section.hunkIds));
  const planning = hunks.filter((hunk) => !keptHunks.has(hunk.id));
  const hunkIndex = formatHunkIndexForPrompt(planning);
  const publicApi = explanationPublicApi(hunks, new Map());
  // Files whose public API the PR changes: a topic touching one looks closely (cross-file research's budget by risk).
  const apiFiles = new Set(publicApi.filter((file) => file.changes.length).map((file) => file.path));

  const plannerContext =
    buildPlannerContext(prData, [...files.values()], hunkIndex, '', null, planning, [], publicApi) +
    `\n\n<explanation_instructions>\n${instructions}\n</explanation_instructions>`;
  // Cross-file research (src/main.ts does the same): the impact map before planning, on the case's research clone,
  // else on its files. No model call.
  const crossFile = input.research && input.crossFile ? { ...input.crossFile, research: input.research } : undefined;
  const impact = crossFile ? await caseImpact(crossFile, planning, signal) : undefined;
  const impactSection = impact ? impactPromptSection(impact) : '';
  const plan: PlannerOutput =
    keptCount && !planning.length
      ? { summary: input.previous?.overview ?? '', riskLevel: 'low', riskRationale: '', storyArc: '', topics: [] }
      : await stage('planner', () =>
          planReview(
            hunkIndex,
            impactSection ? `${plannerContext}\n\n${impactSection}` : plannerContext,
            provider,
            model,
            undefined,
            false,
            signal,
            {
              effort,
              openQuestions: !!input.research,
              ...(crossFile ? { typedQuestions: true } : {}),
              ...(keptCount ? { kept: kept.map((section) => section.slide) } : {}),
            },
            'off'
          )
        );
  const topics = [...plan.topics].sort((a, b) => a.order - b.order);
  const writerShape = plan.shapeInfo ?? GENERAL_DETECTED;
  const owners = hunkOwners(
    topics.map((topic) => topic.hunkIds),
    hunkMap
  );
  // Diagrams in Automatic mode, as the app draws them (src/main.ts): one intents call for the overview and every
  // section, kept ones included so the overview map is drawn from all of them; then each new section's and the
  // overview's diagrams, drawn, checked, fixed and reviewed (lib/diagram-pipeline.ts `drawDiagrams`). Kept sections
  // keep the diagrams they have, and cost no call.
  const keptTopics: TopicPlan[] = kept.map((section, index) => ({
    title: section.slide.title,
    slideType: section.slide.slideType,
    importance: section.slide.importance ?? 'important',
    hunkIds: section.hunkIds,
    dependsOn: [],
    order: index,
    narrativeBrief: sectionGist(section.slide),
  }));
  const diagramTopics = [...keptTopics, ...topics];
  const filesOf = (topic: TopicPlan) => [...new Set(topic.hunkIds.flatMap((id) => hunkMap.get(id)?.filePath ?? []))];
  const intents =
    input.diagrams && diagramTopics.length
      ? await stage('diagram-intents', () =>
          extractDiagramIntents(
            { plan: { ...plan, topics: diagramTopics }, plannerContext, affectedSymbols: '', files: diagramTopics.map(filesOf) },
            { generate, model, effort, signal }
          )
        )
      : undefined;
  const places = intents
    ? capDiagramIntents([
        { placeId: 'overview', title: 'Change overview', diagrams: intents.overview },
        ...topics.map((topic, index) => ({
          placeId: `slide-${keptCount + index + 1}`,
          title: topic.title,
          diagrams: intents.sections[keptCount + index] ?? [],
        })),
      ])
    : [];
  const sectionDiagrams = (index: number) =>
    (places[index + 1]?.diagrams ?? []).map((diagram) => ({ kind: diagram.kind, title: diagram.title, takeaway: diagram.takeaway }));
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
      shownElsewhere(topic.hunkIds, owners, index, keptCount),
      undefined,
      undefined,
      publicApi,
      undefined,
      [],
      sectionDiagrams(index)
    )
  );

  const topicId = (index: number) => `slide-${keptCount + index + 1}`;
  const drawn = new Map<string, ExplanationDiagram[]>();
  if (input.diagrams && places.some((place) => place.diagrams.length)) {
    const render = input.diagrams.render;
    const topicHunks = topics.map((topic, index) => resolveDiffHunks(ownedHunkIds(topic.hunkIds, owners, index), hunkMap));
    const allHunks = [...kept.flatMap((section) => section.slide.diffHunks), ...topicHunks.flat()];
    const overviewContext = buildTopicContext(
      {
        title: 'Change overview',
        slideType: 'feature',
        importance: 'important',
        hunkIds: [...new Set(diagramTopics.flatMap((topic) => topic.hunkIds))],
        dependsOn: [],
        order: 0,
        narrativeBrief: plan.summary,
      },
      hunkMap, {}, {}, {}, input.title, input.description, plan.storyArc, diagramTopics, null, [], new Map(), undefined, undefined, publicApi, undefined, [], []
    );
    const outcomes = await stage('diagrams', () =>
      drawDiagrams(
        places
          .filter((place) => place.diagrams.length)
          .map((place) => {
            const index = place.placeId === 'overview' ? -1 : topics.findIndex((_, i) => topicId(i) === place.placeId);
            const hunks = index < 0 ? allHunks : topicHunks[index];
            return {
              placeId: place.placeId,
              intents: place.diagrams,
              context: capDiagramContext(index < 0 ? overviewContext : contexts[index]),
              inScope: (evidence: unknown) => evidenceInSection(evidence, hunks),
              linkable: () => true,
            };
          }),
        { generate, model, effort, signal, concurrency: DIAGRAM_CONCURRENCY, renderDiagram: render }
      )
    );
    for (const outcome of outcomes)
      if (outcome.status === 'ready' && outcome.diagram) drawn.set(outcome.placeId, [...(drawn.get(outcome.placeId) ?? []), outcome.diagram]);
  }
  const research = input.research;
  const outcome = research
    ? await stage('research', () =>
        runTopicResearch({
          topics: topics.map((topic, index) => {
            const topicFiles = filesOf(topic);
            return {
              id: topicId(index),
              title: topic.title,
              narrativeBrief: topic.narrativeBrief,
              openQuestions: topic.openQuestions,
              files: topicFiles,
              ...(crossFile
                ? {
                    ...(topic.typedQuestions ? { typedQuestions: topic.typedQuestions } : {}),
                    risk: topicRisk({
                      files: topicFiles,
                      importance: topic.importance,
                      slideType: topic.slideType,
                      apiFiles,
                      outside: topicImpactSignals(impact, topicFiles).outside,
                    }),
                  }
                : {}),
            };
          }),
          ...(crossFile ? { crossFile: { impact } } : {}),
          pr: research.pr,
          deps: research.deps,
          model: { provider, model, effort },
          signal,
        })
      )
    : undefined;
  // Checked findings sit beside the diff, as main adds them (lib/research-prompt.ts); the grounding pass accepts them.
  // With cross-file research, one line says what research covered per question kind (lib/research-questions.ts).
  const covered = topics.map((topic, index) =>
    crossFile ? researchCoveredLine(outcome?.coverage?.get(topicId(index)), topicImpactSignals(impact, filesOf(topic)).flagged) : ''
  );
  // And the impact map's lines about each section's files, as main gives its writers.
  const impactSlices = topics.map((topic) => (crossFile ? writerImpactSection(impact, filesOf(topic)) : ''));
  const writerContexts = contexts.map(
    (context, index) =>
      context +
      findingsBlock(outcome?.findings.get(topicId(index)) ?? [], outcome?.sources.get(topicId(index)) ?? []) +
      covered[index] +
      impactSlices[index]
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
          ...(crossFile ? { researchCovered: true } : {}),
          signal,
        });
        const diffHunks = resolveDiffHunks(ownedHunkIds(topic.hunkIds, owners, index), hunkMap);
        return {
          slide: {
            id: topicId(index),
            slideNumber: keptCount + index + 1,
            ...(input.diagrams ? { diagrams: drawn.get(topicId(index)) ?? [] } : {}),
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
  let slides: Slide[] = written.map((item) => item.slide);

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
  // What the writers wrote, before the text passes: where a finding is lost shows in the dump.
  const drafts = slides.map((slide) => slide.narrative);
  // The findings (and the impact map) writers relied on are evidence for the edit too, as main passes them.
  const editResearch =
    (outcome ? findingsBlock([...outcome.findings.values()].flat(), [...outcome.sources.values()].flat()) : '') +
    (impactSection ? `\n\n${impactSection}` : '');
  slides = await stage('text-edit', () =>
    refineExplanationText({
      drafts: slides,
      source: explanationSource,
      ...(editResearch ? { research: editResearch } : {}),
      model,
      effort,
      instructions,
      signal,
      generate,
    })
  );
  const edited = slides.map((slide) => slide.narrative);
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
        position: keptCount + index + 1,
      })),
      groundingOptions
    )
  );
  slides = grounded.sections;
  const groundedText = slides.map((slide) => slide.narrative);
  excerptPass(true);
  // The written sections' terms and findings, by the id they were written under.
  const writtenTerms = new Map(slides.map((slide, index) => [slide.id, written[index].terms]));
  const writtenFindings = new Map(slides.map((slide, index) => [slide.id, outcome?.findings.get(topicId(index)) ?? []]));
  const writtenId = new Map<string, string>();
  const keptTermsById = new Map<string, SectionTerms>();
  if (input.previous) {
    if (reuse) reuse.written = slides.length;
    // Kept sections keep their order; each written one goes after the kept section the planner named.
    const placed = placeSections(
      kept.map((section) => section.slide),
      slides,
      topics.map((topic) => plannedPlacement(topic.after, keptCount))
    );
    for (const slide of slides) writtenId.set(placed.ids.get(slide) ?? slide.id, slide.id);
    // Kept sections keep the terms they defined, under their new ids.
    const previous = input.previous;
    for (const section of kept) {
      const terms = previous.terms?.[previous.slides.indexOf(section.previous)];
      const id = placed.ids.get(section.slide);
      if (terms && id) keptTermsById.set(id, terms);
    }
    slides = placed.slides;
  } else for (const slide of slides) writtenId.set(slide.id, slide.id);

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
          { model, effort, signal, generate }
        )
      )
    : undefined;

  const rev = (sha: string) => (research && sha === research.pr.baseSha ? 'base' : 'head');
  return {
    plan,
    slides,
    ...(input.diagrams ? { overviewDiagrams: drawn.get('overview') ?? [] } : {}),
    ...(reuse ? { reuse } : {}),
    ...(brief ? { brief } : {}),
    trace: { drafts, edited, grounded: groundedText },
    ...(impact
      ? {
          crossFile: {
            impact,
            plannerSection: impactSection,
            covered: Object.fromEntries(topics.map((_, index) => [topicId(index), covered[index].trim()])),
          },
        }
      : {}),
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
      sections: slides.map((slide) => ({
        title: slide.title,
        narrative: slide.narrative,
        ...(slide.details ? { details: slide.details } : {}),
        // The writer's JSON is not checked field by field: a check may be anything.
        checks: ((Array.isArray(slide.reviewChecks) ? slide.reviewChecks : []) as unknown[])
          .filter((check): check is ReviewCheck => !!check && typeof check === 'object')
          .map((check) => anchoredCheck(check, slide.diffHunks)),
        diffHunks: slide.diffHunks,
        ...((writtenTerms.get(writtenId.get(slide.id) ?? '') ?? keptTermsById.get(slide.id))
          ? { terms: writtenTerms.get(writtenId.get(slide.id) ?? '') ?? keptTermsById.get(slide.id) }
          : {}),
        ...(writtenFindings.get(writtenId.get(slide.id) ?? '')?.length
          ? {
              findings: (writtenFindings.get(writtenId.get(slide.id) ?? '') ?? []).map((finding) => ({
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
 * A case's impact map (cross-file research), as main builds it before planning: the changed symbols from outlines of
 * the case repository's base and head files, looked up on the case's research clone, else on its files with the reason
 * as a gap. No model call.
 */
async function caseImpact(
  crossFile: NonNullable<PipelineInput['crossFile']> & { research: NonNullable<PipelineInput['research']> },
  hunks: ReturnType<typeof buildIndexedHunks>,
  signal?: AbortSignal
): Promise<ImpactMap> {
  const { files, definitions, research } = crossFile;
  const outlines = await readExplanationOutlines(outlineFiles(hunks), files.base, files.head, (path, text) => definitions(path, text));
  const symbols = prAffectedSymbols(hunks, outlines);
  const ready = research.deps.impactLookups
    ? await research.deps.impactLookups(research.pr, signal)
    : { unavailable: 'Research has no clone of this repository.' };
  const lookups =
    'release' in ready
      ? ready.lookups
      : memoryImpactLookups({ base: files.base, head: files.head, references: crossFile.references, definitions });
  // Lookups the map stopped waiting for settle before the clone is released.
  const pending: Promise<unknown>[] = [];
  try {
    return await collectImpact({
      symbols,
      hunks,
      lookups,
      gaps: 'release' in ready ? [] : [ready.unavailable],
      signal,
      onPending: (work) => pending.push(work),
    });
  } finally {
    if ('release' in ready) void Promise.allSettled(pending).then(() => ready.release());
  }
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
