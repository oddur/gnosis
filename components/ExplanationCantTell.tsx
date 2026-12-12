import { useId } from 'react';
import { Markdown } from './Markdown';

/**
 * A "Can't tell" line (lib/explanation-cant-tell.ts): what the explanation could not determine, in plain words.
 * - `section`: quiet, at the end of a section's text, titled "Can't tell".
 * - `brief`: a part of the Brief titled "What this can't tell you", after What it means.
 * - `overview`: the same items without a Brief, quiet, in the Change overview or after a single section's text.
 * Nothing when there are no items.
 */
export function ExplanationCantTell({
  items,
  variant = 'section',
}: {
  /** Each item's sentence, Markdown. */
  items: readonly string[] | undefined;
  variant?: 'section' | 'brief' | 'overview';
}) {
  const id = useId();
  const shown = (items ?? []).filter((item) => item.trim());
  if (!shown.length) return null;
  const title = variant === 'section' ? "Can't tell" : "What this can't tell you";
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
        {shown.map((item, index) => (
          <li key={index}>
            <Markdown className="reading-prose">{item}</Markdown>
          </li>
        ))}
      </ul>
    </section>
  );
}
