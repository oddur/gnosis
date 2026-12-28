import { useId, useState } from 'react';
import { Popover } from 'radix-ui';
import { ChevronRight, EyeOff, Info } from 'lucide-react';
import { Button } from './ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { anySwitchOn, NOISE_SWITCHES, type NoiseSwitch, type NoiseSwitches, type SavedNoiseSwitches } from '../lib/noise-switches';
import { QUIET_CHANGES_KEY } from '../lib/quiet-changes';
import { QUIET_KINDS, quietKindInfo } from '../lib/quiet-changes-header';
import { levelOf } from '../lib/noise-levels';
import { NoiseLevelSlider } from './NoiseLevelSlider';
import { readingSentence, type LedgerEntry, type ReadingLoad } from '../lib/reading-load';

export { QUIET_KINDS };

const lines = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'line' : 'lines'}`;

/**
 * The noise level slider and, under it, the noise switches (lib/noise-levels.ts, lib/noise-switches.ts), in Diff
 * appearance, the Hidden list and Settings. The slider sets every switch to a level in one move; the switches, folded
 * under it, each have their one-line description, an info tooltip, and, where the view knows it, how many changed lines
 * it would hide here. A switch the repository sets (Settings › Repositories) shows its value and says so.
 */
export function NoiseSwitchesOptions({
  filter,
  counts,
  hidden,
  scope = 'PR',
  repository,
  onChange,
  heading = 'Hide noise',
  compact,
}: {
  filter: NoiseSwitches;
  /** Changed lines each switch would hide here, on or off. */
  counts?: Partial<Record<NoiseSwitch, number>>;
  /** Changed lines the switches hide here now, for the slider. */
  hidden?: number;
  /** Where the counts are from: "in this PR", "in this file". */
  scope?: 'PR' | 'file';
  /** Switches the repository sets, by setting key: shown, not changed here. */
  repository?: SavedNoiseSwitches;
  onChange: (next: NoiseSwitches) => void;
  heading?: string;
  /** The slider's smaller form, for a popover. */
  compact?: boolean;
}) {
  const descriptionId = useId();
  // The switches fold under the slider; a reader whose switches are their own mix sees them open.
  const [open, setOpen] = useState(() => levelOf(filter) === 'custom');
  const fixed = NOISE_SWITCHES.filter((info) => typeof repository?.[info.key] === 'boolean').length;
  const allFixed = NOISE_SWITCHES.every((info) => info.id === 'moves' || typeof repository?.[info.key] === 'boolean');
  const note = allFixed
    ? 'This repository sets its own level in Settings › Repositories.'
    : fixed
      ? `This repository sets ${fixed === 1 ? '1 switch' : `${fixed} switches`} in Settings › Repositories.`
      : undefined;
  return (
    <TooltipProvider>
      <div className="noise-switches" role="group" aria-label={heading} aria-describedby={descriptionId}>
        <NoiseLevelSlider filter={filter} onChange={onChange} hidden={hidden} scope={scope} disabled={allFixed} note={note} compact={compact} label={heading} />
        <details className="noise-switch-details" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-noise-switch-details="">
          <summary className="noise-switch-summary">
            <ChevronRight className="noise-switch-chevron" size={12} aria-hidden="true" />
            Each switch
          </summary>
        <ul className="noise-switch-list">
          {QUIET_KINDS.map(({ id, key, label, description, detail, Icon }) => {
            const fixed = typeof repository?.[key] === 'boolean';
            const count = counts?.[id];
            return (
              <li key={id} className="noise-switch" data-noise-switch-row={id}>
                <label className="noise-switch-label" data-disabled={fixed || undefined}>
                  <Icon className="noise-switch-icon" size={14} aria-hidden="true" />
                  <span className="noise-switch-text">
                    <span className="noise-switch-name">{label}</span>
                    <span className="noise-switch-description">{description}</span>
                    {(count !== undefined || fixed) && (
                      <span className="noise-switch-meta">
                        {count !== undefined && (
                          <span className="noise-switch-count" data-noise-count={id}>
                            {lines(count)} in this {scope}
                          </span>
                        )}
                        {count !== undefined && fixed && ' · '}
                        {fixed && <span data-noise-repository="">Set for this repository</span>}
                      </span>
                    )}
                  </span>
                  <input
                    type="checkbox"
                    className="noise-switch-input size-4 accent-[var(--ring)]"
                    data-noise-switch={id}
                    data-setting-key={key}
                    checked={filter[id]}
                    disabled={fixed}
                    onChange={(event) => onChange({ ...filter, [id]: event.target.checked })}
                  />
                </label>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" className="noise-switch-info" aria-label={`About ${label}`} data-noise-info={id}>
                      <Info size={13} aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" className="max-w-64">
                    {detail}
                  </TooltipContent>
                </Tooltip>
              </li>
            );
          })}
        </ul>
        </details>
        <p id={descriptionId} className="text-xs text-muted-foreground leading-relaxed mt-2">
          Hidden changes fold to a bar you can open, and the Hidden list names each one. Anything in doubt stays shown.
          Press <kbd className="kbd">{QUIET_CHANGES_KEY}</kbd> to show or hide them all.
        </p>
      </div>
    </TooltipProvider>
  );
}

const ENTRY_LIMIT = 40;

/**
 * The PR's Hidden list, from the Changes toolbar: "Hidden · 312 lines". It says how many changed lines the reviewer
 * reads, lists each hidden piece by switch with a way to show it, names what a safety rule kept open, and holds the
 * switches with their counts. Hiding is never silent.
 */
export function NoiseLedgerChip({
  load,
  filter,
  counts,
  repository,
  onChange,
  onShow,
}: {
  load: ReadingLoad;
  filter: NoiseSwitches;
  counts: Partial<Record<NoiseSwitch, number>>;
  repository?: SavedNoiseSwitches;
  onChange: (next: NoiseSwitches) => void;
  /** Shows a hidden piece: goes to it, which opens it. */
  onShow: (entry: LedgerEntry) => void;
}) {
  const on = anySwitchOn(filter) || filter.moves;
  const hidden = load.changed - load.toRead;
  const title = on ? (hidden ? `${lines(hidden)} hidden` : 'Nothing hidden so far') : 'Every change shows';
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="quiet-chip data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
          data-quiet-chip={on ? 'on' : 'off'}
          data-noise-ledger-chip=""
          title={`Hidden changes, and why. ${title}`}
          aria-label={`Hidden changes: ${title}`}
        >
          <EyeOff className="size-3.5" aria-hidden="true" />
          <span className="toolbar-label">Hidden</span>
          <span className="quiet-chip-count toolbar-label is-secondary" data-ledger-total={hidden}>
            {on ? lines(hidden) : 'none'}
          </span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          aria-label="Hidden changes"
          className="quiet-popover z-50 w-96 max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-md border bg-popover p-4 text-popover-foreground shadow-md"
          data-noise-ledger="pr"
        >
          <h3 className="font-semibold text-sm mb-1">Hidden, and why</h3>
          <p className="text-xs text-muted-foreground mb-3" data-reading-load={`${load.toRead}/${load.changed}`}>
            {readingSentence(load)}
            {load.compared < load.files && ` Gnosis checked ${load.compared.toLocaleString('en-US')} of ${load.files.toLocaleString('en-US')} files so far.`}
          </p>
          <NoiseLedgerList entries={load.entries} onShow={onShow} />
          {load.kept.length > 0 && (
            <div className="noise-ledger-kept mb-3" data-noise-kept="">
              <h4 className="text-xs font-semibold text-muted-foreground mb-1">Kept open for safety</h4>
              <ul className="noise-ledger-entries">
                {load.kept.map((file) => (
                  <li key={file.key} className="noise-ledger-entry" data-ledger-kept={file.path}>
                    <span className="noise-ledger-path" title={file.path}>
                      {file.path.split('/').at(-1)}
                    </span>
                    <span className="noise-ledger-why">{file.reasons.join(' · ')}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="pt-3 border-t">
            <NoiseSwitchesOptions filter={filter} counts={counts} hidden={hidden} repository={repository} onChange={onChange} compact />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The hidden pieces, by switch: each with its file, its lines and a Show button. */
export function NoiseLedgerList({
  entries,
  onShow,
  showPath = true,
}: {
  entries: readonly LedgerEntry[];
  onShow: (entry: LedgerEntry) => void;
  showPath?: boolean;
}) {
  if (!entries.length) return null;
  const groups = NOISE_SWITCHES.map((info) => ({ id: info.id, list: entries.filter((entry) => entry.category === info.id) })).filter(
    (group) => group.list.length
  );
  return (
    <div className="noise-ledger-groups mb-3">
      {groups.map(({ id, list }) => {
        const { Icon, label } = quietKindInfo(id);
        const total = list.reduce((sum, entry) => sum + entry.lines, 0);
        return (
          <section key={id} className="noise-ledger-group" data-ledger-category={id}>
            <h4 className="noise-ledger-heading">
              <Icon size={13} aria-hidden="true" />
              <span>{label}</span>
              <span className="noise-ledger-count">{lines(total)}</span>
            </h4>
            <ul className="noise-ledger-entries">
              {list.slice(0, ENTRY_LIMIT).map((entry, index) => (
                <li key={`${entry.key}:${entry.block ?? entry.category}:${index}`} className="noise-ledger-entry" data-ledger-entry={entry.category} data-ledger-path={entry.path}>
                  {showPath && (
                    <span className="noise-ledger-path" title={entry.path}>
                      {entry.path.split('/').at(-1)}
                    </span>
                  )}
                  <span className="noise-ledger-why">
                    {entry.label}
                    {entry.line !== undefined && ` · line ${entry.line.toLocaleString('en-US')}`}
                  </span>
                  <span className="noise-ledger-lines">{lines(entry.lines)}</span>
                  <button type="button" className="noise-ledger-show" data-ledger-show="" onClick={() => onShow(entry)} title={`Show: ${entry.label}`}>
                    Show
                  </button>
                </li>
              ))}
              {list.length > ENTRY_LIMIT && <li className="noise-ledger-more">and {(list.length - ENTRY_LIMIT).toLocaleString('en-US')} more</li>}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
