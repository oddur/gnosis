import { MERMAID_LIMITS, mermaidHazards, outlineFlowchart, type FlowNode, type FlowOutline } from './mermaid-diagram';

/**
 * Decision diagrams (docs/diagrams.md): a Mermaid `flowchart TD` of an ordered chain of checks. Each check is a diamond
 * that asks the code's own condition, the way the code reads it. One of its two edges ("yes" or "no", whichever the
 * code exits on) leads to the outcome the code returns there (a status, an error variant, a return); the other
 * continues to the next check, and the last one's to the success action, a rounded node `S(call)`. Optional notes
 * (`>text]`, attached with a dotted `-.-` line) name a side effect that matters. The structure and the order are
 * checked here, without a model: a diagram whose checks are not linked to the code the writer read, or are drawn out
 * of the code's order, is never shown. Pure.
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
  /** The outcome node its exit edge leads to. */
  refusal?: string;
  /** Which answer exits to the outcome; the other continues the chain. */
  exit?: 'yes' | 'no';
}

/** A decision diagram read from its flowchart: the checks in chain order and the nodes around them. */
export interface DecisionOutline {
  /** An optional entry node (the handler or function) before the first check. */
  entry?: FlowNode;
  /** The checks along the chain, first to last. */
  checks: DecisionCheck[];
  /** Where the last check continues: the rounded success node. */
  success?: FlowNode;
  /** The outcomes exit edges lead to, in the order their checks run. */
  refusals: FlowNode[];
  notes: FlowNode[];
}

const isDiamond = (node: FlowNode) => node.shape?.[0] === '{' && node.shape[1] === '}';
const isNote = (node: FlowNode) => node.shape?.[0] === '>';
/** The success action is a rounded node, `S(saveScore)`: what runs after every check passes. */
const isSuccess = (node: FlowNode) => node.shape?.[0] === '(' && node.shape[1] === ')';
const branch = (label: string | undefined): 'yes' | 'no' | undefined => {
  const value = (label ?? '').trim().toLowerCase();
  return value === 'yes' ? 'yes' : value === 'no' ? 'no' : undefined;
};
const words = (text: string) => text.replace(/\?\s*$/, '').split(/\s+/).filter(Boolean).length;
const one = (label: string) => label.replace(/\n/g, ' ');

/**
 * The flowchart as a decision chain, and every structural problem, worded for a fix call. Fail closed: anything that
 * is not one chain of yes/no checks, each with one exit to an outcome, is an issue.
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
  if (outline.nodes.filter(isSuccess).length > 1) issues.push('Draw one success action as a rounded node, S(call): only it may be rounded.');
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

  // Each check: a "yes" and a "no" edge. The one into a check or the success action continues; the other exits.
  const continueOf = new Map<string, string>();
  const exitOf = new Map<string, { to: string; branch: 'yes' | 'no' }>();
  const exitEdges = new Set<string>();
  for (const node of diamonds) {
    const out = flow.filter((edge) => edge.from === node.id);
    const yes = out.filter((edge) => branch(edge.label) === 'yes');
    const no = out.filter((edge) => branch(edge.label) === 'no');
    if (yes.length !== 1 || no.length !== 1 || out.length !== 2) {
      issues.push(`Check ${node.id} ("${one(node.label)}") needs exactly two edges, labelled "yes" and "no": one to its outcome, one to the next check or the success action.`);
      continue;
    }
    const continues = (to: string) => {
      const target = nodes.get(to);
      return !!target && (isDiamond(target) || isSuccess(target));
    };
    const [onward, exit] = continues(yes[0].to) ? [yes[0], no[0]] : [no[0], yes[0]];
    if (!continues(onward.to) || continues(exit.to)) {
      issues.push(
        `Check ${node.id} ("${one(node.label)}") needs exactly one edge to its outcome and one to the next check or the success action (a rounded node, S(call)).`
      );
      continue;
    }
    continueOf.set(node.id, onward.to);
    exitOf.set(node.id, { to: exit.to, branch: branch(exit.label) as 'yes' | 'no' });
    exitEdges.add(`${node.id}\u0000${exit.to}`);
  }

  // Outcomes: what exit edges lead to, never reached any other way, ending the flow.
  const refusalIds = new Set([...exitOf.values()].map((exit) => exit.to).filter((id) => nodes.has(id)));
  for (const id of refusalIds) {
    const reached = flow.filter((edge) => edge.to === id);
    if (reached.some((edge) => !exitEdges.has(`${edge.from}\u0000${edge.to}`)))
      issues.push(`Outcome ${id} ("${one(nodes.get(id)?.label ?? id)}") must be reached only by the exit edges of checks.`);
    if (flow.some((edge) => edge.from === id)) issues.push(`Outcome ${id} ends the flow: it has no outgoing edges.`);
  }

  // The chain: one first check, then check to check by the continue edges, ending at the success action.
  const continueTargets = new Set(continueOf.values());
  const starts = diamonds.filter((node) => !continueTargets.has(node.id));
  if (diamonds.length && starts.length !== 1)
    issues.push(`The checks must form one chain, each continuing to the next, with one first check (found ${starts.length}).`);
  const seen = new Set<string>();
  let looped = false;
  for (let at = starts.length === 1 ? starts[0] : undefined; at; ) {
    if (seen.has(at.id)) {
      issues.push(`The chain loops back to ${at.id}: a decision chain runs one way.`);
      looped = true;
      break;
    }
    seen.add(at.id);
    const exit = exitOf.get(at.id);
    decision.checks.push({ id: at.id, label: at.label, ...(exit ? { refusal: exit.to, exit: exit.branch } : {}) });
    const next = continueOf.get(at.id);
    const target = next === undefined ? undefined : nodes.get(next);
    if (!target) break;
    if (isDiamond(target)) {
      at = target;
      continue;
    }
    decision.success = target;
    break;
  }
  if (seen.size && seen.size < diamonds.length)
    issues.push(`Every check must be on the chain from the first check; ${diamonds.filter((node) => !seen.has(node.id)).map((node) => node.id).join(', ')} is not.`);
  if (decision.checks.length && !decision.success && !looped)
    issues.push('The last check must continue to the success action, a rounded node S(call).');
  decision.refusals = decision.checks
    .flatMap((check) => {
      const node = check.refusal ? nodes.get(check.refusal) : undefined;
      return node && refusalIds.has(node.id) ? [node] : [];
    })
    .filter((node, index, all) => all.indexOf(node) === index);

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
    if (node.label.length > MERMAID_LIMITS.label) issues.push(`Node label too long: ${node.id} "${node.label.slice(0, 50)}…".`);
    for (const line of node.label.split('\n'))
      if (line.length > MERMAID_LIMITS.labelLine) issues.push(`Node label line too long: ${node.id} "${line.slice(0, 50)}".`);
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

/** Headings the context builder puts before numbered source in a `<file>` block (lib/context-builder.ts). */
const NUMBERED_HEADING = /^(?:Source excerpts near|Source near this section|The whole definitions around)/;
/** Tags that open or close a section of the context: a `<file>` block cut before its `</file>` ends there. */
const SECTION_TAG =
  /^<\/?(?:file_contents_before|file_contents_after|neighbor_files|diff_hunks|shown_in_other_sections|left_out_hunks|affected_symbols|truncated)\b|^<file path="/;
/** A truncation marker inside a file's content: the lines read so far count, the rest is not there. */
const TRUNCATED = /^(?:\.\.\. \[truncated after \d+ lines\]|\[Further surrounding source omitted)/;
/**
 * A hunk's file in the exact shapes the context builder writes (lib/context-builder.ts, lib/explanation-focus.ts):
 * `--- path (status) [id]` with an optional slice label, and the read-only hunks it also gives the model,
 * `--- path [id] (shown in section N)` (a slice label may sit before it) and `--- path [id]` (left out as noise).
 * Paths may hold spaces. Matched only outside hunk bodies, so a removed line is never a header.
 */
const HUNK_FILE = /^--- (.+?) \([a-z]+\) \[[^\]]+\]|^--- (.+?) \[[^\]]+\](?: .*)? \(shown in section \d+\)$|^--- (.+?) \[[^\]]+\]$/;

/**
 * One row of a diagram's context as contextNewSideLines reads it, for the checks that need the text
 * (lib/state-diagram.ts, lib/class-diagram.ts): a new-side line with its number (`added` or `context` in a hunk, `file`
 * in a `<file>` block), or a hunk's removed line, which has none.
 */
export interface ContextRow {
  filePath: string;
  line?: number;
  text: string;
  change: 'added' | 'removed' | 'context' | 'file';
}

/**
 * The new-side lines the diagram's writer was given, by file: from the context's hunks (`@@ … +c,d @@` and their
 * lines), numbered source (`12: code`) and whole files under `<file_contents_after>` or `<neighbor_files>`. Old-side
 * source (`<file_contents_before>`) and removed lines are not new-side lines. Fails closed where the context is loose:
 * an `@@` header counts only right after a hunk's `--- path (status) [id]` header (or the hunk part before it), so a
 * moved definition's patch, numbered from its own body, never counts; a blank line ends a hunk.
 */
export function contextNewSideLines(context: string, visit?: (row: ContextRow) => void): Map<string, Set<number>> {
  const lines = new Map<string, Set<number>>();
  const add = (file: string | undefined, line: number) => {
    if (!file || !Number.isSafeInteger(line) || line < 1) return;
    let set = lines.get(file);
    if (!set) lines.set(file, (set = new Set()));
    set.add(line);
  };
  let before = false;
  let file: string | undefined;
  /** After a hunk's file header, until text that is not part of its hunks. */
  let armed = false;
  let hunkLine: number | undefined;
  let inFile: { path: string; numbered?: boolean; plain: number; lines: number[]; rows: string[] } | undefined;
  /** Credits a `<file>` block's lines: its numbered lines, or each line read so far of a file sent whole. */
  const closeFile = () => {
    if (!inFile) return;
    if (inFile.numbered) for (const line of inFile.lines) add(inFile.path, line);
    else for (let line = 1; line <= inFile.plain; line++) add(inFile.path, line);
    if (visit)
      for (const [index, row] of inFile.rows.entries()) {
        const numbered = inFile.numbered ? /^(\d+): /.exec(row) : undefined;
        if (inFile.numbered && !numbered) continue;
        visit({ filePath: inFile.path, line: numbered ? Number(numbered[1]) : index + 1, text: numbered ? row.slice(numbered[0].length) : row, change: 'file' });
      }
    inFile = undefined;
  };
  for (const row of context.split('\n')) {
    const trimmed = row.trim();
    if (inFile) {
      if (trimmed === '</file>') {
        closeFile();
        continue;
      }
      if (TRUNCATED.test(trimmed)) {
        closeFile();
        continue;
      }
      if (SECTION_TAG.test(trimmed)) closeFile();
      else {
        // The block's first line decides: a builder heading or a numbered line means numbered source.
        inFile.numbered ??= NUMBERED_HEADING.test(trimmed) || /^\d+: /.test(row);
        const numbered = /^(\d+): /.exec(row);
        if (inFile.numbered && numbered) inFile.lines.push(Number(numbered[1]));
        inFile.plain++;
        inFile.rows.push(row);
        continue;
      }
    }
    if (/^<file_contents_before>/.test(trimmed)) before = true;
    if (/^<\/file_contents_before>/.test(trimmed)) {
      before = false;
      continue;
    }
    if (before) continue;
    const open = /^<file path="([^"]+)">$/.exec(trimmed);
    if (open) {
      inFile = { path: open[1], plain: 0, lines: [], rows: [] };
      hunkLine = undefined;
      armed = false;
      continue;
    }
    if (/^<truncated>/.test(trimmed)) break;
    if (hunkLine !== undefined) {
      // Inside a hunk's body: its lines, the next part of the same hunk, or the end of it.
      if (row.startsWith('-') || row.startsWith('\\')) {
        if (file && row.startsWith('-')) visit?.({ filePath: file, text: row.slice(1), change: 'removed' });
        continue;
      }
      if (row.startsWith('+') || row.startsWith(' ')) {
        add(file, hunkLine);
        if (file) visit?.({ filePath: file, line: hunkLine, text: row.slice(1), change: row.startsWith('+') ? 'added' : 'context' });
        hunkLine++;
        continue;
      }
      const next = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (next && armed) {
        hunkLine = Number(next[1]);
        continue;
      }
      hunkLine = undefined;
      armed = false;
      if (!row) continue;
    }
    const header = HUNK_FILE.exec(row);
    if (header) {
      file = header[1] ?? header[2] ?? header[3];
      armed = true;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      if (armed) hunkLine = Number(hunk[1]);
      continue;
    }
    // Text between a header and its hunk ("Definitions:" and their lines) keeps it armed; a blank line does not.
    if (!row) armed = false;
  }
  closeFile();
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
 * their lines along the chain. Each problem is worded for a fix call.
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
    const definition = context.definitionOf?.(link);
    const scope = `${link.filePath}\u0000${definition ?? ''}`;
    const previous = last.get(scope);
    if (previous && link.startLine < previous.line)
      issues.push(
        `Checks ${previous.id} (line ${previous.line}) and ${check.id} (line ${link.startLine}) are in ${definition === undefined ? `the same file (${link.filePath})` : 'the same function'}, but drawn out of the code's order. Draw the checks in the order the code makes them.`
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
    lines.push(`${index + 1}. ${one(check.label)} ${check.exit === 'yes' ? 'If yes' : 'If not'}: ${check.refusal ? (label.get(check.refusal) ?? check.refusal) : 'not shown'}.`)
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

/** A diamond that stands for several checks says so: "body fields valid (3 checks)?". */
const GROUPED = /\b\d+\s+checks?\b/i;
/** A title that says the chain is cut: "Invite checks (first 6 checks)". */
const TRUNCATED_TITLE = /\bfirst \d+ checks?\b/i;

/**
 * A decision diagram's smaller fallback may never drop a check silently. Against the drawing it replaces (by each
 * check's link, or its label when it has none): every check is kept; or a diamond groups several and says so
 * ("3 checks"); or the end of the chain is cut and the title says "first N checks". A check missing from the middle,
 * or a cut end the title does not admit, is an issue, and the fallback is not shown.
 */
export function decisionFallbackIssues(
  previous: { mermaid?: string; links?: readonly DecisionLink[] },
  next: { mermaid?: string; links?: readonly DecisionLink[]; title: string }
): string[] {
  if (!previous.mermaid || !next.mermaid) return [];
  const keys = (diagram: { mermaid?: string; links?: readonly DecisionLink[] }) => {
    const linkOf = new Map((diagram.links ?? []).map((link) => [link.node, link]));
    return readDecision(outlineFlowchart(diagram.mermaid ?? '')).decision.checks.map((check) => {
      const link = linkOf.get(check.id);
      return { key: link ? `${link.filePath}:${link.startLine}` : one(check.label).toLowerCase(), label: one(check.label) };
    });
  };
  const before = keys(previous);
  const after = keys(next);
  const kept = new Set(after.map((check) => check.key));
  if (before.every((check) => kept.has(check.key))) return [];
  if (after.some((check) => GROUPED.test(check.label))) return [];
  const last = before.reduce((at, check, index) => (kept.has(check.key) ? index : at), -1);
  const issues: string[] = [];
  const middle = before.filter((check, index) => index < last && !kept.has(check.key));
  if (middle.length)
    issues.push(`The fallback leaves out ${middle.map((check) => `"${check.label}"`).join(', ')} from the middle of the chain.`);
  const tail = before.filter((check, index) => index > last);
  if (tail.length && !TRUNCATED_TITLE.test(next.title))
    issues.push(`The fallback cuts the end of the chain (${tail.map((check) => `"${check.label}"`).join(', ')}) without saying so in the title.`);
  return issues;
}
