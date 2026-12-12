import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Bot } from 'lucide-react';
import { Markdown } from './Markdown';
import { Button } from './ui/button';
import { ExplanationCantTell } from './ExplanationCantTell';
import type { ExplanationBrief as Brief } from '../lib/explanation-brief';

/**
 * The Brief (lib/explanation-brief.ts) as section 0 of an explanation, in place of the Change overview. Its parts sit
 * on the sections' prose/code grid:
 * - the headline and lede across both columns;
 * - What changed (each idea with a "§ N" jump to its section), Why, What it means and What this can't tell you in the
 *   prose column;
 * - in the code column, the caller's outline ("In this explanation"), then Key takeaways, then the caller's context;
 * - the caller's overview diagrams, full width, and then its end lines (open points, shape, provenance, verification).
 * Shared by the Explanation tab (components/ExplanationReader.tsx) and the exported reader
 * (components/ExplanationSnapshotView.tsx); each renders it inside its own section 0 element.
 */
export function ExplanationBriefTop({
  brief,
  headingId,
  sectionTitles,
  text = (value) => value,
  onReadSection,
  sectionHref,
  outline,
  context,
  diagrams,
  end,
  sectionBadge,
  afterHeadline,
  cantTell,
}: {
  /** The explanation's "Can't tell" items (lib/explanation-cant-tell.ts), after What it means; none shows nothing. */
  cantTell?: readonly string[];
  /** A "What changed" idea's badge for its section: New or Rewritten since the reader last read (lib/since-read.ts). */
  sectionBadge?: (section: number) => ReactNode;
  /** Under the headline: the tab's "Since you read" strip. */
  afterHeadline?: ReactNode;
  brief: Brief;
  /** The headline's id: section 0's heading. */
  headingId: string;
  /** Section titles in order, for the "§ N" links' names. */
  sectionTitles: readonly string[];
  /** Markdown as the reader shows it: finding chips and term links in the app, already done in an export. */
  text?: (value: string) => string;
  /** A "§ N" link: go to section N in this page. */
  onReadSection: (section: number) => void;
  /** The address a "§ N" link also is, where the page has addresses (the exported reader). */
  sectionHref?: (section: number) => string;
  outline?: ReactNode;
  context?: ReactNode;
  diagrams?: ReactNode;
  end?: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <header className="explanation-brief-header" data-explanation-brief="">
        <p className="explanation-brief-eyebrow">Brief</p>
        <h2 id={headingId} className="explanation-brief-headline" tabIndex={-1}>
          {brief.headline}
        </h2>
        {afterHeadline}
        <Markdown className="reading-prose explanation-brief-lede">{text(brief.lede)}</Markdown>
      </header>
      <div className="explanation-introduction-text explanation-brief-body">
        <section className="explanation-brief-part" aria-labelledby={`${id}-changed`}>
          <h3 id={`${id}-changed`}>What changed</h3>
          <ol className="explanation-brief-ideas">
            {brief.whatChanged.map((idea, index) => (
              <li key={index} data-brief-idea={idea.section}>
                <div className="explanation-brief-idea-head">
                  <h4>{idea.title}</h4>
                  {sectionBadge?.(idea.section)}
                  <BriefSectionLink
                    section={idea.section}
                    title={sectionTitles[idea.section - 1]}
                    href={sectionHref?.(idea.section)}
                    onRead={onReadSection}
                  />
                </div>
                <Markdown className="reading-prose">{text(idea.text)}</Markdown>
              </li>
            ))}
          </ol>
        </section>
        <section className="explanation-brief-part" aria-labelledby={`${id}-why`}>
          <h3 id={`${id}-why`}>Why</h3>
          <Markdown className="reading-prose">{text(brief.why)}</Markdown>
        </section>
        <section className="explanation-brief-part" aria-labelledby={`${id}-means`}>
          <h3 id={`${id}-means`}>What it means</h3>
          <Markdown className="reading-prose">{text(brief.whatItMeans)}</Markdown>
        </section>
        <ExplanationCantTell items={cantTell?.map(text)} variant="brief" />
      </div>
      <div className="explanation-overview-aside">
        {outline}
        <section className="explanation-brief-takeaways" aria-labelledby={`${id}-takeaways`}>
          <h3 id={`${id}-takeaways`}>Key takeaways</h3>
          <Markdown className="reading-prose">{brief.takeaways.map((item) => `- ${text(item)}`).join('\n')}</Markdown>
        </section>
        {context}
      </div>
      {diagrams}
      {end && <div className="explanation-brief-end">{end}</div>}
    </>
  );
}

/** "§ N": a jump to section N in the same page, named by the section's title. */
function BriefSectionLink({
  section,
  title,
  href,
  onRead,
}: {
  section: number;
  title?: string;
  href?: string;
  onRead: (section: number) => void;
}) {
  // The name starts with the visible text (WCAG 2.5.3).
  const label = `§ ${section}${title ? `: ${title}` : ''}`;
  return href ? (
    <a
      className="explanation-brief-section-link"
      data-brief-section={section}
      aria-label={label}
      title={label}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onRead(section);
      }}
    >
      § {section}
    </a>
  ) : (
    <button
      type="button"
      className="explanation-brief-section-link"
      data-brief-section={section}
      aria-label={label}
      title={label}
      onClick={() => onRead(section)}
    >
      § {section}
    </button>
  );
}

/** As src/brief-service.ts returns it. */
export type WriteBriefOutcome =
  | { status: 'written' }
  | { status: 'unavailable'; reason: string }
  | { status: 'skipped'; reason: string }
  | { status: 'cancelled' };

/** How long the line waits for the explanation to load again after a run before it offers Write Brief again. */
const RELOAD_WAIT_MS = 5000;

/**
 * The quiet line under the Change overview when an explanation of two or more sections has no Brief: why ("No Brief:
 * the reason" for one that failed), and Write Brief, which runs the Brief pass alone on the saved explanation
 * (src/brief-service.ts). The explanation reloads when it is saved; until then the line says it is writing, with
 * Cancel. Shown only with Settings › Review › "Write a Brief" on.
 */
export function WriteBriefOffer({
  reason,
  write,
  cancel,
  revision,
}: {
  /** Why the saved Brief failed; none for an explanation saved without one. */
  reason?: string;
  write: () => Promise<WriteBriefOutcome>;
  cancel?: () => void;
  /** The explanation on screen: once it loads again after a run, the line is ready for another. */
  revision?: unknown;
}) {
  // `saved`: the run saved its outcome and the explanation is loading again; Write Brief stays off until it has.
  const [state, setState] = useState<'idle' | 'writing' | 'saved'>('idle');
  const [error, setError] = useState('');
  const cancelled = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    []
  );
  // The explanation loaded again: its own line now says what the run saved, so the run's status goes.
  useEffect(() => {
    setState((current) => (current === 'saved' ? 'idle' : current));
    setError('');
  }, [revision]);
  // No new explanation arrived (a reader that does not reload): offer Write Brief again.
  useEffect(() => {
    if (state !== 'saved') return;
    const timer = setTimeout(() => setState('idle'), RELOAD_WAIT_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const start = () => {
    cancelled.current = false;
    setError('');
    setState('writing');
    write().then(
      (outcome) => {
        if (!mounted.current) return;
        if (outcome.status === 'cancelled' || outcome.status === 'skipped') {
          setState('idle');
          if (outcome.status === 'skipped') setError(outcome.reason);
          return;
        }
        setState('saved');
        if (outcome.status === 'unavailable') setError(`Still no Brief: ${outcome.reason}`);
      },
      (failure: unknown) => {
        if (!mounted.current) return;
        setState('idle');
        if (cancelled.current) return;
        setError(
          failure instanceof Error
            ? failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
            : String(failure)
        );
      }
    );
  };
  const writing = state === 'writing';
  const busy = state !== 'idle';
  return (
    <div className="explanation-brief-offer" data-brief-offer={reason ? 'failed' : 'missing'}>
      <p className="explanation-brief-offer-text" title={reason}>
        {reason ? (
          <>
            <span className="explanation-brief-offer-label">No Brief:</span> {reason}
          </>
        ) : (
          'Write a Brief for this explanation'
        )}
      </p>
      <div className="explanation-brief-offer-actions">
        <Button size="sm" variant="outline" onClick={start} disabled={busy} data-write-brief="">
          <Bot size={16} aria-hidden="true" />
          {writing ? 'Writing Brief…' : 'Write Brief'}
        </Button>
        {writing && cancel && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              cancelled.current = true;
              cancel();
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      <p className="explanation-brief-offer-status" role="status">
        {writing ? 'Writing the Brief. It also shows in Activity.' : error || (state === 'saved' ? 'Brief written. Loading it…' : '')}
      </p>
    </div>
  );
}
