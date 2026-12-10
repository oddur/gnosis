import { useId, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { Markdown } from './Markdown';
import type { ExplanationBrief as Brief, ExplanationView } from '../lib/explanation-brief';

/**
 * The Brief (lib/explanation-brief.ts): the explanation as one page of prose for a reader who does not read the code.
 * A reading layout, with no code column: the headline as the page's title, the lede, What changed (each idea links to
 * its section in Full), Why, What it means and Key takeaways, with the overview's architecture map when it has one.
 * Shared by the Explanation tab (components/ExplanationReader.tsx) and the exported reader
 * (components/ExplanationSnapshotView.tsx).
 */
export function ExplanationBriefView({
  brief,
  sectionTitles,
  map,
  text = (value) => value,
  onReadSection,
  sectionHref,
}: {
  brief: Brief;
  /** Section titles in order, for the "Read section N" links. */
  sectionTitles: readonly string[];
  /** The overview's architecture map, drawn by the caller with the overview's diagram stack. */
  map?: ReactNode;
  /** Markdown as the reader shows it: finding chips and term links in the app, already done in an export. */
  text?: (value: string) => string;
  onReadSection: (section: number) => void;
  /** The link a "Read section N" button also is, where the page has addresses (the exported reader). */
  sectionHref?: (section: number) => string;
}) {
  const id = useId();
  return (
    <article className="explanation-brief" aria-labelledby={`${id}-headline`} data-explanation-brief="">
      <header className="explanation-brief-header">
        <p className="explanation-brief-eyebrow">Brief</p>
        <h1 id={`${id}-headline`} className="explanation-brief-headline" tabIndex={-1}>
          {brief.headline}
        </h1>
        <Markdown className="reading-prose explanation-brief-lede">{text(brief.lede)}</Markdown>
      </header>
      {map && <div className="explanation-brief-map">{map}</div>}
      <section className="explanation-brief-part" aria-labelledby={`${id}-changed`}>
        <h2 id={`${id}-changed`}>What changed</h2>
        <ol className="explanation-brief-ideas">
          {brief.whatChanged.map((idea, index) => (
            <li key={index} data-brief-idea={idea.section}>
              <h3>{idea.title}</h3>
              <Markdown className="reading-prose">{text(idea.text)}</Markdown>
              <BriefSectionLink
                section={idea.section}
                title={sectionTitles[idea.section - 1]}
                href={sectionHref?.(idea.section)}
                onRead={onReadSection}
              />
            </li>
          ))}
        </ol>
      </section>
      <section className="explanation-brief-part" aria-labelledby={`${id}-why`}>
        <h2 id={`${id}-why`}>Why</h2>
        <Markdown className="reading-prose">{text(brief.why)}</Markdown>
      </section>
      <section className="explanation-brief-part" aria-labelledby={`${id}-means`}>
        <h2 id={`${id}-means`}>What it means</h2>
        <Markdown className="reading-prose">{text(brief.whatItMeans)}</Markdown>
      </section>
      <section className="explanation-brief-part explanation-brief-takeaways" aria-labelledby={`${id}-takeaways`}>
        <h2 id={`${id}-takeaways`}>Key takeaways</h2>
        <Markdown className="reading-prose">{brief.takeaways.map((item) => `- ${text(item)}`).join('\n')}</Markdown>
      </section>
    </article>
  );
}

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
  const label = `Read section ${section}`;
  const content = (
    <>
      <span>
        {label}
        {title && <span className="explanation-brief-link-title">: {title}</span>}
      </span>
      <ArrowRight size={14} aria-hidden="true" />
    </>
  );
  return href ? (
    <a
      className="explanation-brief-link"
      href={href}
      data-brief-section={section}
      onClick={(event) => {
        event.preventDefault();
        onRead(section);
      }}
    >
      {content}
    </a>
  ) : (
    <button type="button" className="explanation-brief-link" data-brief-section={section} onClick={() => onRead(section)}>
      {content}
    </button>
  );
}

/**
 * Brief · Full, at the top of the Explanation tab and the exported reader. Without a Brief (one that failed its
 * checks), Brief is disabled and says why: "Brief unavailable".
 */
export function ExplanationViewToggle({
  view,
  onChange,
  unavailable,
}: {
  view: ExplanationView;
  onChange: (view: ExplanationView) => void;
  /** Why there is no Brief, when one was wanted. */
  unavailable?: string;
}) {
  const id = useId();
  const options: { value: ExplanationView; label: string }[] = [
    { value: 'brief', label: 'Brief' },
    { value: 'full', label: 'Full' },
  ];
  const enabled = (value: ExplanationView) => value === 'full' || !unavailable;
  return (
    <div className="explanation-view-toggle" data-explanation-view-toggle="">
      <span id={`${id}-label`} className="sr-only">
        Explanation view
      </span>
      <div className="explanation-view-switch" role="radiogroup" aria-labelledby={`${id}-label`}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={view === option.value}
            aria-disabled={!enabled(option.value) || undefined}
            aria-describedby={!enabled(option.value) ? `${id}-unavailable` : undefined}
            tabIndex={view === option.value ? 0 : -1}
            data-view={option.value}
            title={!enabled(option.value) ? unavailable : undefined}
            onClick={() => {
              if (enabled(option.value)) onChange(option.value);
            }}
            onKeyDown={(event) => {
              const step =
                event.key === 'ArrowRight' || event.key === 'ArrowDown'
                  ? 1
                  : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                    ? -1
                    : 0;
              if (!step) return;
              event.preventDefault();
              const index = options.findIndex((item) => item.value === view);
              const next = options[(index + step + options.length) % options.length];
              if (!enabled(next.value)) return;
              onChange(next.value);
              event.currentTarget.parentElement
                ?.querySelectorAll<HTMLButtonElement>('[role=radio]')
                [options.indexOf(next)]?.focus();
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
      {unavailable && (
        <span id={`${id}-unavailable`} className="explanation-view-unavailable" data-brief-unavailable="" title={unavailable}>
          <strong>Brief unavailable</strong>
          <span className="explanation-view-unavailable-reason">{unavailable}</span>
        </span>
      )}
    </div>
  );
}
