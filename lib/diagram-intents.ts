import type { GenerateOptions } from './provider';
import type { ModelId, PlannerOutput } from './types';
import type { Effort } from './effort';
import { parseModelJson } from './json-repair';
import { normalizeDiagramIntents, type DiagramIntent } from './explanation-diagrams';
import { DIAGRAM_INTENT_PROMPT } from './diagram-prompts/intents';

/**
 * The diagram intent call (docs/diagrams.md): once the plan exists, one focused call with the explanation's provider and
 * model decides which places get a diagram. It reads the plan (sections, titles, files), the planner's context (PR
 * metadata, the author's description, the hunk index, public API changes) and the affected symbols. Intents are
 * normalized per place: one per kind, two at most (the explanation-wide cap applies where they are drawn).
 * Never fails the explanation: an answer that is not valid JSON gets one format-only retry, then no diagrams.
 */
export interface DiagramIntentsInput {
  plan: Pick<PlannerOutput, 'summary' | 'storyArc' | 'topics'>;
  /** The planner's context, as the app builds it (lib/context-builder.ts `buildPlannerContext`). */
  plannerContext: string;
  /** `<affected_symbols>` (lib/explanation-context.ts), when available. */
  affectedSymbols?: string;
  /** The hunk index, when the planner context does not already hold it. */
  hunkIndex?: string;
  /** Each section's files, in plan order, when known. */
  files?: string[][];
}

export interface DiagramIntentsResult {
  overview: DiagramIntent[];
  /** By section, in the plan's order (sorted by `order`). */
  sections: DiagramIntent[][];
  /** Why no intents came back, when the call failed. */
  error?: string;
}

/** The plan as the intent call reads it: numbered sections in reading order, with their titles and briefs. */
export function intentPlanBlock(input: DiagramIntentsInput): string {
  const topics = [...input.plan.topics].sort((a, b) => a.order - b.order);
  return `<plan>\n${JSON.stringify({
    summary: input.plan.summary,
    storyArc: input.plan.storyArc,
    sections: topics.map((topic, index) => ({
      section: index + 1,
      title: topic.title,
      type: topic.slideType,
      brief: topic.narrativeBrief,
      hunks: topic.hunkIds,
      ...(input.files?.[index] ? { files: input.files[index] } : {}),
    })),
  })}\n</plan>`;
}

/** The call's answer as intents per place, or null when it is not the expected shape. */
export function parseDiagramIntents(value: unknown, sectionCount: number): DiagramIntentsResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const answer = value as Record<string, unknown>;
  const sections: DiagramIntent[][] = Array.from({ length: sectionCount }, () => []);
  if (Array.isArray(answer.sections))
    for (const entry of answer.sections) {
      if (!entry || typeof entry !== 'object') continue;
      const { section, diagrams } = entry as Record<string, unknown>;
      const index = Number(section) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= sectionCount) continue;
      sections[index] = normalizeDiagramIntents(diagrams, `s${index + 1}`);
    }
  return { overview: normalizeDiagramIntents(answer.overview, 'overview'), sections };
}

export async function extractDiagramIntents(
  input: DiagramIntentsInput,
  deps: {
    generate: (options: GenerateOptions) => Promise<string>;
    model: ModelId;
    effort?: Effort;
    signal?: AbortSignal;
  }
): Promise<DiagramIntentsResult> {
  const count = input.plan.topics.length;
  const empty = (error: string): DiagramIntentsResult => ({ overview: [], sections: Array.from({ length: count }, () => []), error });
  const content = [
    input.plannerContext,
    input.hunkIndex && !input.plannerContext.includes(input.hunkIndex) ? input.hunkIndex : '',
    input.affectedSymbols ?? '',
    intentPlanBlock(input),
  ]
    .filter(Boolean)
    .join('\n\n');
  const ask = (text: string) =>
    deps.generate({ usageKind: 'diagram-intents', content: text, systemPrompt: DIAGRAM_INTENT_PROMPT, model: deps.model, effort: deps.effort, thinking: true, isolated: true, signal: deps.signal });
  let raw = await ask(content);
  const read = (text: string): { result: DiagramIntentsResult | null; error?: string } => {
    try {
      return { result: parseDiagramIntents(parseModelJson(text), count) };
    } catch (error) {
      return { result: null, error: error instanceof Error ? error.message.slice(0, 300) : 'invalid JSON' };
    }
  };
  let answer = read(raw);
  if (!answer.result) {
    // One format-only retry, as for the diagram calls.
    raw = await ask(
      `<previous_answer>\n${raw.slice(0, 60_000)}\n</previous_answer>\n\nThat answer was not valid JSON (${answer.error ?? 'not the expected shape'}). Return only the corrected JSON object, with no other change.`
    );
    answer = read(raw);
  }
  return answer.result ?? empty(`The diagram plan was not valid JSON: ${answer.error ?? 'not the expected shape'}`);
}
