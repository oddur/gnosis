import { publishDiffAppearance } from '../lib/use-diff-appearance';
import type { Preferences } from '../lib/types';
import { useId } from 'react';
import { Popover } from 'radix-ui';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from './ui/button';
import { DEFAULT_DIFF_APPEARANCE, diffContextLines, noiseFilterOf, type DiffAppearance } from '@/lib/review-diff';
import { DEFAULT_SWITCHES, ownSwitchesAfter, savedSwitches, type NoiseSwitch, type SavedNoiseSwitches } from '@/lib/noise-switches';
import { DIFF_LAYOUT_KEYS } from '@/lib/diff-layout';
import { SINCE_VIEWED_KEYS } from '@/lib/since-viewed-nav';
import { anchorReader } from '@/lib/quiet-changes';
import { NoiseSwitchesOptions } from './QuietChanges';

const inlineDescriptions: Record<DiffAppearance['inline'], string> = {
  'word-alt': 'Highlights whole words using enhanced matching.',
  word: 'Highlights changed words within each line.',
  'word-line': 'Highlights one region from the first change to the last on each line.',
  char: 'Highlights individual characters that changed.',
  none: 'Shows changed lines without highlights inside them.',
};

export function DiffAppearanceMenu({
  value,
  onChange,
  layout,
  onLayoutChange,
  repository,
  counts,
  hidden,
}: {
  /** Noise switches this PR's repository sets (Settings › Repositories): they show, and change only there. */
  repository?: SavedNoiseSwitches;
  /** Changed lines each noise switch would hide in this view. */
  counts?: Partial<Record<NoiseSwitch, number>>;
  /** Changed lines the noise switches hide in this view now. */
  hidden?: number;
  layout: Preferences['diffLayout'];
  onLayoutChange: (layout: Preferences['diffLayout']) => void;
  value: DiffAppearance;
  onChange: (value: DiffAppearance) => void;
}) {
  const descriptionId = useId();
  const contextDescriptionId = useId();
  const layoutDescriptionId = useId();
  const sinceDescriptionId = useId();
  const tokensDescriptionId = useId();
  const noise = noiseFilterOf(value, repository);
  const change = (next: DiffAppearance) => {
    publishDiffAppearance(next);
    onChange(next);
  };
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          size="sm"
          variant="ghost"
          title="Diff appearance"
          className="data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
        >
          <SlidersHorizontal className="size-3.5" />
          <span className="toolbar-label">Diff appearance</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          aria-label="Diff appearance"
          className="z-50 w-80 max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-md border bg-popover p-4 text-popover-foreground shadow-md"
        >
          <h3 className="font-semibold text-sm mb-1">Diff appearance</h3>
          <p className="text-xs text-muted-foreground mb-4">Applies to all diffs. Saved automatically.</p>
          <div className="space-y-3 text-sm">
            <div>
              <label className="flex items-center justify-between gap-3">
                Layout
                <select
                  aria-label="Diff layout"
                  aria-describedby={layoutDescriptionId}
                  className="rounded border bg-background px-2 py-1"
                  value={layout}
                  onChange={(e) => onLayoutChange(e.target.value as Preferences['diffLayout'])}
                >
                  <option value="unified">Unified</option>
                  <option value="split">Split</option>
                </select>
              </label>
              <p id={layoutDescriptionId} className="diff-layout-hint text-xs text-muted-foreground leading-relaxed mt-1">
                Press <kbd className="kbd">{DIFF_LAYOUT_KEYS.toggle}</kbd> to switch, or{' '}
                <kbd className="kbd">{DIFF_LAYOUT_KEYS.unified}</kbd> and <kbd className="kbd">{DIFF_LAYOUT_KEYS.split}</kbd>{' '}
                to choose.
              </p>
            </div>
            <div>
              <label className="flex items-center justify-between gap-3">
                Show surrounding lines
                <select
                  aria-label="Show surrounding lines"
                  aria-describedby={contextDescriptionId}
                  className="rounded border bg-background px-2 py-1"
                  value={diffContextLines(value)}
                  onChange={(e) => change({ ...value, contextLines: Number(e.target.value) })}
                >
                  {[1, 3, 5, 10, 20, 50].map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
              </label>
              <p id={contextDescriptionId} className="text-xs text-muted-foreground leading-relaxed mt-1">
                Lines before and after each change, where available. Changes shows up to the 3 that GitHub sends;
                reveal more from any gap in the diff.
              </p>
            </div>
            <label className="flex items-center justify-between gap-3">
              Change indicators
              <select
                className="rounded border bg-background px-2 py-1"
                value={value.indicators}
                onChange={(e) => change({ ...value, indicators: e.target.value as DiffAppearance['indicators'] })}
              >
                <option value="classic">+ / − signs</option>
                <option value="bars">Bars</option>
                <option value="none">None</option>
              </select>
            </label>
            <label className="flex items-center justify-between gap-3">
              Inline changes
              <select
                className="rounded border bg-background px-2 py-1"
                value={value.inline}
                aria-describedby={descriptionId}
                onChange={(e) => change({ ...value, inline: e.target.value as DiffAppearance['inline'] })}
              >
                <option value="word-alt">Word-Alt</option>
                <option value="word">Word</option>
                <option value="word-line">Word-Line</option>
                <option value="char">Character</option>
                <option value="none">None</option>
              </select>
            </label>
            <p id={descriptionId} className="text-xs text-muted-foreground leading-relaxed">
              {inlineDescriptions[value.inline]}
            </p>
            <div>
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                Syntax tokens
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--ring)]"
                  aria-describedby={tokensDescriptionId}
                  data-syntax-tokens-toggle
                  disabled={value.inline === 'none'}
                  checked={value.inline !== 'none' && value.syntaxTokens !== false}
                  onChange={(e) => change({ ...value, syntaxTokens: e.target.checked })}
                />
              </label>
              <p id={tokensDescriptionId} className="text-xs text-muted-foreground leading-relaxed mt-1">
                Highlights only the code tokens that changed, even when a line was split or joined. Where Gnosis can't
                read the language, lines use the inline mode above.
              </p>
            </div>
            {(
              [
                ['backgrounds', 'Line backgrounds'],
                ['wrap', 'Wrap long lines'],
                ['lineNumbers', 'Line numbers'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between gap-3 cursor-pointer">
                {label}
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--ring)]"
                  checked={value[key]}
                  onChange={(e) => change({ ...value, [key]: e.target.checked })}
                />
              </label>
            ))}
            <div>
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                Since you viewed
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--ring)]"
                  aria-describedby={sinceDescriptionId}
                  checked={value.sinceViewed !== false}
                  onChange={(e) => change({ ...value, sinceViewed: e.target.checked })}
                />
              </label>
              <p id={sinceDescriptionId} className="text-xs text-muted-foreground leading-relaxed mt-1">
                When a file changed after you marked it viewed, marks the lines that changed since. Press{' '}
                <kbd className="kbd">{SINCE_VIEWED_KEYS.next}</kbd> to go to the next.
              </p>
            </div>
            <div className="pt-3 border-t">
              <NoiseSwitchesOptions
                filter={noise}
                counts={counts}
                hidden={hidden}
                repository={repository}
                compact
                onChange={(next) => {
                  anchorReader();
                  change({ ...value, hide: ownSwitchesAfter(next, value, repository) });
                }}
              />
            </div>
          </div>
          <Button variant="ghost" size="sm" className="mt-4" onClick={() => change({ ...DEFAULT_DIFF_APPEARANCE, hide: savedSwitches(DEFAULT_SWITCHES) })}>
            Reset appearance
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
