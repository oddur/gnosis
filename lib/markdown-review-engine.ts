import GithubSlugger from 'github-slugger';
import { createHash } from 'node:crypto';
import { highlightMarkdownCode, isDiagramCode, codeLanguage } from './markdown-code';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { diffArrays, diffWordsWithSpace, diffLines } from 'diff';
import type { Root, RootContent, Element } from 'hast';
import { githubMarkdownUrl } from './github-markdown';
import { isMarkdownDiffStyle, prefersWholeBlock, wordChangeStats } from './markdown-block-diff';
import type { MarkdownReview, MarkdownReviewBlock, MarkdownReviewRequest, MarkdownSide } from './markdown-review';

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize);
const root = (children: RootContent[]): Root => ({ type: 'root', children });
const structural = new Set(['ul', 'ol', 'table', 'thead', 'tbody', 'tr', 'blockquote']);
const atomic = new Set(['pre', 'img', 'hr', 'input']);
/** Blocks that may show as a whole old block, then a whole new one, when heavily rewritten (lib/markdown-block-diff.ts). */
const wholeBlocks = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'dt', 'dd']);
/** Children that end a list item's own text: a nested list, a loose item's paragraphs, code. */
const blockChildren = new Set([
  'p',
  'ul',
  'ol',
  'pre',
  'blockquote',
  'table',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'div',
  'dl',
]);
const text = (value: string): RootContent => ({ type: 'text', value });
const all = (node: RootContent): RootContent[] => [
  node,
  ...(node.type === 'element' ? node.children.flatMap(all) : []),
];
const element = (tagName: string, children: RootContent[], properties: Element['properties'] = {}): Element => ({
  type: 'element',
  tagName,
  properties,
  children: children as Element['children'],
});

/** Parse and compare only in the backend worker. Never evaluate document HTML or MDX. */
export async function buildMarkdownReview(request: MarkdownReviewRequest): Promise<MarkdownReview> {
  if (
    [request.before, request.after].some(
      (value) => value !== null && (typeof value !== 'string' || value.length > 500_000)
    )
  )
    throw new Error('This document is too large for rendered comparison. Use Source to review it.');
  const parse = async (value: string | null) => {
    const tree = await processor.run(processor.parse(value ?? ''));
    // Whitespace between block elements is layout, not editorial content.
    const compact = (node: Root | RootContent) => {
      if (node.type !== 'element' && node.type !== 'root') return;
      if (node.type === 'root' || structural.has(node.tagName))
        node.children = node.children.filter(
          (child) => child.type !== 'text' || child.value.trim()
        ) as typeof node.children;
      node.children.forEach(compact);
    };
    compact(tree);
    const slugger = new GithubSlugger();
    let count = 0;
    const headingText = (n: RootContent): string =>
      n.type === 'text' ? n.value : n.type === 'element' ? n.children.map(headingText).join('') : '';
    const anchors = (n: Root | RootContent) => {
      if (++count > 12_000)
        throw new Error('This document is too complex for rendered comparison. Use Source to review it.');
      if (n.type === 'element' && /^h[1-6]$/.test(n.tagName) && !n.properties.id)
        n.properties.id = slugger.slug(headingText(n));
      if (n.type === 'root' || n.type === 'element') n.children.forEach(anchors);
    };
    anchors(tree);
    return tree;
  };
  const before = await parse(request.before),
    after = await parse(request.after);
  const diffStyle = isMarkdownDiffStyle(request.diffStyle) ? request.diffStyle : 'auto';
  const signatures = new WeakMap<object, string>();
  const signature = (node: RootContent, preserve = false): string => {
    const cached = !preserve && signatures.get(node);
    if (cached) return cached;
    const value =
      node.type === 'element'
        ? JSON.stringify([
            node.tagName,
            node.properties,
            node.children.map((child) => signature(child, preserve || node.tagName === 'pre')),
          ])
        : node.type === 'text'
          ? preserve
            ? node.value
            : node.value.replace(/\s+/g, ' ')
          : node.type;
    if (!preserve) signatures.set(node, value);
    return value;
  };
  const equal = (a: RootContent, b: RootContent) => signature(a) === signature(b);
  const location = (node: RootContent, side: MarkdownSide) =>
    node.position ? { side, start: node.position.start.line, end: node.position.end.line } : undefined;
  const prepare = (node: RootContent, side: MarkdownSide): RootContent => {
    const copy = structuredClone(node);
    const source = side === 'before' ? request.beforeSource : request.afterSource;
    const prefix = 'md-' + createHash('sha256').update(JSON.stringify(source)).digest('hex').slice(0, 12) + '-';
    const visit = (n: RootContent) => {
      if (n.type !== 'element') return;
      if (typeof n.properties.href === 'string')
        n.properties.href = githubMarkdownUrl(n.properties.href, false, source);
      if (typeof n.properties.src === 'string') n.properties.src = githubMarkdownUrl(n.properties.src, true, source);
      if (typeof n.properties.id === 'string') n.properties.id = prefix + n.properties.id.replace(/^user-content-/, '');
      if (typeof n.properties.href === 'string' && n.properties.href.startsWith('#'))
        n.properties.href = '#' + prefix + n.properties.href.slice(1).replace(/^user-content-/, '');
      else if (n.tagName === 'a') {
        n.properties.target = '_blank';
        n.properties.rel = ['noopener', 'noreferrer'];
      }
      if (n.position)
        Object.assign(n.properties, {
          'data-md-side': side,
          'data-md-start': n.position.start.line,
          'data-md-end': n.position.end.line,
        });
      n.children.forEach(visit);
    };
    visit(copy);
    return copy;
  };
  const mark = (node: RootContent, change: 'added' | 'removed', side: MarkdownSide): RootContent => {
    const copy = prepare(node, side);
    if (copy.type === 'element') {
      copy.properties['data-md-change'] = change;
      return copy;
    }
    return element(change === 'added' ? 'ins' : 'del', [copy], { 'data-md-change': change });
  };
  const label = (side: MarkdownSide) =>
    element('span', [text(side === 'before' ? 'Before' : 'After')], { className: ['md-whole-label'] });
  /** The whole block, labelled, in the removed or added style. A row's label goes in its first cell. */
  const whole = (node: Element, side: MarkdownSide): Element => {
    const copy = prepare(node, side) as Element;
    // The new block keeps the anchors (headings, footnotes); the old copy must not repeat them.
    if (side === 'before') for (const n of all(copy)) if (n.type === 'element') delete n.properties.id;
    Object.assign(copy.properties, {
      'data-md-change': side === 'before' ? 'removed' : 'added',
      'data-md-whole': side,
    });
    const host =
      copy.tagName === 'tr'
        ? copy.children.find((n): n is Element => n.type === 'element' && (n.tagName === 'td' || n.tagName === 'th'))
        : copy;
    // A task item's checkbox stays first, before the label.
    const first = host?.children[0];
    host?.children.splice(first?.type === 'element' && first.tagName === 'input' ? 1 : 0, 0, label(side));
    return copy;
  };
  // Cells and line breaks separate words that sit side by side in the tree.
  const plain = (nodes: RootContent[]): string =>
    nodes
      .map((n) =>
        n.type === 'text'
          ? n.value
          : n.type === 'element'
            ? plain(n.children) + (['td', 'th', 'br'].includes(n.tagName) ? ' ' : '')
            : ''
      )
      .join('');
  /**
   * A heavily rewritten paragraph, heading, list item or table row: the whole old block, then the whole new one, rather
   * than interleaved words. A list item's nested list or paragraphs still compare item by item below its own text.
   */
  const wholeBlock = (a: Element, b: Element): RootContent[] | undefined => {
    const split = (node: Element) => {
      const index = node.children.findIndex((n) => n.type === 'element' && blockChildren.has(n.tagName));
      return index < 0 || node.tagName !== 'li'
        ? { own: node.children, rest: [] }
        : { own: node.children.slice(0, index), rest: node.children.slice(index) };
    };
    if (diffStyle === 'words') return;
    const old = split(a),
      next = split(b);
    const oldText = plain(old.own),
      newText = plain(next.own);
    // A loose list item has only paragraphs: they decide for themselves.
    if (!oldText.trim() && !newText.trim()) return;
    const words = (value: string) => value.trim().split(/\s+/).join(' ');
    if (
      diffStyle === 'blocks'
        ? words(oldText) === words(newText)
        : !prefersWholeBlock(wordChangeStats(oldText, newText), diffStyle)
    )
      return;
    if (!old.rest.length && !next.rest.length) return [whole(a, 'before'), whole(b, 'after')];
    const part = (nodes: RootContent[], side: MarkdownSide) =>
      plain(nodes).trim() ? [whole(element('div', nodes), side)] : [];
    const copy = prepare(b, 'after') as Element;
    copy.children = [
      ...part(old.own, 'before'),
      ...part(next.own, 'after'),
      ...sequence(old.rest, next.rest),
    ] as Element['children'];
    return [copy];
  };
  const sequence = (oldNodes: RootContent[], newNodes: RootContent[]): RootContent[] => {
    const parts = diffArrays(oldNodes, newNodes, { comparator: equal, timeout: 150, maxEditLength: 1500 });
    if (!parts)
      return [...oldNodes.map((n) => mark(n, 'removed', 'before')), ...newNodes.map((n) => mark(n, 'added', 'after'))];
    const result: RootContent[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.removed && parts[i + 1]?.added) {
        const additions = parts[++i].value;
        const count = Math.max(part.value.length, additions.length);
        // Rewritten items next to each other read as the old items, then the new ones (a rewritten list or table).
        let olds: RootContent[] = [],
          news: RootContent[] = [],
          wholeGroup = false;
        // One visible Before and After per group; later items keep theirs for screen readers.
        const repeat = (node: RootContent) => {
          const found = all(node).find(
            (n) => n.type === 'element' && n.properties.className?.toString() === 'md-whole-label'
          );
          if (found?.type === 'element') found.properties.className = ['md-whole-label', 'md-whole-label-repeat'];
        };
        const flush = () => {
          if (wholeGroup) [...olds.slice(1), ...news.slice(1)].forEach(repeat);
          result.push(...olds, ...news);
          olds = [];
          news = [];
          wholeGroup = false;
        };
        const lone = (node: RootContent, side: MarkdownSide) =>
          wholeGroup && node.type === 'element' && wholeBlocks.has(node.tagName)
            ? whole(node, side)
            : mark(node, side === 'before' ? 'removed' : 'added', side);
        for (let j = 0; j < count; j++) {
          const a = part.value.at(j),
            b = additions.at(j);
          const pair = a && b ? compare(a, b) : undefined;
          const replaced =
            pair?.length === 2 &&
            pair[0].type === 'element' &&
            pair[0].properties['data-md-whole'] === 'before' &&
            pair[1].type === 'element' &&
            pair[1].properties['data-md-whole'] === 'after';
          if (pair && !replaced) {
            flush();
            result.push(...pair);
          } else if (pair) {
            // Pairs come first, so items left over on one side join the whole-block group that precedes them.
            wholeGroup = true;
            olds.push(pair[0]);
            news.push(pair[1]);
          } else if (a) olds.push(lone(a, 'before'));
          else if (b) news.push(lone(b, 'after'));
        }
        flush();
      } else
        result.push(
          ...part.value.map((n) =>
            part.removed ? mark(n, 'removed', 'before') : part.added ? mark(n, 'added', 'after') : prepare(n, 'after')
          )
        );
    }
    return result;
  };
  /**
   * Whole old items add list items to an ordered list: give each its own number, so an old item keeps its old ordinal
   * and the items after it keep theirs.
   */
  const number = (list: Element) => {
    const items = list.children.filter((n): n is Element => n.type === 'element' && n.tagName === 'li');
    if (!items.some((li) => li.properties['data-md-whole'])) return;
    const start = typeof list.properties.start === 'number' ? list.properties.start : 1;
    let old = start,
      next = start;
    for (const li of items) {
      const before = li.properties['data-md-whole'] === 'before' || li.properties['data-md-change'] === 'removed';
      const after = li.properties['data-md-whole'] === 'after' || li.properties['data-md-change'] === 'added';
      li.properties.value = String(before ? old : next);
      if (!after) old++;
      if (!before) next++;
    }
  };
  // A heading's anchor follows its text, so an edited heading compares like a paragraph and links to its new anchor.
  const sameProperties = (a: Element, b: Element) => {
    const { id: oldId, ...old } = a.properties;
    const { id: newId, ...next } = b.properties;
    return /^h[1-6]$/.test(a.tagName)
      ? JSON.stringify(old) === JSON.stringify(next)
      : oldId === newId && JSON.stringify(old) === JSON.stringify(next);
  };
  const compare = (a: RootContent, b: RootContent): RootContent[] => {
    if (equal(a, b)) return [prepare(b, 'after')];
    if (a.type === 'text' && b.type === 'text') {
      const changes = diffWordsWithSpace(a.value.replace(/\s+/g, ' '), b.value.replace(/\s+/g, ' '), {
        timeout: 100,
        maxEditLength: 2000,
      });
      return changes
        ? changes.map((c) =>
            c.added || c.removed
              ? element(c.added ? 'ins' : 'del', [text(c.value)], {
                  'data-md-change': c.added ? 'added' : 'removed',
                  'data-md-side': c.added ? 'after' : 'before',
                  'data-md-start': (c.added ? b : a).position?.start.line,
                  'data-md-end': (c.added ? b : a).position?.end.line,
                })
              : text(c.value)
          )
        : [mark(a, 'removed', 'before'), mark(b, 'added', 'after')];
    }
    if (
      a.type === 'element' &&
      b.type === 'element' &&
      a.tagName === 'pre' &&
      b.tagName === 'pre' &&
      !isDiagramCode(a) &&
      !isDiagramCode(b) &&
      codeLanguage(a) === codeLanguage(b)
    ) {
      const content = (n: RootContent): string =>
        n.type === 'text' ? n.value : n.type === 'element' ? n.children.map(content).join('') : '';
      const differences = diffLines(content(a), content(b), { timeout: 100, maxEditLength: 2000 });
      if (differences) {
        const copy = prepare(b, 'after') as Element;
        const code = copy.children.find((n) => n.type === 'element' && n.tagName === 'code');
        if (code?.type === 'element') {
          const contentStart = (node: Element, source: string | null) => {
            // Positions retain indentation relative to the Markdown container (including lists).
            const opening = source?.slice(node.position?.start.offset ?? 0) ?? '';
            const fenced = /^ {0,3}(?:`{3,}|~{3,})/.test(opening);
            return (node.position?.start.line ?? 1) + (fenced ? 1 : 0);
          };
          let oldLine = contentStart(a, request.before);
          let newLine = contentStart(b, request.after);
          code.children = differences.flatMap((part) =>
            part.value
              .replace(/\n$/, '')
              .split('\n')
              .map((value) => {
                const line = part.removed ? oldLine : newLine;
                if (!part.added) oldLine++;
                if (!part.removed) newLine++;
                return element('span', [text(value)], {
                  'data-code-line': true,
                  'data-md-side': part.removed ? 'before' : 'after',
                  'data-md-start': line,
                  'data-md-end': line,
                  ...(part.added || part.removed ? { 'data-md-change': part.added ? 'added' : 'removed' } : {}),
                });
              })
          );
          return [copy];
        }
      }
    }
    if (
      a.type === 'element' &&
      b.type === 'element' &&
      a.tagName === b.tagName &&
      !atomic.has(b.tagName) &&
      sameProperties(a, b)
    ) {
      const replaced = wholeBlocks.has(a.tagName) ? wholeBlock(a, b) : undefined;
      if (replaced) return replaced;
      const copy = prepare(b, 'after') as Element;
      copy.children = sequence(a.children, b.children) as Element['children'];
      if (copy.tagName === 'ol') number(copy);
      return [copy];
    }
    // Surface invisible destination changes as well as changed link text.
    if (
      a.type === 'element' &&
      b.type === 'element' &&
      a.tagName === 'a' &&
      b.tagName === 'a' &&
      a.properties.href !== b.properties.href
    ) {
      return [
        mark(a, 'removed', 'before'),
        text(' '),
        mark(b, 'added', 'after'),
        element(
          'span',
          [
            text(' (link: '),
            element('del', [text(a.properties.href ?? '')]),
            text(' → '),
            element('ins', [text(b.properties.href ?? '')]),
            text(')'),
          ],
          { className: ['md-link-change'] }
        ),
      ];
    }
    return [mark(a, 'removed', 'before'), mark(b, 'added', 'after')];
  };
  const parts = diffArrays(before.children, after.children, {
    comparator: equal,
    timeout: 250,
    maxEditLength: 2000,
  }) ?? [
    { removed: true, added: false, value: before.children },
    { removed: false, added: true, value: after.children },
  ];
  const removed = parts.filter((p) => p.removed).flatMap((p) => p.value);
  const added = parts.filter((p) => p.added).flatMap((p) => p.value);
  const counts = (nodes: RootContent[]) => {
    const values = new Map<string, number>();
    for (const node of nodes) {
      const key = signature(node);
      values.set(key, (values.get(key) ?? 0) + 1);
    }
    return values;
  };
  const oldCounts = counts(removed),
    newCounts = counts(added);
  const moved = new Map(
    removed
      .filter((n) => oldCounts.get(signature(n)) === 1 && newCounts.get(signature(n)) === 1)
      .map((n) => [signature(n), n])
  );
  const blocks: MarkdownReviewBlock[] = [];
  const block = (a: RootContent | undefined, b: RootContent | undefined, change: MarkdownReviewBlock['change']) => {
    blocks.push({
      id: `block-${blocks.length}`,
      change,
      before: a && location(a, 'before'),
      after: b && location(b, 'after'),
      tree: root(a && b ? compare(a, b) : b ? [prepare(b, 'after')] : a ? [prepare(a, 'before')] : []),
    });
  };
  let oldIndex = 0,
    newIndex = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part.added && !part.removed) {
      for (let n = 0; n < part.value.length; n++)
        block(before.children[oldIndex++], after.children[newIndex++], 'unchanged');
    } else if (part.removed) {
      oldIndex += part.value.length;
      const additions = parts[i + 1]?.added ? parts[++i].value : [];
      newIndex += additions.length;
      const oldNodes = part.value.filter((n) => !moved.has(signature(n)));
      let old = 0;
      for (const b of additions) {
        const movedFrom = moved.get(signature(b));
        if (movedFrom) {
          block(movedFrom, b, 'moved');
          continue;
        }
        const a = oldNodes.at(old++);
        if (
          a &&
          a.type === 'element' &&
          b.type === 'element' &&
          a.tagName === b.tagName &&
          (!atomic.has(a.tagName) ||
            (a.tagName === 'pre' && !isDiagramCode(a) && !isDiagramCode(b) && codeLanguage(a) === codeLanguage(b)))
        )
          block(a, b, 'changed');
        else {
          if (a) block(a, undefined, 'removed');
          block(undefined, b, 'added');
        }
      }
      for (const a of oldNodes.slice(old)) block(a, undefined, 'removed');
    } else {
      newIndex += part.value.length;
      for (const b of part.value)
        block(
          moved.has(signature(b)) ? moved.get(signature(b)) : undefined,
          b,
          moved.has(signature(b)) ? 'moved' : 'added'
        );
    }
  }
  const clean = root(after.children.map((n) => prepare(n, 'after')));
  for (const tree of [clean, ...blocks.map((block) => block.tree)]) await highlightMarkdownCode(tree);
  return {
    blocks,
    clean,
    deleted: request.after === null,
    sourceOnly: request.before !== request.after && blocks.every((b) => b.change === 'unchanged'),
  };
}
