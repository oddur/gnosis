import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { NO_SYMBOLS, createSymbolResolver, type SymbolLinkTarget, type SymbolResolver } from '../lib/symbol-links';
export { symbolLinkKind } from '../lib/symbol-links';
import {
  subscribeSymbolLinks,
  symbolLinkFiles,
  reviveSymbolLinks,
  symbolLinksVersion,
  withdrawSymbolLinks,
} from '../lib/symbol-link-store';
import { symbolLinkIndex, type SymbolLinkChanges } from '../lib/symbol-link-index';
import { subscribeReveal } from '../lib/symbol-reveal';
import { knownDefinitionKind, treeSymbolKind } from '../lib/tree-symbols';
import { kindNoun } from '../lib/hunk-scopes';
import type { DefinitionKind } from '../lib/syntax-scope';
import { LUCIDE } from './symbol-kind-glyphs';

/**
 * Symbol links in review text (lib/symbol-links.ts): an inline code span that names a symbol this PR changes is a link
 * to it. A PR view provides the scope (what resolves, and where a click goes); the Explanation narrows `open` to its own
 * sections first. Outside a scope, or before Changes knows a file's symbols, a span is plain code, and it turns into a
 * link in place once they land: the same code, so nothing moves.
 */
export interface SymbolLinkScope {
  resolver: SymbolResolver;
  open: (target: SymbolLinkTarget) => void;
}

export const SymbolLinkContext = createContext<SymbolLinkScope | undefined>(undefined);
/**
 * Inside a Markdown link: inline code there is part of the link's text, so it never becomes a link of its own. The
 * value is the kind of symbol the link goes to, when its page says so (an exported symbol link, `symbolLinkKind`).
 */
const InLink = createContext<false | { kind?: DefinitionKind }>(false);
/** Wraps a Markdown link's text (Markdown.tsx, CommentMarkdown.tsx). */
export const InLinkText = ({ kind, children }: { kind?: DefinitionKind; children: ReactNode }) => (
  <InLink.Provider value={{ kind }}>{children}</InLink.Provider>
);

/**
 * Pages whose Markdown links to symbols carry their kind in the link's title (the exported reader,
 * lib/explanation-snapshot-symbols.ts): which links are symbol targets there. Elsewhere a link's title is only a title:
 * no glyph comes from text a writer chose.
 */
export const SymbolKindTitles = createContext<((href: string) => boolean) | undefined>(undefined);
/** A symbol in words, for its link's name and tooltip: "struct DeveloperPlayers", or the name alone without a kind. */
export const spokenSymbolName = (name: string, kind: DefinitionKind | undefined) => (kind ? `${kindNoun(kind)} ${name}` : name);

const glyphs = new Map<DefinitionKind, string>();
/** A kind's glyph as a mask image: the tree's own icon (components/symbol-kind-glyphs.ts) for that kind. */
function glyphMask(kind: DefinitionKind): string {
  let mask = glyphs.get(kind);
  if (!mask) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LUCIDE[treeSymbolKind(kind)]}</svg>`;
    glyphs.set(kind, (mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`));
  }
  return mask;
}

/**
 * The glyph of a symbol's kind at the start of its code chip. An empty inline box painted through a mask: no text, so a
 * copy of the chip is the name alone, and no wrap opportunity between it and the name, so the two never part at a line
 * end; inline, so the line keeps its height (globals.css `.symbol-kind-icon`).
 */
export const SymbolKindIcon = ({ kind }: { kind: DefinitionKind }) => (
  <span className="symbol-kind-icon" data-symbol-kind={kind} aria-hidden="true" style={{ maskImage: glyphMask(kind), WebkitMaskImage: glyphMask(kind) }} />
);

/**
 * The links of one review subject: what Changes published for `scope`, and `open` for a click. The scope owns what was
 * published: it lasts while the PR view shows, whichever of its tabs does (lib/symbol-link-store.ts).
 */
export function SymbolLinkProvider({
  scope,
  open,
  changes,
  children,
}: {
  scope: string;
  open: (target: SymbolLinkTarget) => void;
  /**
   * The PR's changed files, read from its patches wherever links show (lib/symbol-link-index.ts): with them, links do
   * not wait for the Changes tab, which then only adds outlines. Without them, what Changes published.
   */
  changes?: SymbolLinkChanges;
  children: ReactNode;
}) {
  const subscribe = useCallback((listener: () => void) => subscribeSymbolLinks(scope, listener), [scope]);
  const version = useSyncExternalStore(subscribe, () => symbolLinksVersion(scope));
  // Hidden (an app tab's <Activity>) or gone, the PR view's links go; shown again, they come back, though Changes may
  // still be hidden in its own tab and publish nothing (lib/symbol-link-store.ts).
  useEffect(() => {
    reviveSymbolLinks(scope);
    return () => withdrawSymbolLinks(scope);
  }, [scope]);
  // ⌘ held on its own underlines every link on screen (lib/symbol-reveal.ts): the page listens while a PR view does.
  useEffect(() => subscribeReveal(() => {}), []);
  // A parse that lands without changing what resolves keeps the resolver, so no span renders again for it.
  const last = useRef<SymbolResolver>(NO_SYMBOLS);
  const resolver = useMemo(() => {
    const published = symbolLinkFiles(scope);
    const known = changes ? symbolLinkIndex(changes, published) : published;
    const next = createSymbolResolver(known.files, known.complete, known.paths, known.unreadNames);
    if (next.signature === last.current.signature) return last.current;
    last.current = next;
    return next;
  }, [scope, version, changes]);
  const latest = useRef(open);
  latest.current = open;
  const value = useMemo<SymbolLinkScope>(() => ({ resolver, open: (target) => latest.current(target) }), [resolver]);
  return <SymbolLinkContext.Provider value={value}>{children}</SymbolLinkContext.Provider>;
}

/** The scope inside it, with `open` tried first: it returns false to leave the click to the outer scope. */
export function SymbolLinkOverride({
  open,
  children,
}: {
  open: (target: SymbolLinkTarget) => boolean;
  children: ReactNode;
}) {
  const outer = useContext(SymbolLinkContext);
  const latest = useRef(open);
  latest.current = open;
  const value = useMemo<SymbolLinkScope | undefined>(
    () =>
      outer && {
        resolver: outer.resolver,
        open: (target) => {
          if (!latest.current(target)) outer.open(target);
        },
      },
    [outer]
  );
  return <SymbolLinkContext.Provider value={value}>{children}</SymbolLinkContext.Provider>;
}

/** The text of an inline code span, when it is one plain string: a block's text ends with its newline. */
export const inlineCodeText = (children: ReactNode, className?: string) =>
  !className && typeof children === 'string' && !children.includes('\n') ? children : undefined;

/**
 * An inline code span: a link to the changed symbol it names, else the code as it was. The link keeps the code's look;
 * hover and focus underline it (globals.css `.symbol-link`).
 */
export function SymbolCode({
  text,
  className,
  codeProps,
  children,
}: {
  text: string | undefined;
  className?: string;
  /** More of the code element's attributes, such as chat's `data-markdown`. */
  codeProps?: ComponentProps<'code'>;
  children: ReactNode;
}) {
  const links = useContext(SymbolLinkContext);
  const inLink = useContext(InLink);
  const target = text === undefined || inLink ? undefined : links?.resolver.resolve(text);
  // A glyph only for a symbol whose kind is known: a resolved link's, or an exported link's (`symbolLinkKind`).
  const kind = knownDefinitionKind(inLink ? inLink.kind : links && target?.kind);
  const code = (
    <code {...codeProps} className={className}>
      {kind && text !== undefined && <SymbolKindIcon kind={kind} />}
      {children}
    </code>
  );
  if (!links || !target) return code;
  const label = `Go to ${spokenSymbolName(target.name, kind)} in ${target.path}`;
  return (
    <button
      type="button"
      className="symbol-link"
      aria-label={label}
      title={label}
      data-symbol-link={target.id}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        links.open(target);
      }}
    >
      {code}
    </button>
  );
}
