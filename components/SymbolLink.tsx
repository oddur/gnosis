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
import {
  subscribeSymbolLinks,
  symbolLinkFiles,
  reviveSymbolLinks,
  symbolLinksVersion,
  withdrawSymbolLinks,
} from '../lib/symbol-link-store';
import { symbolLinkIndex, type SymbolLinkChanges } from '../lib/symbol-link-index';
import { subscribeReveal } from '../lib/symbol-reveal';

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
/** Inside a Markdown link: inline code there is part of the link's text, so it never becomes a link of its own. */
const InLink = createContext(false);
/** Wraps a Markdown link's text (Markdown.tsx, CommentMarkdown.tsx). */
export const InLinkText = ({ children }: { children: ReactNode }) => (
  <InLink.Provider value>{children}</InLink.Provider>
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
  const code = (
    <code {...codeProps} className={className}>
      {children}
    </code>
  );
  if (!links || !target) return code;
  const label = `Go to ${target.name} in ${target.path}`;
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
