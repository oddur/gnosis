import { createContext, useContext, useId, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { X } from 'lucide-react';
import type { ExplanationTerm, ExplanationTerms } from '../lib/explanation-terms';

/**
 * The explanation's terms (lib/explanation-terms.ts) for the term links in its Markdown. Without it, or for an id it
 * does not define, a term reads as plain text: fail closed.
 */
export interface TermSource {
  terms: ExplanationTerms;
  /** The reader section that defines a term, by section id: its number and title, for the definition's link. */
  section?: (sectionId: string) => { index: number; title: string } | undefined;
  /** Go to a section, by its number in the reader. */
  openSection?: (index: number) => void;
}
export const TermContext = createContext<TermSource | null>(null);
/** The section a term link sits in, so its definition does not link to the section the reader is already in. */
export const TermSectionContext = createContext<string | undefined>(undefined);

/**
 * A defined term in the text: a dotted-underline button that shows its definition in a popover on hover, keyboard focus
 * or click (after the Review Studio's definitions, styled with the workbench tokens). The popover stays open while the
 * pointer is on it, Escape or Close dismisses it, and focus returns to the term. Enter or the down arrow moves into an
 * open definition; Tab from the term reaches it too.
 */
export function TermReference({ id, children }: { id: string; children: ReactNode }) {
  const source = useContext(TermContext);
  const current = useContext(TermSectionContext);
  const triggerId = useId();
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  // Focus that comes back to the term as its definition closes must not open it again.
  const returning = useRef(false);
  const definition: ExplanationTerm | undefined =
    source && Object.hasOwn(source.terms, id) ? source.terms[id] : undefined;
  if (!definition) return <>{children}</>;
  const home = definition.sectionId && definition.sectionId !== current ? source?.section?.(definition.sectionId) : undefined;
  const enter = () => popup.current?.querySelector<HTMLElement>('button, a[href]')?.focus();
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && popup.current?.contains(document.activeElement)) returning.current = true;
        setOpen(next);
      }}
      triggerId={triggerId}
    >
      <Popover.Trigger
        id={triggerId}
        openOnHover
        delay={250}
        closeDelay={200}
        className="explanation-term"
        data-term={id}
        onFocus={(event) => {
          // Keyboard focus shows the definition; a click's focus is handled by the click.
          if (returning.current) returning.current = false;
          else if (event.currentTarget.matches(':focus-visible')) setOpen(true);
        }}
        onBlur={(event) => {
          returning.current = false;
          // Focus moved on, not into the definition: close it, as Escape would. Tab from the term passes through Base
          // UI's focus guard on its way into the definition; that is not leaving.
          const next = event.relatedTarget;
          if (
            open &&
            next instanceof Element &&
            !next.closest('[data-base-ui-focus-guard]') &&
            !popup.current?.contains(next)
          )
            setOpen(false);
        }}
        onKeyDown={(event) => {
          if (!open || (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'ArrowDown')) return;
          // Open already: Enter, Space and the down arrow move into the definition instead of closing it.
          event.preventDefault();
          enter();
        }}
        onKeyUp={(event) => {
          if (open && event.key === ' ') event.preventDefault();
        }}
      >
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={6} collisionPadding={12} className="explanation-term-positioner">
          <Popover.Popup ref={popup} className="explanation-term-popup" initialFocus={false} data-term={id}>
            <div className="explanation-term-heading">
              <Popover.Title className="explanation-term-name" render={<p />}>{definition.name}</Popover.Title>
              <Popover.Close className="explanation-term-close" aria-label="Close definition">
                <X size={14} aria-hidden="true" />
              </Popover.Close>
            </div>
            <Popover.Description className="explanation-term-text">{definition.text}</Popover.Description>
            {home && source?.openSection && (
              <button
                type="button"
                className="explanation-term-section"
                onClick={() => {
                  setOpen(false);
                  source.openSection?.(home.index);
                }}
              >
                Defined in section {home.index}: {home.title}
              </button>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The overview's compact glossary: every term, by name, with the section that defines it. */
export function ExplanationGlossary({ source }: { source: TermSource }) {
  const entries = Object.entries(source.terms).sort(([, a], [, b]) => a.name.localeCompare(b.name));
  if (!entries.length) return null;
  return (
    <details className="explanation-context explanation-glossary">
      <summary>
        Glossary · {entries.length} {entries.length === 1 ? 'term' : 'terms'}
      </summary>
      <dl>
        {entries.map(([id, term]) => {
          const home = term.sectionId ? source.section?.(term.sectionId) : undefined;
          return (
            <div key={id} className="explanation-glossary-entry" data-term={id}>
              <dt>{term.name}</dt>
              <dd>
                {term.text}
                {home && source.openSection && (
                  <>
                    {' '}
                    <button type="button" className="explanation-term-section" onClick={() => source.openSection?.(home.index)}>
                      Section {home.index}
                    </button>
                  </>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </details>
  );
}
