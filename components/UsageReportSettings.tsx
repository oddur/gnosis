import { useEffect, useId, useRef, useState } from 'react';
import { Button } from './ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { formatTokens } from '../lib/model-usage';
import {
  DEFAULT_USAGE_PERIOD,
  USAGE_PERIODS,
  inputShare,
  USAGE_READ_FAILED,
  usageRunUrl,
  type UsagePeriod,
  type UsageReport,
  type UsageReportDay,
  type UsageReportGroup,
  type UsageReportRun,
  type UsageReportTotals,
} from '../lib/model-usage-report';
import { openExplanation } from '../lib/open-explanation';
import { isMac } from '../lib/platform';

const FEATURE_NAMES: Record<string, string> = {
  explanation: 'Explanation',
  briefing: 'Briefing',
  chat: 'Chat',
  'file-chat': 'File chat',
  draw: 'Draw',
  'write-brief': 'Write Brief',
  exploration: 'Exploration',
  conflict: 'Resolve conflicts',
  'symbol-notes': 'Symbol notes',
  imports: 'Imports',
  research: 'Research',
  'cross-check': 'Cross-check',
  schema: 'Schema',
  'since-review': 'Since your review',
  other: 'Other',
};
const STATUS_NAMES: Record<string, string> = { completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', stopped: 'Stopped at limit' };
/** "diagram-review" reads "Diagram review". */
const kindName = (kind: string) => (kind ? kind[0].toUpperCase() + kind.slice(1).replace(/-/g, ' ') : 'Other');
const repoName = (key: string) => (key === 'local' ? 'Local worktrees' : key || 'No repository');

const UNKNOWN = '—';
const tokens = (value: number | undefined) => (value === undefined ? UNKNOWN : formatTokens(value));
const exact = (value: number | undefined) => (value === undefined ? 'Not reported' : `${value.toLocaleString()} tokens`);
const percent = (value: number | undefined) => (value === undefined ? UNKNOWN : `${Math.round(value * 100)}%`);
const dayLabel = (start: number, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  new Date(start).toLocaleDateString(undefined, options);
const cacheNote = (totals: UsageReportTotals) =>
  totals.cacheCalls
    ? `Share of input read from the cache, over the ${totals.cacheCalls.toLocaleString()} ${totals.cacheCalls === 1 ? 'call' : 'calls'} that reported cache figures. Calls without them are left out, not counted as 0.`
    : 'No call in this period reported cache figures.';

/**
 * Settings › Usage: the token report over the usage history (src/model-usage-store.ts), read-only. Totals, input per
 * day, four tables and the most expensive explanation runs, for 7, 30 or 90 days, with Export CSV and Clear. It reads
 * the report when opened and again whenever main records new usage while it is open.
 */
export function UsageReportSettings({ onOpenExplanation }: { onOpenExplanation?: () => void }) {
  const api = window.electronAPI;
  const [days, setDays] = useState<UsagePeriod>(DEFAULT_USAGE_PERIOD);
  const [report, setReport] = useState<UsageReport>();
  const [error, setError] = useState('');
  /** The last read failed: no numbers are shown, only the failure and Retry. */
  const [readFailed, setReadFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'export' | 'clear'>();
  const [confirmingClear, setConfirmingClear] = useState(false);
  /**
   * One read at a time: a period change, new usage or Retry during a read marks it dirty, and one more read follows when
   * it ends. An answer for a period no longer chosen is dropped.
   */
  const reading = useRef(false);
  const dirty = useRef(false);
  const live = useRef(true);
  const period = useRef(days);
  period.current = days;
  const read = useRef<() => void>(() => {});
  read.current = () => {
    if (!api.usageReport) return;
    if (reading.current) {
      dirty.current = true;
      return;
    }
    reading.current = true;
    const asked = period.current;
    void api
      .usageReport(asked)
      .then(
        (next) => {
          if (!live.current || asked !== period.current) return;
          setReport(next);
          setReadFailed(false);
        },
        () => {
          // Numbers from before never stay up under a failed read.
          if (!live.current || asked !== period.current) return;
          setReport(undefined);
          setReadFailed(true);
        }
      )
      .finally(() => {
        reading.current = false;
        if (dirty.current && live.current) {
          dirty.current = false;
          read.current();
        }
      });
  };
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // A period change reads at once, or right after the read in progress.
  useEffect(() => read.current(), [days]);
  // New usage lands with every AI call: at most one read a second while it keeps coming.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = api.onUsageHistoryChanged?.(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        read.current();
      }, 1000);
    });
    return () => {
      if (timer) clearTimeout(timer);
      stop?.();
    };
  }, []);
  if (!api.usageReport) return null;
  async function exportCsv() {
    setNotice('');
    setError('');
    setBusy('export');
    try {
      const path = await api.exportUsageCsv?.(days);
      if (path) setNotice(`Saved to ${path}`);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message.includes(USAGE_READ_FAILED)
          ? 'Could not read the usage history for the export. Try again in a moment.'
          : 'Could not save the CSV file. Choose another folder and try again.'
      );
    } finally {
      setBusy(undefined);
    }
  }
  async function clear() {
    setNotice('');
    setError('');
    setBusy('clear');
    try {
      await api.clearUsageHistory?.();
      setConfirmingClear(false);
      setNotice('Usage history cleared.');
      read.current();
    } catch {
      setError('Could not clear the usage history. Try again.');
    } finally {
      setBusy(undefined);
    }
  }
  // The last report stays up, faded, while another period is read, so the panel does not jump.
  const current = report;
  const ready = report?.days === days;
  const empty = !!current && current.totals.calls === 0 && current.totals.input === undefined && current.totals.output === undefined;
  /** Clear removes the whole history, so it waits only for a history with nothing in it, whatever the period. */
  const nothingStored = !current || current.stored === 0;
  return (
    <div className="usage-report" data-testid="usage-report" data-state={readFailed ? 'failed' : ready ? 'ready' : 'loading'} data-days={days} aria-busy={!ready && !readFailed}>
      <div className="usage-report-heading">
        <div>
          <h2>Usage</h2>
          <p className="settings-description">
            Tokens each AI call used, from the usage history. Stored only on this {isMac() ? 'Mac' : 'computer'}. No
            prompt text.
          </p>
        </div>
        <div className="usage-report-actions">
          <Button size="sm" variant="outline" disabled={!!busy || !api.exportUsageCsv || !ready || empty} onClick={() => void exportCsv()}>
            {busy === 'export' ? 'Saving…' : 'Export CSV…'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy || confirmingClear || !api.clearUsageHistory || nothingStored}
            onClick={() => setConfirmingClear(true)}
          >
            Clear usage history…
          </Button>
        </div>
      </div>
      {confirmingClear && (
        <div className="usage-report-confirm" role="alertdialog" aria-labelledby="usage-clear-title" aria-describedby="usage-clear-description">
          <p id="usage-clear-title" className="font-medium">Clear the usage history?</p>
          <p id="usage-clear-description" className="settings-description">
            This removes every recorded AI call from this computer, for all periods. It can’t be undone.
          </p>
          <div className="usage-report-actions">
            <Button size="sm" variant="destructive" disabled={!!busy} onClick={() => void clear()}>
              {busy === 'clear' ? 'Clearing…' : 'Clear usage history'}
            </Button>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setConfirmingClear(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      <div className="usage-period" role="group" aria-label="Period">
        {USAGE_PERIODS.map((period) => (
          <button
            key={period}
            type="button"
            aria-pressed={days === period}
            data-active={days === period || undefined}
            onClick={() => setDays(period)}
          >
            {period} days
          </button>
        ))}
      </div>
      {notice && (
        <p className="settings-description usage-report-notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}
      {readFailed && (
        <div className="usage-report-failed" role="alert">
          <p className="text-sm text-[var(--color-danger)]">
            Could not read the usage history. Saved data may still be loading.
          </p>
          <Button size="sm" variant="outline" onClick={() => read.current()}>
            Retry
          </Button>
        </div>
      )}
      {!current && !readFailed && <p className="settings-description">Reading usage…</p>}
      {current && empty && (
        <p className="settings-description usage-report-empty" data-testid="usage-empty">
          No AI calls in the last {current.days} days. Usage appears here after the next AI call.
        </p>
      )}
      {current && !empty && <UsageReportBody report={current} onOpenExplanation={onOpenExplanation} />}
    </div>
  );
}

function UsageReportBody({ report, onOpenExplanation }: { report: UsageReport; onOpenExplanation?: () => void }) {
  const { totals } = report;
  return (
    <>
      <dl className="usage-totals" aria-label="Totals">
        <div>
          <dt>Calls</dt>
          <dd className="numeric" data-total="calls">{totals.calls.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Input tokens</dt>
          <dd className="numeric" data-total="input" title={exact(totals.input)}>{tokens(totals.input)}</dd>
        </div>
        <div>
          <dt>Cache share</dt>
          <dd className="numeric" data-total="cache">
            {/* Each tooltip brings its own provider, as the app's others do. */}
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="usage-hint" aria-describedby="usage-cache-note">
                    {percent(totals.cachedShare)}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">{cacheNote(totals)}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </dd>
        </div>
        <div>
          <dt>Output tokens</dt>
          <dd className="numeric" data-total="output" title={exact(totals.output)}>{tokens(totals.output)}</dd>
        </div>
        <div>
          <dt>Failed</dt>
          <dd className="numeric" data-total="failed">{totals.failed.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Cancelled</dt>
          <dd className="numeric" data-total="cancelled">{totals.cancelled.toLocaleString()}</dd>
        </div>
      </dl>
      <p id="usage-cache-note" className="sr-only">{cacheNote(totals)}</p>
      <UsageChart daily={report.daily} />
      <div className="usage-tables">
        <UsageTable title="By feature" testId="feature" groups={report.byFeature} total={totals} name={(key) => FEATURE_NAMES[key] ?? kindName(key)} />
        <UsageTable title="By kind of call" testId="kind" groups={report.byKind} total={totals} name={kindName} />
        <UsageTable title="By model" testId="model" groups={report.byModel} total={totals} name={(key) => key} />
        <UsageTable title="By repository" testId="repo" groups={report.byRepo} total={totals} name={repoName} />
      </div>
      <UsageTopRuns runs={report.topRuns} onOpenExplanation={onOpenExplanation} />
    </>
  );
}

/**
 * Input per day: one bar each, uncached input in the full tone and cached input in a lighter tone of the same hue.
 * Input whose split wasn't reported stacks on top in a neutral tone. Pointing at a bar reads it out below; so does
 * focusing the chart and moving through the days with the arrow keys, Home and End.
 */
function UsageChart({ daily }: { daily: UsageReportDay[] }) {
  const titleId = useId();
  const [active, setActive] = useState<number>();
  const sum = (day: UsageReportDay) => (day.cached ?? 0) + (day.uncached ?? 0) + (day.unsplit ?? 0);
  const max = Math.max(0, ...daily.map(sum));
  const hasUnsplit = daily.some((day) => day.unsplit);
  const describe = (day: UsageReportDay) => {
    const known = day.cached !== undefined || day.uncached !== undefined || day.unsplit !== undefined;
    if (!known) return `${dayLabel(day.start, { weekday: 'short', month: 'short', day: 'numeric' })}: no input reported`;
    const parts = [`${formatTokens(sum(day))} input`];
    if (day.cached !== undefined) parts.push(`${formatTokens(day.cached)} cached`);
    if (day.uncached !== undefined) parts.push(`${formatTokens(day.uncached)} uncached`);
    if (day.unsplit) parts.push(`${formatTokens(day.unsplit)} cache not reported`);
    return `${dayLabel(day.start, { weekday: 'short', month: 'short', day: 'numeric' })}: ${parts.join(' · ')}`;
  };
  const height = (value: number | undefined) => (max && value ? `${(value / max) * 100}%` : '0');
  const readoutId = useId();
  const move = (event: React.KeyboardEvent) => {
    const last = daily.length - 1;
    const from = active ?? last;
    const next =
      event.key === 'ArrowLeft' ? Math.max(0, from - 1)
        : event.key === 'ArrowRight' ? Math.min(last, from + 1)
          : event.key === 'Home' ? 0
            : event.key === 'End' ? last
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  };
  const label = (index: number) => index === 0 || index === daily.length - 1 || (daily.length > 7 && index === Math.floor(daily.length / 2));
  return (
    <section className="usage-chart" aria-labelledby={titleId}>
      <div className="usage-chart-head">
        <h3 id={titleId} className="usage-section-title">Input per day</h3>
        <ul className="usage-legend" aria-label="Legend">
          <li><span className="usage-swatch" data-part="uncached" aria-hidden="true" />Uncached</li>
          <li><span className="usage-swatch" data-part="cached" aria-hidden="true" />Cached</li>
          {hasUnsplit && <li><span className="usage-swatch" data-part="unsplit" aria-hidden="true" />Cache not reported</li>}
        </ul>
      </div>
      <div className="usage-chart-plot">
        <span className="usage-chart-max numeric" aria-hidden="true">{max ? formatTokens(max) : ''}</span>
        {/* One tab stop for the whole chart; the arrow keys move through the days and the readout says each one. */}
        <div
          className="usage-bars"
          data-days={daily.length}
          tabIndex={0}
          role="group"
          aria-label="Input per day. Use the arrow keys to read each day."
          aria-describedby={readoutId}
          onMouseLeave={() => setActive(undefined)}
          onFocus={() => setActive((current) => current ?? daily.length - 1)}
          onBlur={() => setActive(undefined)}
          onKeyDown={move}
        >
          {daily.map((day, index) => (
            <div
              key={day.start}
              className="usage-bar"
              data-day={index}
              data-active={active === index || undefined}
              aria-hidden="true"
              onMouseEnter={() => setActive(index)}
            >
              <div className="usage-bar-stack">
                {/* Bottom to top: cached, uncached, unsplit. Each segment's height is its share of the tallest day. */}
                {!!day.unsplit && <span data-part="unsplit" style={{ height: height(day.unsplit) }} />}
                {!!day.uncached && <span data-part="uncached" style={{ height: height(day.uncached) }} />}
                {!!day.cached && <span data-part="cached" style={{ height: height(day.cached) }} />}
              </div>
              <span className="usage-bar-label">{label(index) ? dayLabel(day.start) : ''}</span>
            </div>
          ))}
        </div>
      </div>
      <p id={readoutId} className="usage-chart-readout numeric" aria-live="polite">
        {active !== undefined && daily[active] ? describe(daily[active]) : 'Point at a day, or focus the chart and use the arrow keys, to read its input.'}
      </p>
      <table className="sr-only">
        <caption>Input tokens per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Cached</th>
            <th scope="col">Uncached</th>
            <th scope="col">Cache not reported</th>
          </tr>
        </thead>
        <tbody>
          {daily.map((day) => (
            <tr key={day.start}>
              <th scope="row">{dayLabel(day.start)}</th>
              <td>{tokens(day.cached)}</td>
              <td>{tokens(day.uncached)}</td>
              <td>{tokens(day.unsplit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function UsageTable({
  title,
  testId,
  groups,
  total,
  name,
}: {
  title: string;
  testId: string;
  groups: UsageReportGroup[];
  total: UsageReportTotals;
  name: (key: string) => string;
}) {
  const titleId = useId();
  return (
    <section className="usage-table-section" aria-labelledby={titleId}>
      <h3 id={titleId} className="usage-section-title">{title}</h3>
      <div className="usage-table-scroll">
        <table className="usage-table" data-table={testId} aria-labelledby={titleId}>
          <thead>
            <tr>
              <th scope="col">{title.replace(/^By /, '').replace(/^kind of call$/, 'Kind').replace(/^./, (c) => c.toUpperCase())}</th>
              <th scope="col" className="numeric">Calls</th>
              <th scope="col" className="numeric">Input</th>
              <th scope="col" className="numeric">Share</th>
              <th scope="col" className="numeric">Cached</th>
              <th scope="col" className="numeric">Output</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <tr key={group.key} data-key={group.key}>
                <th scope="row">{name(group.key)}</th>
                <td className="numeric">{group.calls.toLocaleString()}</td>
                <td className="numeric" title={exact(group.input)}>{tokens(group.input)}</td>
                <td className="numeric">{percent(inputShare(group, total))}</td>
                <td className="numeric" title={group.cacheCalls ? cacheNote(group) : undefined}>{percent(group.cachedShare)}</td>
                <td className="numeric" title={exact(group.output)}>{tokens(group.output)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function UsageTopRuns({ runs, onOpenExplanation }: { runs: UsageReportRun[]; onOpenExplanation?: () => void }) {
  const titleId = useId();
  if (!runs.length) return null;
  const open = (run: UsageReportRun) => {
    const url = usageRunUrl(run);
    const target = run.reviewId ? { reviewId: run.reviewId } : url ? { url } : undefined;
    if (!target) return;
    // Settings closes first, so it never stays over the explanation.
    onOpenExplanation?.();
    openExplanation(target);
  };
  return (
    <section className="usage-table-section usage-top-runs" aria-labelledby={titleId}>
      <h3 id={titleId} className="usage-section-title">Most expensive explanations</h3>
      <p className="settings-description">Explanation and briefing runs with the most input tokens. Titles come from your saved explanations.</p>
      <div className="usage-table-scroll">
        <table className="usage-table" data-table="runs" aria-labelledby={titleId}>
          <thead>
            <tr>
              <th scope="col">PR</th>
              <th scope="col">When</th>
              <th scope="col" className="numeric">Input</th>
              <th scope="col" className="numeric">Output</th>
              <th scope="col" className="numeric">Cached</th>
              <th scope="col" className="numeric">Sections</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => {
              const ref = run.repo && run.prNumber ? `${run.repo}#${run.prNumber}` : run.worktree ? 'Local worktree' : 'Unknown PR';
              const openable = !!run.reviewId || !!usageRunUrl(run);
              return (
                <tr key={run.runId} data-run={run.runId}>
                  <th scope="row" className="usage-run-pr">
                    {openable ? (
                      <button type="button" className="usage-run-link" onClick={() => open(run)}>
                        <span className="usage-run-ref">{ref}</span>
                        {run.title && <span className="usage-run-title">{run.title}</span>}
                      </button>
                    ) : (
                      <span className="usage-run-ref">{ref}</span>
                    )}
                    {run.feature === 'briefing' && <span className="usage-run-kind">Briefing</span>}
                  </th>
                  <td className="usage-run-when">{dayLabel(run.at)}</td>
                  <td className="numeric" title={exact(run.input)}>{tokens(run.input)}</td>
                  <td className="numeric" title={exact(run.output)}>{tokens(run.output)}</td>
                  <td className="numeric">{percent(run.cachedShare)}</td>
                  <td className="numeric">{run.sections ?? UNKNOWN}</td>
                  <td>{run.status ? STATUS_NAMES[run.status] : UNKNOWN}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
