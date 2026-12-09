import { DIAGRAM_ROLES, MERMAID_LIMITS, labelText, mermaidHazards, type DiagramRole } from './mermaid-diagram';
import { mentions, nameTokens, normalName, windowText, type ContextSource, type DefinitionsIn } from './diagram-context-source';
import { readChangeTag, type ChangeTag, type DiagramNodeLink } from './state-diagram';

/**
 * Class diagrams (docs/diagrams.md): a Mermaid `classDiagram` of the types a change touches and how they relate:
 * implementations, inheritance, which type holds which field, and the members that moved, were added or were removed.
 * Only the types the change touches are drawn, with their direct neighbours as context, and only the members that
 * changed plus enough context. Types carry the role classes (`class Order:::added`); a member carries a tag at its end
 * (`+refund(id) Result [new]`). The deterministic check here (`classLinkIssues`) fails closed: a type, member or
 * relation that the code given does not show is never drawn. Pure.
 */

export const CLASS_LIMITS = {
  /** Types: the prompt asks for at most about eight. */
  types: 8,
  minTypes: 2,
  /** Members shown in one type. */
  members: 7,
  relations: 12,
  /** Words in a relation label. */
  relationWords: 3,
  /** Characters in one member line. */
  member: 56,
} as const;

export type ClassRelationKind = 'inherits' | 'implements' | 'composition' | 'aggregation' | 'association' | 'dependency' | 'link';

export interface ClassMember {
  /** The member as drawn, without its tag. */
  text: string;
  /** The field or method name. */
  name: string;
  method: boolean;
  role?: ChangeTag;
}

export interface ClassType {
  id: string;
  role?: DiagramRole;
  annotation?: string;
  members: ClassMember[];
}

export interface ClassRelation {
  /** The two ends as written on the line: "A <|-- B" is left A, right B. */
  left: string;
  right: string;
  kind: ClassRelationKind;
  /** The type that implements, extends, holds or uses the other one. */
  subject: string;
  /** The interface, base type, part or dependency. */
  object: string;
  label?: string;
}

export interface ClassOutline {
  kind: 'class';
  direction: string;
  types: ClassType[];
  relations: ClassRelation[];
  notes: string[];
  namespaces: string[];
}

const isRole = (value: string): value is DiagramRole => (DIAGRAM_ROLES as readonly string[]).includes(value);

/** Mermaid's relation arrows: which end is the subject, and what the relation is. */
const ARROWS: Record<string, { kind: ClassRelationKind; subject: 'left' | 'right' }> = {
  '<|--': { kind: 'inherits', subject: 'right' },
  '--|>': { kind: 'inherits', subject: 'left' },
  '<|..': { kind: 'implements', subject: 'right' },
  '..|>': { kind: 'implements', subject: 'left' },
  '*--': { kind: 'composition', subject: 'left' },
  '--*': { kind: 'composition', subject: 'right' },
  'o--': { kind: 'aggregation', subject: 'left' },
  '--o': { kind: 'aggregation', subject: 'right' },
  '-->': { kind: 'association', subject: 'left' },
  '<--': { kind: 'association', subject: 'right' },
  '..>': { kind: 'dependency', subject: 'left' },
  '<..': { kind: 'dependency', subject: 'right' },
  '--': { kind: 'link', subject: 'left' },
  '..': { kind: 'link', subject: 'left' },
};
const ARROW = Object.keys(ARROWS)
  .sort((a, b) => b.length - a.length)
  .map((arrow) => arrow.replace(/[|.*]/g, '\\$&'))
  .join('|');
const NAME = String.raw`([A-Za-z_][\w]*)(?:~[^~]*~)?`;
const RELATION = new RegExp(String.raw`^${NAME}\s*(?:"[^"]*"\s*)?(${ARROW})\s*(?:"[^"]*"\s*)?${NAME}\s*(?::\s*(.*))?$`);
const CLASS_LINE = /^class\s+([A-Za-z_]\w*)(?:~[^~]*~)?(?:\["[^"]*"\])?(?::::([\w-]+))?\s*(\{)?\s*(\})?$/;

/** A member's name: a method's name before "(", or a field's name ("+String name", "-client: StripeClient"). */
export function memberName(text: string): { name: string; method: boolean } {
  const body = text.replace(/^[+\-#~]\s*/, '').replace(/[$*]$/, '').trim();
  // A generic method (`get~T~(key)`) keeps its type parameters between its name and "(".
  const call = /([A-Za-z_$][\w$]*)\s*(?:~[^(]*~)?\s*\(/.exec(body);
  if (call) return { name: call[1], method: true };
  const colon = /([A-Za-z_$][\w$]*)\s*:/.exec(body);
  if (colon) return { name: colon[1], method: false };
  const identifiers = body.replace(/~[^~]*~/g, '').match(/[A-Za-z_$][\w$]*/g) ?? [];
  return { name: identifiers.at(-1) ?? body, method: false };
}

/** A relation's key in `links`: its ends as written on the Mermaid line, "StripeGateway->PaymentGateway". */
export const relationKey = (relation: Pick<ClassRelation, 'left' | 'right'>) => `${relation.left}->${relation.right}`;

/** A `classDiagram` read for the checks. Lenient: what it cannot read is left to Mermaid's parser. */
export function outlineClass(source: string): ClassOutline {
  const types = new Map<string, ClassType>();
  const outline: ClassOutline = { kind: 'class', direction: 'TB', types: [], relations: [], notes: [], namespaces: [] };
  const type = (id: string, role?: string) => {
    let node = types.get(id);
    if (!node) types.set(id, (node = { id, members: [] }));
    if (role && isRole(role)) node.role = role;
    return node;
  };
  const member = (owner: ClassType, raw: string) => {
    // Read before labelText, which drops anything in angle brackets.
    const annotation = /^<<\s*([\w ]+?)\s*>>$/.exec(raw.trim());
    if (annotation) {
      owner.annotation = annotation[1];
      return;
    }
    const text = labelText(raw);
    const tagged = readChangeTag(text);
    if (!tagged.text) return;
    owner.members.push({ text: tagged.text, ...memberName(tagged.text), ...(tagged.role ? { role: tagged.role } : {}) });
  };
  let body: ClassType | undefined;
  let depth = 0;
  for (const raw of source.split('\n')) {
    const line = raw.trim().replace(/;\s*$/, '');
    if (!line || line.startsWith('%%')) continue;
    if (body) {
      if (line === '}') body = undefined;
      else member(body, line);
      continue;
    }
    if (/^classDiagram(?:-v2)?\b/.test(line)) continue;
    const direction = /^direction\s+(TB|TD|BT|LR|RL)$/i.exec(line);
    if (direction) {
      outline.direction = direction[1].toUpperCase();
      continue;
    }
    if (/^(?:classDef|style|cssClass|click|link|callback|accTitle|accDescr)\b/.test(line)) continue;
    const namespace = /^namespace\s+([\w.]+)\s*\{?$/.exec(line);
    if (namespace) {
      outline.namespaces.push(namespace[1]);
      depth++;
      continue;
    }
    if (line === '}' && depth) {
      depth--;
      continue;
    }
    const note = /^note\s+(?:for\s+\w+\s+)?"(.*)"$/.exec(line);
    if (note) {
      outline.notes.push(labelText(note[1]));
      continue;
    }
    const declared = CLASS_LINE.exec(line);
    if (declared) {
      const node = type(declared[1], declared[2]);
      if (declared[3] && !declared[4]) body = node;
      continue;
    }
    const annotation = /^<<\s*([\w ]+?)\s*>>\s*([A-Za-z_]\w*)$/.exec(line);
    if (annotation) {
      type(annotation[2]).annotation = annotation[1];
      continue;
    }
    const relation = RELATION.exec(line);
    if (relation) {
      const [, left, arrow, right, label] = relation;
      type(left);
      type(right);
      const { kind, subject } = ARROWS[arrow];
      const text = label ? labelText(label) : '';
      outline.relations.push({
        left,
        right,
        kind,
        subject: subject === 'left' ? left : right,
        object: subject === 'left' ? right : left,
        ...(text ? { label: text } : {}),
      });
      continue;
    }
    const oneLine = /^([A-Za-z_]\w*)\s*:\s*(.+)$/.exec(line);
    if (oneLine) {
      member(type(oneLine[1]), oneLine[2]);
      continue;
    }
    const bare = /^([A-Za-z_]\w*)(?::::([\w-]+))?$/.exec(line);
    if (bare) type(bare[1], bare[2]);
  }
  outline.types = [...types.values()];
  return outline;
}

/** The free checks for a kept class source: header, size, members, labels, marks. Mermaid's parser runs separately. */
export function lintClass(source: string): { outline: ClassOutline; issues: string[] } {
  const issues: string[] = [];
  const first = source.split('\n').find((line) => line.trim() && !line.trim().startsWith('%%'))?.trim() ?? '';
  if (!/^classDiagram\b/.test(first)) issues.push('A class diagram must start with "classDiagram".');
  if (source.length > MERMAID_LIMITS.source) issues.push(`Source too long (${source.length} characters, limit ${MERMAID_LIMITS.source}).`);
  issues.push(...mermaidHazards(source));
  const outline = outlineClass(source);
  if (outline.types.length < CLASS_LIMITS.minTypes) issues.push(`A class diagram needs at least ${CLASS_LIMITS.minTypes} types.`);
  if (outline.types.length > CLASS_LIMITS.types)
    issues.push(`Too many types (${outline.types.length}, limit ${CLASS_LIMITS.types}). Keep the types the change touches and their direct neighbours.`);
  if (outline.relations.length > CLASS_LIMITS.relations) issues.push(`Too many relations (${outline.relations.length}, limit ${CLASS_LIMITS.relations}).`);
  if (outline.namespaces.length) issues.push('No namespaces: draw the types on one level.');
  if (outline.notes.length) issues.push('No notes: put what matters in the members and the takeaway.');
  for (const node of outline.types) {
    if (node.members.length > CLASS_LIMITS.members)
      issues.push(`Type ${node.id} shows ${node.members.length} members (limit ${CLASS_LIMITS.members}): show only the changed members and the few that explain them.`);
    for (const item of node.members)
      if (item.text.length > CLASS_LIMITS.member) issues.push(`Member "${item.text.slice(0, 50)}…" of ${node.id} is too long: shorten its parameters.`);
  }
  const pairs = new Map<string, number>();
  for (const relation of outline.relations) {
    const pair = [relation.left, relation.right].sort().join('\u0000');
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
    if (relation.label && relation.label.split(/\s+/).filter(Boolean).length > CLASS_LIMITS.relationWords)
      issues.push(`Relation label "${relation.label}" must be 1–${CLASS_LIMITS.relationWords} words.`);
  }
  for (const [pair, count] of pairs) if (count > 1) issues.push(`${pair.replace('\u0000', ' and ')} are joined by ${count} relations: draw one.`);
  const marked =
    outline.types.some((node) => node.role === 'added' || node.role === 'changed' || node.role === 'removed') ||
    outline.types.some((node) => node.members.some((item) => item.role));
  if (!marked)
    issues.push('Mark what the change adds, changes or removes: :::added, :::changed or :::removed on a type, and [new], [changed] or [removed] at the end of a member.');
  return { outline, issues: [...new Set(issues)] };
}

/** Within the class limits: types, members and relations. */
export const classWithinLimits = (outline: ClassOutline) =>
  outline.types.length >= CLASS_LIMITS.minTypes &&
  outline.types.length <= CLASS_LIMITS.types &&
  outline.relations.length <= CLASS_LIMITS.relations &&
  outline.types.every((node) => node.members.length <= CLASS_LIMITS.members);

// ── Links ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ClassLinkContext {
  source: ContextSource;
  /** The explanation's outlines (tree-sitter): a type's link must sit in its definition where one is known. */
  definitionsIn?: DefinitionsIn;
}

/** Definitions that declare a type, by the outlines' kinds. */
const TYPE_KINDS = new Set(['class', 'interface', 'struct', 'enum', 'impl', 'trait', 'type', 'module']);
/** A line that declares a type, in the languages Gnosis reads; an import (`import type { X }`, `use`) never does. */
const IMPORT = /^\s*(?:(?:import|use|from)\b|export\s+(?:type\s+)?\{)/;
/**
 * A line that starts a type's declaration: modifiers, then the keyword and a name (`export class Order`, `pub struct
 * S3Store`, `impl<T> Store for Disk`, `type Id struct`). A field named `type` or `object` (`type: string`) is not.
 */
const DECLARATION_START =
  /^\s*(?:(?:export|default|public|private|protected|internal|abstract|final|sealed|static|partial|data|pub(?:\([^)]*\))?)\s+)*(?:class|struct|interface|trait|enum|type|record|impl(?:<[^>]*>)?|protocol|object|union)\s+[A-Za-z_]/;
/**
 * A line that can show a relation from inside its subject's declaration: a field (`store: BlobStore`, `private Store
 * store;`, Go's `store Store`) or an implements, extends or `impl … for` clause. Any other line in the range (a call,
 * a return) does not.
 */
const MEMBER_LINE = new RegExp(
  [
    String.raw`\b(?:implements|extends)\b|^\s*impl\b.*\bfor\b`,
    String.raw`^\s*(?:(?:pub(?:\([^)]*\))?|public|private|protected|internal|readonly|static|final|val|var|let|const)\s+)*[A-Za-z_$][\w$]*\??\s*:(?!:)`,
    String.raw`^\s*(?:(?:public|private|protected|internal|readonly|static|final)\s+)*[A-Z][\w.<>,\[\]? ]*\s+[a-z_]\w*\s*(?:[;=]|$)`,
    String.raw`^\s*[a-z_]\w*\s+[*\[\]]*[A-Z][\w.]*\s*(?:` + '`' + String.raw`.*)?$`,
  ].join('|')
);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a line declares `name` itself: `class Name`, `struct Name`, `type Name`, `impl Name` or `impl Trait for Name`.
 * A line that only names it as a base or an interface (`class A implements Name`, `impl Name for A`) does not.
 */
export function declaresName(text: string, name: string): boolean {
  if (IMPORT.test(text)) return false;
  const n = escapeRegExp(name);
  return (
    new RegExp(String.raw`\b(?:class|struct|interface|trait|enum|type|record|protocol|object|union)\s+${n}\b`).test(text) ||
    new RegExp(String.raw`\bimpl(?:<[^>]*>)?\s+(?:${n}\s*(?:<[^>]*>)?\s*(?:\{|where\b|$)|[\w:<>, ]+?\s+for\s+${n}\b)`).test(text)
  );
}
/** How far a relation's line may be from the line that names its second end (a multi-line `extends`). */
export const RELATION_RADIUS = 1;
/** How far back a field's line may be from its type's declaration when there is no outline. */
const DECLARATION_REACH = 80;

/** The type a definition declares: an impl block's type after " for " (before its generics), else its name. */
const ownerName = (definition: { kind: string; name: string }) =>
  definition.kind === 'impl' ? definition.name.replace(/^.* for /, '').replace(/<.*$/, '').trim() : definition.name;

/**
 * The definitions that declare `name` in a file, from the outlines (`impl Display for Order` counts for Order, never
 * for Display); empty without outlines or without one.
 */
function declarationsOf(context: ClassLinkContext, filePath: string, name: string) {
  return (context.definitionsIn?.(filePath) ?? []).filter(
    (definition) => TYPE_KINDS.has(definition.kind) && normalName(ownerName(definition)) === normalName(name)
  );
}

const within = (definitions: readonly { start: number; end: number }[], line: number) =>
  definitions.some((definition) => definition.start <= line && line <= definition.end);

/**
 * Whether `line` is inside `owner`'s declaration in `filePath`: by the outlines where they have it, else the nearest
 * given line above that declares a type declares `owner`.
 */
function insideType(context: ClassLinkContext, filePath: string, line: number, owner: string): boolean {
  const definitions = declarationsOf(context, filePath, owner);
  if (definitions.length) return within(definitions, line);
  for (let at = line; at >= Math.max(1, line - DECLARATION_REACH); at--) {
    const text = context.source.text(filePath, at);
    if (text === undefined || !DECLARATION_START.test(text)) continue;
    return declaresName(text, owner);
  }
  return false;
}

/**
 * The deterministic check of a class diagram against the code its writer was given. Fail closed; each problem is worded
 * for the fix call:
 * - every type's name and every member's name appear in the code given;
 * - every type links to a given new-side line in its definition (the outlines' definition where the explanation read
 *   one; otherwise a line within one of it that declares a type and names it);
 * - every relation links to a given line that names both ends, within RELATION_RADIUS (the `impl X for Y`, `extends`
 *   or `implements` syntax names both), or to a line inside the subject's declaration that names the other end (a
 *   field of that type);
 * - a member tagged [new] is on a line the PR adds, [removed] on a line it removes, [changed] on either.
 * A type or relation the PR removes is not on the new side: its names must be on a removed line instead, and its link
 * only has to be a given line.
 */
export function classLinkIssues(outline: ClassOutline, links: readonly DiagramNodeLink[], context: ClassLinkContext): string[] {
  const issues: string[] = [];
  const linkOf = new Map(links.map((link) => [link.node, link]));
  const given = (link: DiagramNodeLink) => !!context.source.lines.get(link.filePath)?.has(link.startLine);
  const all = nameTokens(context.source.all);
  const removed = nameTokens([...context.source.removed.values()].flat().join('\n'));
  const added = nameTokens(
    [...context.source.added].flatMap(([filePath, lines]) => [...lines].map((line) => context.source.text(filePath, line) ?? '')).join('\n')
  );
  const removedType = new Set(outline.types.filter((node) => node.role === 'removed').map((node) => node.id));

  for (const node of outline.types) {
    if (!mentions(all, node.id)) {
      issues.push(`Type ${node.id} is not in the code you were given: draw only types the code defines or uses, named as the code names them.`);
      continue;
    }
    for (const item of node.members) {
      if (!mentions(all, item.name)) issues.push(`Member "${item.text}" of ${node.id} is not in the code you were given.`);
      else if (item.role === 'added' && !mentions(added, item.name))
        issues.push(`Member "${item.text}" of ${node.id} is marked [new], but no line the PR adds names "${item.name}".`);
      else if (item.role === 'removed' && !mentions(removed, item.name))
        issues.push(`Member "${item.text}" of ${node.id} is marked [removed], but no line the PR removes names "${item.name}".`);
      else if (item.role === 'changed' && !mentions(added, item.name) && !mentions(removed, item.name))
        issues.push(`Member "${item.text}" of ${node.id} is marked [changed], but no line the PR adds or removes names "${item.name}".`);
    }
    const link = linkOf.get(node.id);
    if (!link) {
      issues.push(`Type ${node.id} has no link: link it to the line that defines it.`);
      continue;
    }
    if (!given(link)) {
      issues.push(`Type ${node.id} links to ${link.filePath}:${link.startLine}, which is not a line of the code you were given.`);
      continue;
    }
    if (removedType.has(node.id)) {
      if (!mentions(removed, node.id)) issues.push(`Type ${node.id} is marked removed, but no removed line names it.`);
      continue;
    }
    // The outlines decide where they know the type: in the linked file, or in another one (then the link is wrong).
    const definitions = declarationsOf(context, link.filePath, node.id);
    const elsewhere = [...context.source.lines.keys()].some((filePath) => filePath !== link.filePath && declarationsOf(context, filePath, node.id).length > 0);
    const defines = definitions.length
      ? within(definitions, link.startLine)
      : !elsewhere &&
        windowText(context.source, link.filePath, link.startLine, RELATION_RADIUS)
          .split('\n')
          .some((text) => declaresName(text, node.id));
    if (!defines)
      issues.push(`Type ${node.id} links to ${link.filePath}:${link.startLine}, which is not its definition. Link it to the line that declares ${node.id}.`);
  }

  for (const relation of outline.relations) {
    const key = relationKey(relation);
    const link = linkOf.get(key) ?? linkOf.get(`${relation.right}->${relation.left}`);
    const shown = `${relation.left} → ${relation.right} (${relation.kind})`;
    if (!link) {
      issues.push(`Relation ${shown} has no link ("${key}"): link it to the line that shows it (the implements or extends clause, or the field).`);
      continue;
    }
    if (!given(link)) {
      issues.push(`Relation ${shown} links to ${link.filePath}:${link.startLine}, which is not a line of the code you were given.`);
      continue;
    }
    if (removedType.has(relation.left) || removedType.has(relation.right)) {
      // A removed `extends` names both ends; a removed field names the type it held.
      if (![...context.source.removed.values()].flat().some((text) => mentions(text, relation.object)))
        issues.push(`Relation ${shown} is to a removed type, but no removed line shows it.`);
      continue;
    }
    // An import names both types without relating them: it never counts.
    const window = windowText(context.source, link.filePath, link.startLine, RELATION_RADIUS)
      .split('\n')
      .filter((text) => !IMPORT.test(text))
      .join('\n');
    if (mentions(window, relation.left) && mentions(window, relation.right)) continue;
    const field = context.source.text(link.filePath, link.startLine) ?? '';
    if (MEMBER_LINE.test(field) && mentions(field, relation.object) && insideType(context, link.filePath, link.startLine, relation.subject)) continue;
    issues.push(
      `Relation ${shown} links to ${link.filePath}:${link.startLine}, which shows neither both names nor a member of ${relation.subject} that names ${relation.object}. Link it to the line that makes the relation.`
    );
  }
  return issues;
}

const RELATION_TEXT: Record<ClassRelationKind, string> = {
  inherits: 'extends',
  implements: 'implements',
  composition: 'holds',
  aggregation: 'has',
  association: 'uses',
  dependency: 'depends on',
  link: 'is linked to',
};

/** The diagram as text: each type with its marked members, then the relations. */
export function classOutlineText(outline: ClassOutline): string {
  const mark = (role?: string) => (role === 'added' ? ' (new)' : role === 'changed' || role === 'removed' ? ` (${role})` : '');
  const lines = ['Types:'];
  for (const node of outline.types) {
    const facts = [node.annotation, node.role && node.role !== 'context' ? (node.role === 'added' ? 'new' : node.role) : undefined].filter(Boolean);
    const members = node.members.map((item) => `${item.text}${mark(item.role)}`).join(', ');
    lines.push(`- ${node.id}${facts.length ? ` (${facts.join(', ')})` : ''}${members ? `: ${members}` : ''}`);
  }
  if (outline.relations.length)
    lines.push(
      'Relations:',
      ...outline.relations.map((relation) => `- ${relation.subject} ${RELATION_TEXT[relation.kind]} ${relation.object}${relation.label ? `: ${relation.label}` : ''}`)
    );
  return lines.join('\n');
}

/** The ids a class diagram's links may name: its types and its relations' keys, both ways. */
export const classLinkTargets = (outline: ClassOutline) => [
  ...outline.types.map((node) => node.id),
  ...outline.relations.flatMap((relation) => [relationKey(relation), `${relation.right}->${relation.left}`]),
];
