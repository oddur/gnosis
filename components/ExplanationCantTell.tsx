import { useId } from 'react';
import { Markdown } from './Markdown';

/**
 * A "Can't tell" line (lib/explanation-cant-tell.ts): what the explanation could not determine, in plain words. Quiet,
 * at the end of a section's text; in the Brief, a part titled "What this can't tell you" after What it means. Nothing
 * when there are no items.
 */
export function ExplanationCantTell({
  items,
  variant = 'section',
}: {
  /** Each item's sentence, Markdown. */
  items: readonly string[] | undefined;
  variant?: 'section' | 'brief';
}) {
  const id = useId();
  const shown = (items ?? []).filter((item) => item.trim());
  if (!shown.length) return null;
  const title = variant === 'brief' ? "What this can't tell you" : "Can't tell";
  return (
    <section
      className={variant === 'brief' ? 'explanation-brief-part explanation-cant-tell-brief' : 'explanation-cant-tell'}
      aria-labelledby={`${id}-title`}
      data-cant-tell={variant}
    >
      <h3 id={`${id}-title`} className={variant === 'brief' ? undefined : 'explanation-cant-tell-title'}>
        {title}
      </h3>
      <ul className="explanation-cant-tell-list">
        {shown.map((item) => (
          <li key={item}>
            <Markdown className="reading-prose">{item}</Markdown>
          </li>
        ))}
      </ul>
    </section>
  );
}
