import fs from 'node:fs';
import path from 'node:path';

/**
 * The diagram eval's scenarios (docs/diagram-evals.md): synthetic multi-file PRs in tests/fixtures/diagram-eval/, each a
 * `<id>.json` with its labels and a `<id>.diff`. Every title, description, diff and label was written for the set.
 */
export const SCENARIO_DIR = path.resolve(__dirname, '../../tests/fixtures/diagram-eval');

export const DIAGRAM_KINDS = ['sequence', 'architecture', 'decision', 'state', 'class', 'illustration'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];
export const isDiagramKind = (value: unknown): value is DiagramKind => DIAGRAM_KINDS.includes(value as DiagramKind);

/** One diagram a good explanation should have in a place. */
export interface DiagramLabel {
  kind: DiagramKind;
  /** Other kinds that answer the same question about as well: a diagram of one of them also matches this label. */
  acceptableKinds?: DiagramKind[];
  /** Participants or components the diagram must name, as the code names them. */
  mustInclude: string[];
  /** Relationships or messages the diagram must show, in words. The judge checks them. */
  mustShow: string[];
  why: string;
  /** A decision diagram's expectations (kind "decision" only): its checks in the code's order, and the outcomes "no" leads to. */
  decision?: DecisionExpectation;
  /** A state diagram's expectations (kind "state" only): its states and transitions. */
  states?: StateExpectation;
  /** A class diagram's expectations (kind "class" only): its types and relations. */
  types?: TypeExpectation;
}

/**
 * What a state diagram must show. Each state is a name or several, any one of which will do (an enum variant and its
 * status string); each transition is [from, to], by those names.
 */
export interface StateExpectation {
  states: Array<string | string[]>;
  transitions: Array<[string, string]>;
}

/**
 * What a class diagram must show: its types by name, and each relation from the type that implements, extends, holds
 * or uses to the other one, with the kinds that will do ("implements", "inherits", "composition", "aggregation",
 * "association", "dependency"; any kind when none is given).
 */
export interface TypeExpectation {
  types: string[];
  relations: Array<{ from: string; to: string; kinds?: string[] }>;
}

/**
 * What a decision diagram must show. `checks` is the code's order; each entry is a name the check's diamond must
 * contain, or several names any one of which will do. `outcomes` runs beside `checks`: what that check's "no" leads
 * to (a status, an error variant, a return), as a name or several.
 */
export interface DecisionExpectation {
  checks: Array<string | string[]>;
  outcomes: Array<string | string[]>;
}

/** The relation kinds a class label may name (lib/class-diagram.ts). */
export const RELATION_KINDS = ['inherits', 'implements', 'composition', 'aggregation', 'association', 'dependency', 'link'];

/** One expected check's names, as a list. */
export const checkNames = (check: string | string[]) => (Array.isArray(check) ? check : [check]);

/** Where diagrams go: the overview, or a topic the planner should find, recognised by its files. */
export interface PlaceLabel {
  place: 'overview' | 'topic';
  /** A topic's subject in a few words, for the report. */
  hint?: string;
  /** A topic's files: a planned section is this topic when it shares the most files with it. */
  files?: string[];
  /** The diagrams the place should have, or "none" when no diagram helps. */
  diagrams: DiagramLabel[] | 'none';
  /** Kinds that are fine here without being needed: a diagram of one is neither a hit nor a mistake. */
  alsoAcceptable?: DiagramKind[];
  why: string;
}

export interface Scenario {
  id: string;
  /** The kind of change it stands for, from the design's list. */
  change: string;
  title: string;
  description: string;
  places: PlaceLabel[];
  /** The diff's path and text (LF). */
  diffPath: string;
  diff: string;
}

/** Whether a scenario should get no diagram anywhere. */
export const isNoneScenario = (scenario: Pick<Scenario, 'places'>) =>
  scenario.places.every((place) => place.diagrams === 'none');

const kinds = (value: unknown): value is DiagramKind[] =>
  Array.isArray(value) && value.every(isDiagramKind) && new Set(value).size === value.length;
const words = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && !!item.trim());
const line = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && !value.includes('\n');
type Loose = Record<string, unknown>;
const record = (value: unknown): value is Loose => !!value && typeof value === 'object' && !Array.isArray(value);

function validateDiagram(diagram: unknown, place: Loose, at: string) {
  if (!record(diagram)) throw new Error(`${at}: a diagram label is an object`);
  if (!isDiagramKind(diagram.kind)) throw new Error(`${at}: "kind" must be one of ${DIAGRAM_KINDS.join(', ')}`);
  if (
    diagram.acceptableKinds !== undefined &&
    (!kinds(diagram.acceptableKinds) || diagram.acceptableKinds.includes(diagram.kind))
  )
    throw new Error(`${at}: "acceptableKinds" must list other kinds`);
  if (!words(diagram.mustInclude) || !diagram.mustInclude.length)
    throw new Error(`${at}: "mustInclude" must name something`);
  if (!words(diagram.mustShow) || !diagram.mustShow.length) throw new Error(`${at}: "mustShow" must say something`);
  if (!line(diagram.why)) throw new Error(`${at}: each diagram has a one-line "why"`);
  if (diagram.kind === 'decision' || diagram.decision !== undefined) {
    const decision = diagram.decision;
    if (diagram.kind !== 'decision' || !record(decision))
      throw new Error(`${at}: a "decision" label has a "decision" object with "checks" and "outcomes", and only it does`);
    const names = (value: unknown) => line(value) || (words(value) && value.length > 0);
    const checks = Array.isArray(decision.checks) ? decision.checks : [];
    if (checks.length < 2 || !checks.every(names)) throw new Error(`${at}: "decision.checks" lists at least two checks in the code's order`);
    const outcomes = Array.isArray(decision.outcomes) ? decision.outcomes : [];
    if (outcomes.length !== checks.length || !outcomes.every(names))
      throw new Error(`${at}: "decision.outcomes" names each check's outcome, beside "decision.checks"`);
  }
  if (diagram.kind === 'state' || diagram.states !== undefined) {
    const states = diagram.states;
    if (diagram.kind !== 'state' || !record(states))
      throw new Error(`${at}: a "state" label has a "states" object with "states" and "transitions", and only it does`);
    const names = (value: unknown) => line(value) || (words(value) && value.length > 0);
    const list = Array.isArray(states.states) ? states.states : [];
    if (list.length < 2 || !list.every(names)) throw new Error(`${at}: "states.states" lists at least two states`);
    const known = new Set<unknown>(list.flatMap((value: unknown) => (Array.isArray(value) ? (value as unknown[]) : [value])));
    const transitions = Array.isArray(states.transitions) ? states.transitions : [];
    if (!transitions.length || !transitions.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((end) => known.has(end))))
      throw new Error(`${at}: "states.transitions" lists [from, to] pairs of the listed states`);
  }
  if (diagram.kind === 'class' || diagram.types !== undefined) {
    const types = diagram.types;
    if (diagram.kind !== 'class' || !record(types))
      throw new Error(`${at}: a "class" label has a "types" object with "types" and "relations", and only it does`);
    if (!words(types.types) || types.types.length < 2) throw new Error(`${at}: "types.types" lists at least two types`);
    const known = new Set(types.types);
    const relations = Array.isArray(types.relations) ? types.relations : [];
    if (
      !relations.length ||
      !relations.every(
        (relation) =>
          record(relation) &&
          known.has(relation.from as string) &&
          known.has(relation.to as string) &&
          (relation.kinds === undefined || (words(relation.kinds) && relation.kinds.every((kind) => RELATION_KINDS.includes(kind))))
      )
    )
      throw new Error(`${at}: "types.relations" lists {from, to, kinds?} between the listed types`);
  }
  if (kinds(place.alsoAcceptable) && place.alsoAcceptable.includes(diagram.kind))
    throw new Error(`${at}: "alsoAcceptable" repeats an expected kind`);
  return diagram.kind;
}

/** Checks one scenario's labels. Throws with the scenario and place when something is not valid. */
export function validateScenario(raw: unknown, where: string): Omit<Scenario, 'diffPath' | 'diff'> {
  if (!record(raw)) throw new Error(`${where}: not an object`);
  if (typeof raw.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw.id))
    throw new Error(`${where}: "id" must be kebab-case`);
  for (const key of ['change', 'title', 'description'] as const)
    if (!line(raw[key])) throw new Error(`${where}: "${key}" must be one line`);
  const places = Array.isArray(raw.places) ? raw.places : [];
  if (!places.length || !places.every(record)) throw new Error(`${where}: "places" must list at least the overview`);
  if (places.filter((place) => place.place === 'overview').length !== 1 || places[0].place !== 'overview')
    throw new Error(`${where}: the first place, and only it, is the overview`);
  const hints = new Set<string>();
  for (const [index, place] of places.entries()) {
    const at = `${where}: place ${index + 1}`;
    if (place.place !== 'overview' && place.place !== 'topic')
      throw new Error(`${at}: "place" must be overview or topic`);
    if (!line(place.why)) throw new Error(`${at}: a one-line "why"`);
    if (place.place === 'topic') {
      if (!line(place.hint) || hints.has(place.hint)) throw new Error(`${at}: a topic has a unique one-line "hint"`);
      hints.add(place.hint);
      if (!words(place.files) || !place.files.length) throw new Error(`${at}: a topic lists its "files"`);
    } else if (place.files !== undefined || place.hint !== undefined)
      throw new Error(`${at}: the overview has no "files" or "hint"`);
    if (place.alsoAcceptable !== undefined && !kinds(place.alsoAcceptable))
      throw new Error(`${at}: "alsoAcceptable" must list kinds`);
    if (place.diagrams === 'none') continue;
    if (!Array.isArray(place.diagrams) || !place.diagrams.length)
      throw new Error(`${at}: "diagrams" must be "none" or a list`);
    // At most one diagram per kind per place, and two per place (design §8.1).
    if (place.diagrams.length > 2) throw new Error(`${at}: at most two diagrams`);
    const placeKinds = place.diagrams.map((diagram) => validateDiagram(diagram, place, at));
    if (new Set(placeKinds).size < placeKinds.length) throw new Error(`${at}: one diagram per kind`);
  }
  return raw as unknown as Omit<Scenario, 'diffPath' | 'diff'>;
}

/** Reads every scenario in the folder, sorted by id. A scenario's diff must sit beside it as `<id>.diff`. */
export function loadScenarios(dir = SCENARIO_DIR): Scenario[] {
  const ids = new Set<string>();
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      const labels = validateScenario(JSON.parse(fs.readFileSync(file, 'utf8')), file);
      if (`${labels.id}.json` !== name) throw new Error(`${file}: the file is named after its id`);
      if (ids.has(labels.id)) throw new Error(`${file}: "id" is used twice`);
      ids.add(labels.id);
      const diffPath = path.join(dir, `${labels.id}.diff`);
      return { ...labels, diffPath, diff: fs.readFileSync(diffPath, 'utf8').replace(/\r\n/g, '\n') };
    });
}

/** The files a diff changes, in order. */
export function diffFiles(diff: string): string[] {
  return [...diff.matchAll(/^diff --git a\/\S+ b\/(\S+)$/gm)].map((match) => match[1]);
}
