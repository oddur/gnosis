import { markdownHeadings } from './MarkdownHeadings';
import { Children, isValidElement, memo, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { MarkdownImage } from './Markdown';
import { nameMarkdownTasks } from '../lib/markdown-tasks';
import { countRender } from '../lib/render-count';
import { parseSuggestions, type SuggestionBlock } from '../lib/suggestions';
import { SuggestionDiff } from './SuggestionDiff';
import { InLinkText, SymbolCode, inlineCodeText } from './SymbolLink';

const REMARK = [remarkGfm];
// GitHub renders the HTML comments carry, such as a bot's <details> disclosure, and drops what is unsafe. The same
// policy as PR descriptions (Markdown.tsx): raw HTML, then GitHub's sanitize schema. HTML comments are dropped.
const REHYPE = [rehypeRaw, rehypeSanitize, nameMarkdownTasks];

const commentComponents: Components = {
  ...markdownHeadings,
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        if (href && /^https?:\/\//.test(href)) void window.electronAPI.openExternal(href);
      }}
    >
      <InLinkText>{children}</InLinkText>
    </a>
  ),
  img: ({ src, ...props }) => <MarkdownImage key={src} src={src} {...props} authenticate />,
  // An inline span that names a symbol the PR changes links to it (components/SymbolLink.tsx).
  code: ({ children, className }) => (
    <SymbolCode text={inlineCodeText(children, className)} className={className}>
      {children}
    </SymbolCode>
  ),
};

const codeText = (node: unknown): string =>
  typeof node === 'string'
    ? node
    : Array.isArray(node)
      ? node.map(codeText).join('')
      : isValidElement<{ children?: unknown }>(node)
        ? codeText(node.props.children)
        : '';

/**
 * A ```suggestion block renders as a diff against `target` (components/SuggestionDiff.tsx) when lib/suggestions.ts
 * parses a block with the same text, so the diff shows exactly the lines a suggestion holds; anything else keeps the
 * plain box.
 */
function suggestionComponents(body: string, target: readonly string[] | undefined): Components {
  let parsed: SuggestionBlock[] | undefined;
  return {
    ...commentComponents,
    pre: ({ children, node }) => {
      const code = Children.toArray(children).find(
        (child) => isValidElement<{ className?: string }>(child) && child.props.className === 'language-suggestion'
      );
      if (!code) return <pre>{children}</pre>;
      const text = codeText(code).replace(/\r/g, '').replace(/\n$/, '');
      // Markdown reads an empty block and a block of one empty line alike; the parser does not, so only blocks that
      // agree on their lines count.
      parsed ??= parseSuggestions(body);
      const matching = parsed.filter((b) => b.lines.join('\n') === text);
      const block = matching.every((b) => b.lines.length === matching[0].lines.length) ? matching[0] : undefined;
      return (
        <SuggestionDiff
          lines={block?.lines ?? (text ? text.split('\n') : [])}
          target={block ? target : undefined}
          // Actions go by the block's own place in the body: a top-level block that starts on this line. Same-text
          // alternatives each get their own; a quoted or nested copy, which the parser doesn't see, gets none.
          block={blockAt(parsed, node?.position?.start.line, text)}
          fallback={<pre>{children}</pre>}
        />
      );
    },
  };
}

/** The index of the parsed block that opens on Markdown line `line` (1-based) with this text, or undefined. */
function blockAt(parsed: readonly SuggestionBlock[], line: number | undefined, text: string) {
  if (line === undefined) return undefined;
  const index = parsed.findIndex((b) => b.start === line - 1 && b.lines.join('\n') === text);
  return index < 0 ? undefined : index;
}

const sameLines = (a?: readonly string[], b?: readonly string[]) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((line, i) => line === b[i]));

/**
 * The same rendering policy for a draft preview and a saved GitHub comment. react-markdown parses on
 * every render, so the comment renders only when its text, or its suggestion's target, changes.
 *
 * `suggestion` is the lines the comment is on, when they are known for certain: its suggestion blocks render as a diff
 * against them. Without it they render as a box that says the change cannot be shown.
 */
export const CommentMarkdown = memo(function CommentMarkdown({
  children,
  suggestion,
}: {
  children: string;
  suggestion?: readonly string[];
}) {
  countRender('CommentMarkdown');
  // Every comment gets the suggestion `pre`: a block the rendered Markdown marks language-suggestion keeps its box even
  // where the parser does not see one (a quoted reply, a list item). The body is parsed only when such a block renders.
  const components = useMemo(() => suggestionComponents(children, suggestion), [children, suggestion]);
  return (
    <div className="github-comment-body select-text">
      <ReactMarkdown
        remarkPlugins={REMARK}
        rehypePlugins={REHYPE}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}, (a, b) => a.children === b.children && sameLines(a.suggestion, b.suggestion));
