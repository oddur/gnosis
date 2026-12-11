import { Fragment, useRef } from 'react';
import { hunkTagInfo, nextTarget, type HunkTagTarget, type LookCloselyCount } from '../lib/hunk-tags';

/**
 * The count line under an explanation's section list (lib/hunk-tags.ts `lookCloselyCounts`): "Look closely: 2 Security
 * · 1 Data · 3 API". Each name goes to the first hunk with that tag, then the next, round again. The Explanation tab
 * and the exported reader both draw it; nothing shows when no hunk has a "look closely" tag.
 */
export function LookCloselyLine({ counts, onJump }: { counts: readonly LookCloselyCount[]; onJump?: (target: HunkTagTarget) => void }) {
  const jumps = useRef(new Map<string, number>());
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
          if (target) onJump?.(target);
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
    </p>
  );
}
