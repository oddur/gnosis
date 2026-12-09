import { MERMAID_LIMITS, mermaidHazards, outlineFlowchart, type FlowNode, type FlowOutline } from './mermaid-diagram';

/**
 * Decision diagrams (docs/diagrams.md): a Mermaid `flowchart TD` of an ordered chain of checks. Each check is a diamond
 * with a "yes" edge to the next check (the last one's to the success action) and a "no" edge to the outcome the code
 * returns there (a status, an error variant, a return). Optional notes (`>text]`, attached with a dotted `-.-` line)
 * name a side effect that matters. The structure and the order are checked here, without a model: a diagram whose
 * checks are not linked to the code the writer read, or are drawn out of the code's order, is never shown. Pure.
 */

/** Hard limits. The prompt states them; validation enforces them. */
export const DECISION_LIMITS = {
  /** Diamonds: the prompt asks for 3–10; two is the least that is still a chain. */
  decisions: 10,
  minDecisions: 2,
  /** Words in a diamond's condition. */
  conditionWords: 5,
  notes: 3,
  /** Every node: checks, outcomes, the success action, an entry and notes. */
  nodes: 26,
} as const;

export interface DecisionCheck {
  id: string;
  /** The condition, as drawn. */
  label: string;
  /** The node its "no" edge leads to. */
  refusal?: string;
}

/** A decision diagram read from its flowchart: the checks in yes-path order and the nodes around them. */
export interface DecisionOutline {
  /** An optional entry node (the handler or function) before the first check. */
  entry?: FlowNode;
  /** The checks along the yes-path, first to last. */
  checks: DecisionCheck[];
  /** Where the last "yes" leads. */
  success?: FlowNode;
  /** The outcomes "no" edges lead to, in the order their checks run. */
  refusals: FlowNode[];
  notes: FlowNode[];
}

const isDiamond = (node: FlowNode) => node.shape?.[0] === '{' && node.shape[1] === '}';
const isNote = (node: FlowNode) => node.shape?.[0] === '>';
const branch = (label: string | undefined): 'yes' | 'no' | undefined => {
  const value = (label ?? '').trim().toLowerCase();
  return value === 'yes' ? 'yes' : value === 'no' ? 'no' : undefined;
};
const words = (text: string) => text.replace(/\?\s*$/, '').split(/\s+/).filter(Boolean).length;
const one = (label: string) => label.replace(/\n/g, ' ');

/**
 * The flowchart as a decision chain, and every structural problem, worded for a fix call. Fail closed: anything that
 * is not one chain of yes/no checks with outcomes is an issue.
 */
export function readDecision(outline: FlowOutline): { decision: DecisionOutline; issues: string[] } {
  const issues: string[] = [];
  const nodes = new Map(outline.nodes.map((node) => [node.id, node]));
  const diamonds = outline.nodes.filter(isDiamond);
  const notes = outline.nodes.filter(isNote);
  const noteIds = new Set(notes.map((node) => node.id));
  const decision: DecisionOutline = { checks: [], refusals: [], notes };
  if (outline.subgraphs.length) issues.push('A decision diagram has no subgraphs: draw the checks as one chain.');
  if (diamonds.length < DECISION_LIMITS.minDecisions)
    issues.push(`A decision diagram needs at least ${DECISION_LIMITS.minDecisions} checks as diamonds ({condition?}).`);
  if (diamonds.length > DECISION_LIMITS.decisions)
    issues.push(
      `Too many checks (${diamonds.length}, limit ${DECISION_LIMITS.decisions}). Group related checks into one diamond, or draw the first ${DECISION_LIMITS.decisions} and say so in the title.`
    );
  if (notes.length > DECISION_LIMITS.notes) issues.push(`Too many notes (${notes.length}, limit ${DECISION_LIMITS.notes}).`);
  if (outline.nodes.length > DECISION_LIMITS.nodes) issues.push(`Too many nodes (${outline.nodes.length}, limit ${DECISION_LIMITS.nodes}).`);
  for (const node of diamonds)
    if (words(one(node.label)) > DECISION_LIMITS.conditionWords)
      issues.push(`Condition "${one(node.label).slice(0, 60)}" is longer than ${DECISION_LIMITS.conditionWords} words: use the code's names.`);

  // Notes hang off a check or an outcome by a dotted line; every other edge is part of the flow.
  for (const edge of outline.edges) {
    const touchesNote = noteIds.has(edge.from) || noteIds.has(edge.to);
    if (touchesNote && (!edge.dashed || edge.label))
      issues.push(`Attach note ${noteIds.has(edge.from) ? edge.from : edge.to} with an unlabelled dotted line (-.-), not an arrow.`);
    if (!touchesNote && edge.dashed) issues.push(`Edge ${edge.from} → ${edge.to} is dotted: dotted lines only attach notes.`);
  }
  const flow = outline.edges.filter((edge) => !noteIds.has(edge.from) && !noteIds.has(edge.to) && !edge.dashed);

  const yesOf = new Map<string, string>();
  const noOf = new Map<string, string>();
  for (const node of diamonds) {
    const out = flow.filter((edge) => edge.from === node.id);
    const yes = out.filter((edge) => branch(edge.label) === 'yes');
    const no = out.filter((edge) => branch(edge.label) === 'no');
    if (yes.length !== 1 || no.length !== 1 || out.length !== 2) {
      issues.push(`Check ${node.id} ("${one(node.label)}") needs exactly two edges: one labelled "yes" to the next check and one labelled "no" to its outcome.`);
      continue;
    }
    yesOf.set(node.id, yes[0].to);
    noOf.set(node.id, no[0].to);
  }

  // Refusals: what "no" leads to. Never a check (the chain continues on "yes"), never reached any other way.
  const refusalIds = new Set<string>();
  for (const [from, to] of noOf) {
    const target = nodes.get(to);
    if (!target) continue;
    if (isDiamond(target)) {
      issues.push(`The "no" edge of ${from} leads to another check (${to}). Phrase each condition so that "yes" continues the chain and "no" leads to the outcome the code returns.`);
      continue;
    }
    refusalIds.add(to);
  }
  for (const id of refusalIds) {
    const reached = flow.filter((edge) => edge.to === id);
    if (reached.some((edge) => branch(edge.label) !== 'no' || !nodes.get(edge.from) || !isDiamond(nodes.get(edge.from) as FlowNode)))
      issues.push(`Outcome ${id} ("${one(nodes.get(id)?.label ?? id)}") must be reached only by "no" edges from checks.`);
    if (flow.some((edge) => edge.from === id)) issues.push(`Outcome ${id} ends the flow: it has no outgoing edges.`);
  }

  // The chain: one first check, then "yes" from check to check, ending at the success action.
  const yesTargets = new Set(yesOf.values());
  const starts = diamonds.filter((node) => !yesTargets.has(node.id));
  if (diamonds.length && starts.length !== 1)
    issues.push(`The checks must form one chain joined by "yes" edges, with one first check (found ${starts.length}).`);
  const seen = new Set<string>();
  for (let at = starts.length === 1 ? starts[0] : undefined; at; ) {
    if (seen.has(at.id)) {
      issues.push(`The "yes" edges loop back to ${at.id}: a decision chain runs one way.`);
      break;
    }
    seen.add(at.id);
    const refusal = noOf.get(at.id);
    decision.checks.push({ id: at.id, label: at.label, ...(refusal ? { refusal } : {}) });
    const next = yesOf.get(at.id);
    const target = next === undefined ? undefined : nodes.get(next);
    if (!target) break;
    if (isDiamond(target)) {
      at = target;
      continue;
    }
    if (refusalIds.has(target.id)) issues.push(`The last "yes" leads to ${target.id}, which is also an outcome of "no": draw the success action as its own node.`);
    decision.success = target;
    break;
  }
  if (seen.size && seen.size < diamonds.length)
    issues.push(`Every check must be on the "yes" path from the first check; ${diamonds.filter((node) => !seen.has(node.id)).map((node) => node.id).join(', ')} is not.`);
  if (decision.checks.length && !decision.success && !issues.some((issue) => issue.includes('loop')))
    issues.push('The last check\'s "yes" edge must lead to the success action.');
  decision.refusals = decision.checks.flatMap((check) => {
    const node = check.refusal ? nodes.get(check.refusal) : undefined;
    return node && refusalIds.has(node.id) ? [node] : [];
  }).filter((node, index, all) => all.indexOf(node) === index);

  // Anything else is at most one entry node with one plain edge into the first check.
  const known = new Set([...diamonds.map((node) => node.id), ...refusalIds, ...noteIds, ...(decision.success ? [decision.success.id] : [])]);
  const others = outline.nodes.filter((node) => !known.has(node.id));
  const first = decision.checks.at(0)?.id;
  for (const node of others) {
    const out = flow.filter((edge) => edge.from === node.id);
    const into = flow.filter((edge) => edge.to === node.id);
    if (!decision.entry && first && !into.length && out.length === 1 && out[0].to === first && !out[0].label) decision.entry = node;
    else issues.push(`Node ${node.id} ("${one(node.label)}") is not a check, an outcome, the success action, the entry or a note.`);
  }
  if (first && flow.some((edge) => edge.to === first && edge.from !== decision.entry?.id))
    issues.push(`Only the entry node may lead into the first check ${first}.`);
  if (decision.success && flow.some((edge) => edge.from === decision.success?.id))
    issues.push(`The success action ${decision.success.id} ends the flow: it has no outgoing edges.`);
  return { decision, issues: [...new Set(issues)] };
}

/** The free checks for a kept decision source: header, size, labels and structure. Mermaid's parser runs separately. */
export function lintDecision(source: string): { outline: FlowOutline; decision: DecisionOutline; issues: string[] } {
  const issues: string[] = [];
  const first = source.split('\n').find((line) => line.trim())?.trim() ?? '';
  if (!/^(?:flowchart|graph)\s+(?:TD|TB)\b/.test(first)) issues.push('A decision diagram must start with "flowchart TD".');
  if (source.length > MERMAID_LIMITS.source) issues.push(`Source too long (${source.length} characters, limit ${MERMAID_LIMITS.source}).`);
  issues.push(...mermaidHazards(source));
  const outline = outlineFlowchart(source);
  for (const node of outline.nodes) {
    if (node.label.length > MERMAID_LIMITS.label) issues.push(`Node label too long: "${node.label.slice(0, 50)}…".`);
    for (const line of node.label.split('\n'))
      if (line.length > MERMAID_LIMITS.labelLine) issues.push(`Node label line too long: "${line.slice(0, 50)}".`);
  }
  const read = readDecision(outline);
  return { outline, decision: read.decision, issues: [...new Set([...issues, ...read.issues])] };
}

/** Within the decision limits: checks, nodes, no subgraphs. */
export function decisionWithinLimits(outline: FlowOutline): boolean {
  const diamonds = outline.nodes.filter(isDiamond).length;
  return (
    diamonds >= DECISION_LIMITS.minDecisions &&
    diamonds <= DECISION_LIMITS.decisions &&
    outline.nodes.length <= DECISION_LIMITS.nodes &&
    !outline.subgraphs.length
  );
}

// ── Links and order ───────────────────────────────────────────────────────────────────────────────────────────────

export interface DecisionLink {
  node: string;
  filePath: string;
  startLine: number;
}

/**
 * The new-side lines the diagram's writer was given, by file: from the context's hunks (`@@ … +c,d @@` and their
 * lines), numbered source (`12: code`) and whole files under `<file_contents_after>` or `<neighbor_files>`. Old-side
 * source (`<file_contents_before>`) and removed lines are not new-side lines. Lenient where the context is loose: a
 * blank line inside a hunk counts as context.
 */
export function contextNewSideLines(context: string): Map<string, Set<number>> {
  const lines = new Map<string, Set<number>>();
  const add = (file: string | undefined, line: number) => {
    if (!file || !Number.isSafeInteger(line) || line < 1) return;
    let set = lines.get(file);
    if (!set) lines.set(file, (set = new Set()));
    set.add(line);
  };
  let before = false;
  let file: string | undefined;
  let hunkLine: number | undefined;
  let inFile: { path: string; plain: string[]; numbered: number[] } | undefined;
  for (const row of context.split('\n')) {
    const trimmed = row.trim();
    if (/^<file_contents_before>/.test(trimmed)) before = true;
    if (/^<\/file_contents_before>/.test(trimmed)) {
      before = false;
      continue;
    }
    if (before) continue;
    const open = /^<file path="([^"]+)">$/.exec(trimmed);
    if (open) {
      inFile = { path: open[1], plain: [], numbered: [] };
      hunkLine = undefined;
      continue;
    }
    if (inFile) {
      if (trimmed === '</file>') {
        // Numbered excerpts or definitions say their lines; a file sent whole is numbered from 1.
        if (inFile.numbered.length) for (const line of inFile.numbered) add(inFile.path, line);
        else inFile.plain.forEach((_, index) => add(inFile?.path, index + 1));
        inFile = undefined;
        continue;
      }
      const numbered = /^(\d+): /.exec(row);
      if (numbered) inFile.numbered.push(Number(numbered[1]));
      inFile.plain.push(row);
      continue;
    }
    // A hunk's file: `--- path (status) [id]` or `--- path [id] …`. A removed line ("--- x") has no [id].
    const header = /^--- (\S+)(?: \([^)]*\))? \[[^\]]+\]/.exec(row);
    if (header) {
      file = header[1];
      hunkLine = undefined;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      hunkLine = Number(hunk[1]);
      continue;
    }
    if (hunkLine === undefined) continue;
    if (row.startsWith('-')) continue;
    if (row.startsWith('\\')) continue;
    if (row.startsWith('+') || row.startsWith(' ') || row === '') {
      add(file, hunkLine);
      hunkLine++;
      continue;
    }
    hunkLine = undefined;
  }
  return lines;
}

export interface DecisionLinkContext {
  /** The new-side lines the writer read (contextNewSideLines). */
  lines: ReadonlyMap<string, ReadonlySet<number>>;
  /**
   * The definition a line sits in (the explanation's outlines), as a key; undefined when unknown. Checks in the same
   * file and definition must run top to bottom; without outlines, the same file is the scope.
   */
  definitionOf?: (link: { filePath: string; startLine: number }) => string | undefined;
}

/**
 * The deterministic link and order check. Every check links to a line the writer was given; every link of an
 * outcome or the success action does too; checks in the same scope (file and definition) are drawn in the order of
 * their lines along the yes-path. Each problem is worded for a fix call.
 */
export function decisionLinkIssues(decision: DecisionOutline, links: readonly DecisionLink[], context: DecisionLinkContext): string[] {
  const issues: string[] = [];
  const linkOf = new Map(links.map((link) => [link.node, link]));
  const given = (link: DecisionLink) => !!context.lines.get(link.filePath)?.has(link.startLine);
  for (const check of decision.checks) {
    const link = linkOf.get(check.id);
    if (!link) issues.push(`Check ${check.id} ("${one(check.label)}") has no link: add one to the line of the code that makes this check.`);
    else if (!given(link))
      issues.push(`Check ${check.id} links to ${link.filePath}:${link.startLine}, which is not a line of the code you were given. Link it to the line that makes the check.`);
  }
  for (const node of [...decision.refusals, ...(decision.success ? [decision.success] : [])]) {
    const link = linkOf.get(node.id);
    if (link && !given(link))
      issues.push(`Outcome ${node.id} links to ${link.filePath}:${link.startLine}, which is not a line of the code you were given.`);
  }
  // Order: within one scope, each check's line is at or after the previous one's.
  const last = new Map<string, { id: string; line: number }>();
  for (const check of decision.checks) {
    const link = linkOf.get(check.id);
    if (!link || !given(link)) continue;
    const scope = `${link.filePath}\u0000${context.definitionOf?.(link) ?? ''}`;
    const previous = last.get(scope);
    if (previous && link.startLine < previous.line)
      issues.push(
        `Checks ${previous.id} (line ${previous.line}) and ${check.id} (line ${link.startLine}) are in the same function, but drawn out of the code's order. Draw the checks in the order the code makes them.`
      );
    last.set(scope, { id: check.id, line: link.startLine });
  }
  return issues;
}

/** The diagram as text: each check in order with its outcome, then the success action and the notes. */
export function decisionOutlineText(decision: DecisionOutline, outline: FlowOutline): string {
  const label = new Map(outline.nodes.map((node) => [node.id, one(node.label)]));
  const lines = [`Checks in order${decision.entry ? ` in ${one(decision.entry.label)}` : ''}:`];
  decision.checks.forEach((check, index) =>
    lines.push(`${index + 1}. ${one(check.label)} If not: ${check.refusal ? (label.get(check.refusal) ?? check.refusal) : 'not shown'}.`)
  );
  if (decision.success) lines.push(`All pass: ${one(decision.success.label)}.`);
  for (const note of decision.notes) {
    const edge = outline.edges.find((e) => e.from === note.id || e.to === note.id);
    const at = edge ? (edge.from === note.id ? edge.to : edge.from) : undefined;
    lines.push(`Note${at ? ` at ${label.get(at) ?? at}` : ''}: ${one(note.label)}.`);
  }
  return lines.join('\n');
}

/**
 * The innermost definition a new-side line sits in, from the explanation's outlines (lib/explanation-outlines.ts), as
 * "start-end"; undefined when the file has no outline or the line is outside every definition.
 */
export function definitionKey(
  outlines: ReadonlyMap<string, { after?: { definitions: readonly { start: number; end: number }[] } }>,
  link: { filePath: string; startLine: number }
): string | undefined {
  let best: { start: number; end: number } | undefined;
  for (const definition of outlines.get(link.filePath)?.after?.definitions ?? [])
    if (definition.start <= link.startLine && definition.end >= link.startLine && (!best || definition.end - definition.start < best.end - best.start))
      best = definition;
  return best ? `${best.start}-${best.end}` : undefined;
}
