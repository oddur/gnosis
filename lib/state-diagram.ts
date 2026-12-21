import { DIAGRAM_ROLES, MERMAID_LIMITS, labelText, mermaidHazards, type DiagramRole } from './mermaid-diagram';
import { mentions, windowText, type ContextSource, type DefinitionsIn } from './diagram-context-source';

/**
 * State diagrams (docs/diagrams.md): a Mermaid `stateDiagram-v2` of one entity's lifecycle. States are named as the
 * code names them (enum variants, status strings), and each transition carries its trigger as a code name. What the
 * PR adds, changes or removes is marked: states with the role classes (`class Refunded added`, or `:::added` on a
 * transition's end), transitions with a tag at the end of the trigger (`refund() [new]`). Every state and transition
 * links to the line that defines or makes it, and the deterministic check here (`stateLinkIssues`) fails closed: a
 * diagram whose states are not in the code, or whose transitions point at lines that never set their target, is never
 * shown. Pure.
 */

export const STATE_LIMITS = {
  /** States, start and end markers aside: the prompt asks for at most about ten. */
  states: 10,
  minStates: 2,
  transitions: 16,
  /** Words in a trigger, its tag and its guard aside. */
  triggerWords: 5,
  /** Characters in a trigger with its guard. */
  triggerChars: 72,
  /** An entity starts in one state. */
  starts: 1,
  ends: 3,
} as const;

/** The start and end marker. */
export const STATE_MARKER = '[*]';

export type ChangeTag = 'added' | 'changed' | 'removed';

export interface StateNode {
  id: string;
  /** The name shown: `state "in_progress" as InProgress` shows "in_progress"; otherwise the id. */
  label: string;
  role?: DiagramRole;
}

export interface StateTransition {
  /** A state id, or `[*]` for the start marker. */
  from: string;
  /** A state id, or `[*]` for the end marker. */
  to: string;
  /** The trigger, without its tag. */
  trigger?: string;
  role?: ChangeTag;
}

export interface StateOutline {
  kind: 'state';
  direction: string;
  states: StateNode[];
  transitions: StateTransition[];
  notes: string[];
  /** Composite states (`state X {`), choice, fork and join states, descriptions and `--` regions: not allowed. */
  composites: string[];
  pseudo: string[];
  descriptions: string[];
  concurrent: boolean;
}

const isRole = (value: string): value is DiagramRole => (DIAGRAM_ROLES as readonly string[]).includes(value);
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** A trailing `[new]`, `[added]`, `[changed]` or `[removed]` tag: the change mark of a transition or a class member. */
export const CHANGE_TAG = /\s*\[(new|added|changed|removed)\]\s*$/i;

/** Text and its change tag: "refund() [new]" → { text: "refund()", role: "added" }. */
export function readChangeTag(raw: string): { text: string; role?: ChangeTag } {
  const match = CHANGE_TAG.exec(raw);
  if (!match) return { text: raw.trim() };
  const tag = match[1].toLowerCase();
  return { text: raw.slice(0, match.index).trim(), role: tag === 'new' || tag === 'added' ? 'added' : (tag as ChangeTag) };
}

const END = String.raw`(\[\*\]|[A-Za-z_][\w]*)(?::::([\w-]+))?`;
const TRANSITION = new RegExp(String.raw`^${END}\s*-->\s*${END}\s*(?::\s*(.*))?$`);

/** The transition's key in `links`: its ends as written, "Pending->Paid", "[*]->Pending" or "Paid->[*]". */
export const transitionKey = (transition: Pick<StateTransition, 'from' | 'to'>) => `${transition.from}->${transition.to}`;

/** A `stateDiagram-v2` read for the checks. Lenient: what it cannot read is left to Mermaid's parser. */
export function outlineState(source: string): StateOutline {
  const states = new Map<string, StateNode>();
  const outline: StateOutline = { kind: 'state', direction: 'TB', states: [], transitions: [], notes: [], composites: [], pseudo: [], descriptions: [], concurrent: false };
  const state = (id: string, role?: string) => {
    if (id === STATE_MARKER) return;
    let node = states.get(id);
    if (!node) states.set(id, (node = { id, label: id }));
    if (role && isRole(role)) node.role = role;
  };
  let inNote = false;
  for (const raw of source.split('\n')) {
    const line = raw.trim().replace(/;\s*$/, '');
    if (!line || line.startsWith('%%')) continue;
    if (inNote) {
      if (/^end\s+note$/i.test(line)) inNote = false;
      else outline.notes.push(labelText(line));
      continue;
    }
    if (/^stateDiagram(?:-v2)?\b/.test(line)) continue;
    const direction = /^direction\s+(TB|TD|BT|LR|RL)$/i.exec(line);
    if (direction) {
      outline.direction = direction[1].toUpperCase();
      continue;
    }
    if (/^(?:classDef|style|linkStyle|click|accTitle|accDescr)\b/.test(line)) continue;
    const classLine = /^class\s+([\w,\s]+?)\s+([\w-]+)$/.exec(line);
    if (classLine) {
      for (const id of classLine[1].split(',').map((s) => s.trim()).filter(Boolean)) state(id, classLine[2]);
      continue;
    }
    const note = /^note\s+(?:left|right)\s+of\s+[\w]+\s*(?::\s*(.*))?$/i.exec(line);
    if (note) {
      if (note[1] === undefined) inNote = true;
      else outline.notes.push(labelText(note[1]));
      continue;
    }
    const named = /^state\s+"([^"]*)"\s+as\s+([A-Za-z_]\w*)(?::::([\w-]+))?\s*(\{)?$/.exec(line);
    if (named) {
      state(named[2], named[3]);
      const node = states.get(named[2]);
      if (node) node.label = labelText(named[1]) || named[2];
      if (named[4]) outline.composites.push(named[2]);
      continue;
    }
    const declared = /^state\s+([A-Za-z_]\w*)(?::::([\w-]+))?\s*(<<\s*(\w+)\s*>>)?\s*(\{)?$/.exec(line);
    if (declared) {
      if (declared[3]) outline.pseudo.push(`${declared[1]} <<${declared[4]}>>`);
      else state(declared[1], declared[2]);
      if (declared[5]) outline.composites.push(declared[1]);
      continue;
    }
    if (line === '}') continue;
    if (line === '--') {
      outline.concurrent = true;
      continue;
    }
    const transition = TRANSITION.exec(line);
    if (transition) {
      const [, from, fromRole, to, toRole, label] = transition;
      state(from, fromRole);
      state(to, toRole);
      const tagged = readChangeTag(labelText(label ?? ''));
      outline.transitions.push({ from, to, ...(tagged.text ? { trigger: tagged.text } : {}), ...(tagged.role ? { role: tagged.role } : {}) });
      continue;
    }
    const description = /^([A-Za-z_]\w*)\s*:\s*(.*)$/.exec(line);
    if (description) {
      state(description[1]);
      outline.descriptions.push(description[1]);
      continue;
    }
    const bare = /^([A-Za-z_]\w*)(?::::([\w-]+))?$/.exec(line);
    if (bare) state(bare[1], bare[2]);
  }
  outline.states = [...states.values()];
  return outline;
}

/** The free checks for a kept state source: header, size, names, triggers, marks. Mermaid's parser runs separately. */
export function lintState(source: string): { outline: StateOutline; issues: string[] } {
  const issues: string[] = [];
  const first = source.split('\n').find((line) => line.trim() && !line.trim().startsWith('%%'))?.trim() ?? '';
  if (!/^stateDiagram-v2\b/.test(first)) issues.push('A state diagram must start with "stateDiagram-v2".');
  if (source.length > MERMAID_LIMITS.source) issues.push(`Source too long (${source.length} characters, limit ${MERMAID_LIMITS.source}).`);
  issues.push(...mermaidHazards(source));
  const outline = outlineState(source);
  if (outline.states.length < STATE_LIMITS.minStates) issues.push(`A state diagram needs at least ${STATE_LIMITS.minStates} states.`);
  if (outline.states.length > STATE_LIMITS.states)
    issues.push(`Too many states (${outline.states.length}, limit ${STATE_LIMITS.states}). Keep the states the takeaway needs, and say which are left out in the title.`);
  if (outline.transitions.length > STATE_LIMITS.transitions)
    issues.push(`Too many transitions (${outline.transitions.length}, limit ${STATE_LIMITS.transitions}).`);
  if (outline.composites.length) issues.push(`No composite states (${outline.composites.join(', ')}): draw one level of states.`);
  if (outline.pseudo.length) issues.push(`No choice, fork or join states (${outline.pseudo.join(', ')}): put the condition in the trigger.`);
  if (outline.concurrent) issues.push('No concurrent regions ("--"): draw one lifecycle.');
  if (outline.descriptions.length)
    issues.push(`No state descriptions (${outline.descriptions.join(', ')} : …): name a state as the code does, with state "name" as Id when the name is not a valid id.`);
  if (outline.notes.length) issues.push('No notes: put what matters in the triggers and the takeaway.');
  for (const node of outline.states)
    if (node.label.length > MERMAID_LIMITS.labelLine) issues.push(`State name too long: "${node.label.slice(0, 50)}".`);
  const starts = new Set(outline.transitions.filter((t) => t.from === STATE_MARKER).map((t) => t.to));
  const ends = new Set(outline.transitions.filter((t) => t.to === STATE_MARKER).map((t) => t.from));
  if (starts.size > STATE_LIMITS.starts) issues.push(`Draw at most one start ([*] --> State): found ${starts.size}. The entity starts in one state.`);
  if (ends.size > STATE_LIMITS.ends) issues.push(`Draw at most ${STATE_LIMITS.ends} end markers (State --> [*]), only for states the code never leaves.`);
  if (outline.transitions.some((t) => t.from === STATE_MARKER && t.to === STATE_MARKER)) issues.push('A transition from [*] to [*] says nothing: remove it.');
  const pairs = new Map<string, number>();
  for (const transition of outline.transitions) {
    const key = transitionKey(transition);
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
    const marker = transition.from === STATE_MARKER || transition.to === STATE_MARKER;
    if (!marker && !transition.trigger)
      issues.push(`Transition ${transition.from} --> ${transition.to} has no trigger: label it with the code name that makes it (a function, event or condition).`);
    // A guard in brackets ("handler throws [attempt < MAX_ATTEMPTS]") does not count toward the trigger's words.
    const said = transition.trigger?.replace(/\[[^\]]*\]/g, ' ').trim();
    if (transition.trigger && said !== undefined && words(said) > STATE_LIMITS.triggerWords)
      issues.push(`Trigger "${transition.trigger.slice(0, 60)}" is longer than ${STATE_LIMITS.triggerWords} words: use the code's name for it.`);
    else if (transition.trigger && transition.trigger.length > STATE_LIMITS.triggerChars)
      issues.push(`Trigger "${transition.trigger.slice(0, 60)}" is longer than ${STATE_LIMITS.triggerChars} characters with its guard: use the code's name for it and a shorter guard.`);
  }
  for (const [key, count] of pairs)
    if (count > 1) issues.push(`Transition ${key.replace('->', ' --> ')} is drawn ${count} times: draw it once, with its triggers joined ("a or b").`);
  if (!outline.states.some((node) => node.role && node.role !== 'context' && node.role !== 'external') && !outline.transitions.some((t) => t.role))
    issues.push('Mark what the PR adds, changes or removes: "class State added" (or changed, removed) for a state, and [new], [changed] or [removed] at the end of a trigger.');
  issues.push(...reachabilityIssues(outline));
  return { outline, issues: [...new Set(issues)] };
}

/**
 * The new code's lifecycle, without what the PR removes: every state it still has must be reachable. A state whose
 * only ways in are removed transitions looks unreachable; with a start marker, every state that is not removed must be
 * reachable from it through transitions that are not removed (a transition into or out of a removed state is removed).
 */
export function reachabilityIssues(outline: StateOutline): string[] {
  const removed = new Set(outline.states.filter((node) => node.role === 'removed').map((node) => node.id));
  const live = outline.transitions.filter((t) => t.role !== 'removed' && !removed.has(t.from) && !removed.has(t.to));
  const issues: string[] = [];
  for (const node of outline.states) {
    if (removed.has(node.id)) continue;
    const into = outline.transitions.filter((t) => t.to === node.id);
    if (into.length && !live.some((t) => t.to === node.id))
      issues.push(`State ${node.id} is entered only by removed transitions, so the new code never reaches it. Draw the transition the new code uses to reach it, or mark the state removed.`);
  }
  if (!live.some((t) => t.from === STATE_MARKER)) return issues;
  const reached = new Set<string>([STATE_MARKER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of live)
      if (reached.has(t.from) && !reached.has(t.to)) {
        reached.add(t.to);
        grew = true;
      }
  }
  const unreached = outline.states.filter((node) => !removed.has(node.id) && !reached.has(node.id)).map((node) => node.id);
  if (unreached.length)
    issues.push(`${unreached.join(', ')} cannot be reached from the start marker through transitions that are not removed. Draw how the new code reaches ${unreached.length > 1 ? 'them' : 'it'}.`);
  return issues;
}

/** Within the state limits: states and transitions. */
export const stateWithinLimits = (outline: StateOutline) =>
  outline.states.length >= STATE_LIMITS.minStates && outline.states.length <= STATE_LIMITS.states && outline.transitions.length <= STATE_LIMITS.transitions;

// ── Links ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DiagramNodeLink {
  node: string;
  filePath: string;
  startLine: number;
}

export interface StateLinkContext {
  source: ContextSource;
  /** The explanation's outlines (tree-sitter), to find the functions that set a state; regexes otherwise. */
  definitionsIn?: DefinitionsIn;
}

/** How far a transition's line may be from the line that names its target state or calls its setter. */
export const TRANSITION_RADIUS = 2;
/** A definition read without outlines runs at most this many lines. */
const BODY_LINES = 30;

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'match', 'with', 'elif', 'else', 'new', 'await', 'typeof']);
const DEFINITION = new RegExp(
  [
    String.raw`(?:\bfunction\s*\*?\s*|\bdef\s+|\bfn\s+|\bfunc\s+(?:\([^)]*\)\s*)?)([A-Za-z_$][\w$]*)`,
    String.raw`^\s*(?:(?:export|public|private|protected|internal|static|async|override|readonly|const|let|var|pub(?:\([^)]*\))?)\s+)*([A-Za-z_$][\w$]*)\s*(?:=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>)|\([^)]*\)\s*(?::\s*[^{=;]+)?\{)`,
  ].join('|')
);

/** The name a line defines, when it starts a function or method; undefined otherwise. */
export function definedName(line: string): string | undefined {
  const match = DEFINITION.exec(line);
  const name = match?.[1] ?? match?.[2];
  return name && !KEYWORDS.has(name) ? name : undefined;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const calls = (text: string, name: string) => new RegExp(String.raw`(?:^|[^\w$])${escapeRegExp(name)}\s*\(`).test(text);

/**
 * A line that declares a state rather than setting one: an enum header or variant (`Pending = 'pending',`,
 * `Shipped,`, `Failed(String),`), a type union (`type S = 'idle' | 'open'`, `| 'open'`) or a bare literal in a list.
 */
const DECLARATION_LINE =
  /^\s*(?:export\s+)?(?:(?:const\s+)?enum|type|union)\b|^\s*[A-Za-z_]\w*\s*(?:=\s*(?:'[^']*'|"[^"]*"|-?\d+)|\([^)]*\)|\{[^}]*\})?\s*,?\s*$|^\s*\|?\s*(?:'[^']*'|"[^"]*")\s*(?:\||,|;)?\s*$/;
/** A line that only compares (`status === Paid`, `case Paid:`, `if s != Open`): it reads a state, never sets it. */
const comparesOnly = (line: string) =>
  (/[!=]==?|\bcase\b|\bmatches!|\bis\s/.test(line) || /^\s*(?:if|elif|else if|while)\b/.test(line)) &&
  !/(?<![=!<>:])=(?![=>])/.test(line.replace(/[!=]==?|[<>]=/g, ''));
/** The lines of a text that can set a state: not declarations, not comparisons alone. */
const settingText = (text: string) =>
  text
    .split('\n')
    .filter((line) => !DECLARATION_LINE.test(line) && !comparesOnly(line))
    .join('\n');

/**
 * The functions that set a state: a function or method whose body, as given, names the state on a line that is neither
 * a declaration nor a comparison alone (a predicate such as isShipped() is not a setter). Bodies come from the
 * explanation's outlines where it has them, and otherwise from the given lines after a definition, up to the next
 * definition or BODY_LINES.
 */
export function stateSetters(name: string, context: StateLinkContext): Set<string> {
  const setters = new Set<string>();
  for (const [filePath, numbers] of context.source.lines) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const body = (start: number, end: number) =>
      sorted
        .filter((line) => line > start && line <= end)
        .map((line) => context.source.text(filePath, line) ?? '')
        .join('\n');
    const definitions = context.definitionsIn?.(filePath);
    if (definitions) {
      for (const definition of definitions)
        if ((definition.kind === 'function' || definition.kind === 'method') && mentions(settingText(body(definition.start - 1, definition.end)), name)) setters.add(definition.name);
      continue;
    }
    sorted.forEach((line, index) => {
      const defined = definedName(context.source.text(filePath, line) ?? '');
      if (!defined) return;
      const next = sorted.slice(index + 1).find((later) => definedName(context.source.text(filePath, later) ?? ''));
      if (mentions(settingText(body(line - 1, Math.min(next === undefined ? Infinity : next - 1, line + BODY_LINES))), name)) setters.add(defined);
    });
  }
  return setters;
}

/**
 * The given text of the function or method a line sits in: the innermost one in the explanation's outlines, or the
 * given lines from the nearest definition above it (within BODY_LINES) to the next one. Empty when there is none.
 */
export function enclosingText(context: StateLinkContext, filePath: string, line: number): string {
  const numbers = [...(context.source.lines.get(filePath) ?? [])].sort((a, b) => a - b);
  const text = (start: number, end: number) =>
    numbers
      .filter((at) => at >= start && at <= end)
      .map((at) => context.source.text(filePath, at) ?? '')
      .join('\n');
  const definitions = context.definitionsIn?.(filePath);
  if (definitions) {
    const inner = definitions
      .filter((d) => (d.kind === 'function' || d.kind === 'method') && d.start <= line && line <= d.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start))
      .at(0);
    return inner ? text(inner.start, inner.end) : '';
  }
  const start = numbers.filter((at) => at <= line && at >= line - BODY_LINES).reverse().find((at) => definedName(context.source.text(filePath, at) ?? ''));
  if (start === undefined) return '';
  const next = numbers.find((at) => at > start && definedName(context.source.text(filePath, at) ?? ''));
  return text(start, Math.min(next === undefined ? Infinity : next - 1, start + BODY_LINES));
}

/**
 * The deterministic check of a state diagram against the code its writer was given. Fail closed; each problem is
 * worded for the fix call:
 * - every state's name appears in the code given;
 * - every state links to a given new-side line that names it (where it is defined: an enum variant or a constant);
 * - every transition, the start and end markers included, links to a given new-side line, and that line or one within
 *   TRANSITION_RADIUS names the target state (for an end marker, the state that ends) or calls a function that sets it.
 *   For a start or end marker that line is never a declaration (an enum variant): a marker is drawn only where a line
 *   of code creates the entity in the state or ends it there. Any other transition also names its source state in
 *   those lines or in its function (a guard, a case).
 * Something the PR removes (a state, a transition, or a transition into or out of a removed state) is not on the new
 * side: its name must be on a removed line instead, and its link only has
 * to be a given line (where it was removed).
 */
export function stateLinkIssues(outline: StateOutline, links: readonly DiagramNodeLink[], context: StateLinkContext): string[] {
  const issues: string[] = [];
  const linkOf = new Map(links.map((link) => [link.node, link]));
  const given = (link: DiagramNodeLink) => !!context.source.lines.get(link.filePath)?.has(link.startLine);
  // The raw text, so a state named by a phrase ("payment failed") is found too (mentions).
  const all = context.source.all;
  const removedText = (filePath?: string) =>
    filePath ? (context.source.removed.get(filePath) ?? []).join('\n') : [...context.source.removed.values()].flat().join('\n');
  const label = new Map(outline.states.map((node) => [node.id, node.label]));
  const setters = new Map<string, Set<string>>();
  const settersOf = (name: string) => setters.get(name) ?? setters.set(name, stateSetters(name, context)).get(name) ?? new Set<string>();

  for (const node of outline.states) {
    const removed = node.role === 'removed';
    if (!mentions(all, node.label))
      issues.push(`State "${node.label}" is not in the code you were given: name each state as the code does (an enum variant, a status string or a constant).`);
    else if (removed && !mentions(removedText(), node.label))
      issues.push(`State "${node.label}" is marked removed, but no removed line names it.`);
    const link = linkOf.get(node.id);
    if (!link) {
      issues.push(`State ${node.id} ("${node.label}") has no link: link it to the line that defines it (the enum variant or the constant).`);
      continue;
    }
    if (!given(link)) {
      issues.push(`State ${node.id} links to ${link.filePath}:${link.startLine}, which is not a line of the code you were given.`);
      continue;
    }
    if (!removed && !mentions(windowText(context.source, link.filePath, link.startLine, TRANSITION_RADIUS), node.label))
      issues.push(`State ${node.id} links to ${link.filePath}:${link.startLine}, which does not name "${node.label}". Link it to the line that defines it.`);
  }

  for (const transition of outline.transitions) {
    const key = transitionKey(transition);
    const shown = `${transition.from} --> ${transition.to}`;
    const link = linkOf.get(key);
    if (!link) {
      issues.push(
        transition.from === STATE_MARKER || transition.to === STATE_MARKER
          ? `The ${transition.from === STATE_MARKER ? 'start' : 'end'} marker ${shown} has no link ("${key}"): link it to the line that makes the ${transition.from === STATE_MARKER ? 'initial' : 'terminal'} state, or remove the marker.`
          : `Transition ${shown} has no link ("${key}"): link it to the line that makes it (the assignment, return or emit).`
      );
      continue;
    }
    if (!given(link)) {
      issues.push(`Transition ${shown} links to ${link.filePath}:${link.startLine}, which is not a line of the code you were given.`);
      continue;
    }
    // The end marker's "target" is the state that ends.
    const targetId = transition.to === STATE_MARKER ? transition.from : transition.to;
    const target = label.get(targetId) ?? targetId;
    // A removed transition, or one into or out of a removed state, has no new-side line that shows it: the removed
    // state (or the target) must be named on a removed line, and any given line may be its link.
    const removedEnd = outline.states.find((node) => node.role === 'removed' && (node.id === transition.from || node.id === transition.to));
    if (transition.role === 'removed' || removedEnd) {
      const name = removedEnd?.label ?? target;
      if (!mentions(removedText(link.filePath), name) && !mentions(removedText(), name))
        issues.push(`Transition ${shown} is ${removedEnd ? `to or from the removed state "${name}"` : 'marked removed'}, but no removed line names "${name}".`);
      continue;
    }
    const window = windowText(context.source, link.filePath, link.startLine, TRANSITION_RADIUS);
    const marker = transition.from === STATE_MARKER || transition.to === STATE_MARKER;
    // A marker shows an initial or terminal state where the code sets or tests it, never where the state is declared.
    const names = marker
      ? window.split('\n').some((text) => !DECLARATION_LINE.test(text) && mentions(text, target))
      : mentions(window, target);
    if (!names && ![...settersOf(target)].some((setter) => calls(window, setter))) {
      issues.push(
        marker
          ? `The ${transition.from === STATE_MARKER ? 'start' : 'end'} marker ${shown} links to ${link.filePath}:${link.startLine}, but no line within ${TRANSITION_RADIUS} of it sets or handles "${target}" (a declaration does not count). Link it to the line that creates the entity in "${target}" or ends it there, or remove the marker.`
          : `Transition ${shown} links to ${link.filePath}:${link.startLine}, but that line and the ${TRANSITION_RADIUS} lines around it neither name "${target}" nor call a function that sets it. Link it to the line that moves the state to "${target}".`
      );
      continue;
    }
    if (marker) continue;
    // The transition leaves its source: the line, the lines around it or its function must name it (a guard, a case).
    const source = label.get(transition.from) ?? transition.from;
    if (!mentions(window, source) && !mentions(enclosingText(context, link.filePath, link.startLine), source))
      issues.push(
        `Transition ${shown} links to ${link.filePath}:${link.startLine}, but neither the lines around it nor its function name "${source}", the state it leaves. Link it to code that handles "${source}" (a guard, a case) and moves it to "${target}".`
      );
  }
  return issues;
}

/** The diagram as text: the states, where it starts and ends, and each transition with its trigger. */
export function stateOutlineText(outline: StateOutline): string {
  const label = new Map(outline.states.map((node) => [node.id, node.label]));
  const name = (id: string) => label.get(id) ?? id;
  const mark = (role?: string) => (role === 'added' ? ' (new)' : role === 'changed' || role === 'removed' ? ` (${role})` : '');
  const lines = [`States: ${outline.states.map((node) => `${node.label}${mark(node.role)}`).join(', ')}.`];
  const starts = outline.transitions.filter((t) => t.from === STATE_MARKER);
  if (starts.length) lines.push(`Starts at ${starts.map((t) => name(t.to)).join(', ')}.`);
  const moves = outline.transitions.filter((t) => t.from !== STATE_MARKER && t.to !== STATE_MARKER);
  if (moves.length)
    lines.push('Transitions:', ...moves.map((t) => `- ${name(t.from)} → ${name(t.to)}${t.trigger ? `: ${t.trigger}` : ''}${mark(t.role)}`));
  const ends = outline.transitions.filter((t) => t.to === STATE_MARKER);
  if (ends.length) lines.push(`Ends at ${ends.map((t) => name(t.from)).join(', ')}.`);
  return lines.join('\n');
}

/** The ids a state diagram's links may name: its states and its transitions' keys. */
export const stateLinkTargets = (outline: StateOutline) => [...outline.states.map((node) => node.id), ...outline.transitions.map(transitionKey)];
