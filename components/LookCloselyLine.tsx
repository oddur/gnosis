import { Fragment, useRef, useState } from 'react';
import { hunkTagInfo, nextTarget, type HunkTagTarget, type LookCloselyCount } from '../lib/hunk-tags';

/**
 * The count line under an explanation's section list (lib/hunk-tags.ts `lookCloselyCounts`): "Look closely: 2 Security
 * · 1 Data · 3 API". Each name goes to the first hunk with that tag, then the next, round again. The Explanation tab
 * and the exported reader both draw it; nothing shows when no hunk has a "look closely" tag.
 */
export function LookCloselyLine({
  counts,
  scope = '',
  onJump,
}: {
  counts: readonly LookCloselyCount[];
  /** The explanation's id: another explanation starts the jumps again even with the same tags. */
  scope?: string;
  onJump?: (target: HunkTagTarget) => void;
}) {
  const jumps = useRef(new Map<string, number>());
  const [position, setPosition] = useState('');
  // Another explanation, or other tags or targets: the jumps start again, and the old position goes. Compared by
  // content, so a new array with the same tags keeps the reader's place.
  const key = JSON.stringify([scope, counts.map((count) => [count.tag, count.targets])]);
  const [keySeen, setKeySeen] = useState(key);
  if (keySeen !== key) {
    setKeySeen(key);
    setPosition('');
    jumps.current = new Map();
  }
  if (!counts.length) return null;
  return (
    <p className="look-closely-line" data-look-closely="">
      <span className="look-closely-label">Look closely:</span>{' '}
      {counts.map((count, index) => {
        const text = `${count.count} ${count.label}`;
        const go = () => {
          const done = jumps.current.get(count.tag) ?? 0;
          const target = nextTarget(count.targets, done);
          jumps.current.set(count.tag, done + 1);
          if (!target) return;
          setPosition(`${count.label} ${(done % count.targets.length) + 1} of ${count.targets.length}`);
          onJump?.(target);
        };
        return (
          <Fragment key={count.tag}>
            {index > 0 && <span aria-hidden="true"> · </span>}
            {onJump ? (
              <button
                type="button"
                className="look-closely-tag"
                data-look-tag={count.tag}
                title={`${hunkTagInfo(count.tag).meaning} Go to the ${count.count === 1 ? 'hunk' : 'next hunk'} with this tag.`}
                onClick={go}
              >
                {text}
              </button>
            ) : (
              <span className="look-closely-tag" data-look-tag={count.tag} title={hunkTagInfo(count.tag).meaning}>
                {text}
              </span>
            )}
          </Fragment>
        );
      })}
      {onJump && (
        // Always in the page, so the first jump is announced too.
        <span className="look-closely-position" role="status" data-look-position="">
          {position && (
            <>
              <span aria-hidden="true"> · </span>
              {position}
            </>
          )}
        </span>
      )}
    </p>
  );
}
