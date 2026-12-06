import { resolveExcerpt, type ExcerptScope } from './explanation-excerpts';
import type { MechanismEvidence } from './mechanism';
import type { DiffHunk, Slide } from './types';

/**
 * Evidence in a section's diagrams (SVG frames and explored entities and relationships, D2 steps, mechanism events)
 * names a new-side line that opens the section's code. It must point inside the code the section's column shows: its
 * files and hunks, cut as ExcerptScope cuts them (lib/explanation-excerpts.ts), so a Show code link always lands on a
 * real line. Fail closed: anything else is dropped, and the diagram stays without that link. The main process checks new
 * explanations with the default scope; the renderer checks saved ones again with the reader's scope, so an older
 * diagram whose evidence no longer fits loses its links instead of failing.
 */
export function evidenceInSection(
  evidence: unknown,
  hunks: readonly DiffHunk[],
  scope: ExcerptScope = {}
): evidence is MechanismEvidence {
  try {
    if (!evidence || typeof evidence !== 'object') return false;
    const { filePath, startLine } = evidence as Partial<MechanismEvidence>;
    if (typeof filePath !== 'string' || !filePath || !Number.isSafeInteger(startLine) || (startLine as number) < 1)
      return false;
    const line = startLine as number;
    const resolved = resolveExcerpt({ filePath, side: 'after', start: line, end: line }, hunks, scope);
    return !!resolved && resolved.start === line && resolved.end === line;
  } catch {
    return false;
  }
}

type Diagrams = Pick<Slide, 'svgIllustration' | 'mechanism' | 'd2Diagram'>;

const array = (value: unknown): value is unknown[] => Array.isArray(value);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The items with their invalid `evidence` removed; the same array when every item keeps its evidence. A saved item that
 * is not an object is kept as it is: dropping it could shift a positional caption.
 */
function withValidEvidence<T>(items: readonly T[], valid: (evidence: unknown) => boolean): T[] {
  let changed = false as boolean;
  const result = items.map((item) => {
    if (!record(item) || item.evidence == null || valid(item.evidence)) return item;
    changed = true;
    const copy = { ...item };
    delete copy.evidence;
    return copy as T;
  });
  return changed ? result : (items as T[]);
}

/**
 * A section's diagrams with only the evidence that lands in its own code. Returns the same objects when nothing is
 * dropped, so a renderer can memoize on them. Never throws: malformed saved data keeps its shape, minus the evidence
 * that could not be checked.
 */
export function sectionDiagramEvidence<T extends Diagrams>(
  slide: T,
  hunks: readonly DiffHunk[],
  scope: ExcerptScope = {}
): T {
  const valid = (evidence: unknown) => evidenceInSection(evidence, hunks, scope);
  let result = slide;
  const svg = slide.svgIllustration;
  if (svg && array(svg.scenarios)) {
    let changed = false as boolean;
    const scenarios = svg.scenarios.map((scenario) => {
      if (!record(scenario) || !array(scenario.frames)) return scenario;
      const frames = withValidEvidence(scenario.frames, valid);
      if (frames === scenario.frames) return scenario;
      changed = true;
      return { ...scenario, frames };
    });
    let exploration = svg.exploration;
    if (record(exploration) && array(exploration.entities) && array(exploration.relationships)) {
      const entities = withValidEvidence(exploration.entities, valid);
      const relationships = withValidEvidence(exploration.relationships, valid);
      if (entities !== exploration.entities || relationships !== exploration.relationships) {
        changed = true;
        exploration = { ...exploration, entities, relationships };
      }
    }
    if (changed) result = { ...result, svgIllustration: { ...svg, scenarios, ...(exploration ? { exploration } : {}) } };
  }
  const mechanism = slide.mechanism;
  if (mechanism && array(mechanism.scenarios)) {
    let changed = false as boolean;
    const scenarios = mechanism.scenarios.map((scenario) => {
      if (!record(scenario) || !array(scenario.events)) return scenario;
      const events = withValidEvidence(scenario.events, valid);
      if (events === scenario.events) return scenario;
      changed = true;
      return { ...scenario, events };
    });
    if (changed) result = { ...result, mechanism: { ...mechanism, scenarios } };
  }
  const d2 = slide.d2Diagram;
  if (d2 && array(d2.steps)) {
    const steps = withValidEvidence(d2.steps, valid);
    if (steps !== d2.steps) result = { ...result, d2Diagram: { ...d2, steps } };
  }
  return result;
}
