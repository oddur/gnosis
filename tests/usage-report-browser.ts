import { captureStill, loadWorkbenchPage, screenshotsEnabled, settleStill, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import { chooseWorkspaceMenuItem } from './workspace-menu';
import { withinPerf, perfBudget } from './perf-budget';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { formatTokens, usageTarget, type ModelCallKind, type ModelCallRecord, type ModelRunRecord, type UsageFeature } from '../lib/model-usage';
import { USAGE_CSV_COLUMNS, inputShare, nameUsageRuns, type UsagePeriod, type UsageReport } from '../lib/model-usage-report';
import { insertModelRuns, insertModelUsage, migrateModelUsage, usageReport, usageReportCsv } from '../src/model-usage-store';

/**
 * Settings › Usage: 20k seeded calls run through the real queries (src/model-usage-store.ts), handed to the fixture by
 * period. The panel's totals, daily bars, four tables, top runs and its link, the period switch, a live update, Export
 * CSV and Clear, in light and dark. Opening the panel over 20k rows is timed: the query here plus the render there.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** About 20k calls over 90 days, busier lately, across features, models, repositories and runs. */
function seedRows(now: number, review: { id: string; prUrl: string }): { rows: ModelCallRecord[]; runs: ModelRunRecord[] } {
  const features: [UsageFeature, ModelCallKind][] = [
    ['explanation', 'writer'],
    ['explanation', 'planner'],
    ['briefing', 'writer'],
    ['chat', 'chat'],
    ['draw', 'diagram-generate'],
    ['research', 'research'],
    ['file-chat', 'chat'],
    ['write-brief', 'brief'],
    ['conflict', 'conflict'],
    ['explanation', 'diagram-review'],
  ];
  const repos = ['acme/api', 'acme/web', 'klang/engine', 'klang/docs'];
  const rows: ModelCallRecord[] = [];
  const runs: ModelRunRecord[] = [];
  // 20k calls in all, the last a little under 90 days old.
  for (let i = 0; rows.length < 19_994; i++) {
    const [feature, kind] = features[i % features.length];
    const group = Math.floor(i / 60);
    // Denser toward today, with a quiet weekend rhythm.
    const age = Math.min(Math.pow(i / 25_000, 1.4), 1) * 89.5 * DAY;
    const at = now - 2 * HOUR - age;
    const weekday = new Date(at).getDay();
    if ((weekday === 0 || weekday === 6) && i % 3) continue;
    const claude = i % 10 !== 7;
    const input = 18_000 + ((i * 7919) % 160_000);
    const unknown = i % 211 === 0;
    const run = feature === 'explanation' || feature === 'research' ? `run-${group}` : feature === 'briefing' ? `brief-${group}` : undefined;
    rows.push({
      at,
      provider: claude ? 'claude' : 'codex',
      model: claude ? (i % 5 === 1 ? 'claude-sonnet-5' : 'claude-opus-5-5') : 'gpt-6.3-astra',
      feature,
      kind,
      ...(i % 13 === 0 ? { worktree: '/Users/maya/src/engine.worktrees/fix-reconnect' } : { repo: repos[group % repos.length], prNumber: 100 + (group % 400) }),
      ...(run ? { runId: run } : {}),
      ...(unknown ? {} : { input, ...(i % 17 ? { cacheRead: Math.round(input * (claude ? 0.72 : 0.45)) } : {}), output: 900 + ((i * 31) % 4_000) }),
      durationMs: 4_000 + (i % 50) * 500,
      outcome: i % 97 === 0 ? 'failed' : i % 151 === 0 ? 'cancelled' : 'ok',
    });
    if (run && i % 60 === 0) runs.push({ runId: run, feature: feature === 'research' ? 'explanation' : feature, at: at + HOUR, status: group % 9 === 0 ? 'cancelled' : 'completed' });
  }
  // The fixture's saved explanation, the most expensive run: the top list names and opens it.
  const target = usageTarget(review.prUrl);
  for (let k = 0; k < 6; k++)
    rows.push({ at: now - 3 * HOUR + k * 60_000, provider: 'claude', model: 'claude-opus-5-5', feature: 'explanation', kind: k ? 'writer' : 'planner', ...target, runId: review.id, input: 1_400_000, cacheRead: 1_100_000, output: 12_000, durationMs: 60_000, outcome: 'ok' });
  runs.push({ runId: review.id, feature: 'explanation', at: now - 2 * HOUR, status: 'completed' });
  return { rows, runs };
}

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string, label?: string) => waitFor(win.webContents, code, label ? { label } : {});
  const click = async (label: string, scope = 'document') => {
    const find = `[...${scope}.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(`!!${find}`, `button ${label}`);
    await js(`(()=>{const b=${find};b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
  };
  const dir = path.resolve('.impeccable/review/usage-report');
  fs.mkdirSync(dir, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(dir, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const both = async (name: string) => {
    await capture(`${name}-light`);
    await js("document.documentElement.classList.add('dark')");
    await capture(`${name}-dark`);
    await js("document.documentElement.classList.remove('dark')");
  };
  const panel = "document.querySelector('[data-testid=usage-report]')";
  const ready = (days: UsagePeriod) => `${panel}?.dataset.state==='ready'&&${panel}.dataset.days==='${days}'`;
  const digits = (value: string) => value.replace(/\D/g, '');
  const openUsage = async () => {
    await js(chooseWorkspaceMenuItem('[aria-label="Settings"]'));
    await wait("!!document.querySelector('[role=dialog] [role=tab]:not(.workspace-tab-select)')", 'the Settings tabs');
    await click('Usage', "document.querySelector('[role=dialog]')");
  };
  try {
    await loadWorkbenchPage(win, process.env.GNOSIS_WORKBENCH_URL!);
    await waitForWorkbenchQueue(win.webContents);
    const [review] = await js<{ id: string; prUrl: string; prTitle: string }[]>('window.electronAPI.listReviews()');
    assert.ok(review, 'the fixture has a saved explanation');
    const now = Date.now();
    const db = new DatabaseSync(':memory:');
    migrateModelUsage(db, undefined);
    const seeded = seedRows(now, review);
    insertModelUsage(db, seeded.rows);
    insertModelRuns(db, seeded.runs);
    const index = [{ id: review.id, prTitle: review.prTitle, prUrl: review.prUrl, sections: 6 }];
    const reports = {} as Record<UsagePeriod, UsageReport>;
    let queryMs = 0;
    const read = (days: UsagePeriod) => {
      const started = performance.now();
      const report = usageReport(db, { days, now });
      if (days === 90) queryMs = performance.now() - started;
      return { ...report, topRuns: nameUsageRuns(report.topRuns, index) };
    };
    for (const days of [7, 30, 90] as const) reports[days] = read(days);
    const csv = { 7: usageReportCsv(db, { days: 7, now }), 30: usageReportCsv(db, { days: 30, now }), 90: usageReportCsv(db, { days: 90, now }) };
    await js(`window.fixtureUsageReports=${JSON.stringify(reports)};window.fixtureUsageCsv=${JSON.stringify(csv)};`);
    console.log(`Seeded ${seeded.rows.length} calls`);

    // ── Opening over 20k rows: the 90-day query here, then the render to ready in the page. ──
    await openUsage();
    await wait(ready(30), 'the 30-day report');
    await js(`(()=>{window.__usageRendered=undefined;const started=performance.now();const done=()=>{if(${ready(90)}){window.__usageRendered=performance.now()-started;observer.disconnect();}};const observer=new MutationObserver(done);observer.observe(document.body,{subtree:true,attributes:true,childList:true});})()`);
    await click('90 days');
    await wait('typeof window.__usageRendered==="number"', 'the 90-day render');
    const renderMs = await js<number>('window.__usageRendered');
    withinPerf('usage panel: open over 20k rows (query + render)', queryMs + renderMs, perfBudget(200), { detail: `query ${Math.round(queryMs)} ms, render ${Math.round(renderMs)} ms` });
    await click('30 days');
    await wait(ready(30));

    // ── The note, the totals, and the cache share's note. ──
    const text = await js<string>(`${panel}.innerText`);
    assert.match(text, /Stored only on this (Mac|computer)/);
    assert.match(text, /No prompt text/);
    const month = reports[30];
    const total = (name: string) => js<string>(`${panel}.querySelector('[data-total=${name}]').textContent`);
    assert.equal(digits(await total('calls')), String(month.totals.calls));
    assert.equal(await total('input'), formatTokens(month.totals.input!));
    assert.equal(await total('output'), formatTokens(month.totals.output!));
    assert.equal(await total('cache'), `${Math.round(month.totals.cachedShare! * 100)}%`);
    assert.equal(digits(await total('failed')), String(month.totals.failed));
    assert.equal(digits(await total('cancelled')), String(month.totals.cancelled));
    assert.ok(month.totals.failed > 0 && month.totals.cancelled > 0 && month.totals.cacheCalls < month.totals.calls);
    // The share is over the calls that reported cache figures, and says how many.
    const note = await js<string>("document.querySelector('#usage-cache-note')?.textContent ?? ''");
    assert.match(note, /cache figures/);
    assert.ok(digits(note).includes(String(month.totals.cacheCalls)), 'names how many calls the share is over');
    // Pointing at the share opens its tooltip with the same note.
    await js(`${panel}.querySelector('.usage-hint').scrollIntoView({block:'center'})`);
    const hint = await js<{ x: number; y: number }>(
      `(()=>{const r=${panel}.querySelector('.usage-hint').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`
    );
    win.focus();
    win.webContents.sendInputEvent({ type: 'mouseMove', x: hint.x - 20, y: hint.y });
    win.webContents.sendInputEvent({ type: 'mouseMove', x: hint.x, y: hint.y });
    await wait("[...document.querySelectorAll('[role=tooltip],[data-slot=tooltip-content]')].some(t=>/cache figures/.test(t.textContent))", 'the cache share tooltip');
    // Away to the Calls label, outside the trigger and the tooltip's hover area.
    const away = await js<{ x: number; y: number }>(
      `(()=>{const r=${panel}.querySelector('.usage-totals dt').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`
    );
    // Moves in a burst can be coalesced: leaving the trigger and moving on outside its hover area are two moves, each
    // seen by the page before the next.
    await js("window.__moves=0;document.addEventListener('pointermove',()=>window.__moves++,true)");
    for (const [index, dy] of [2, 0, -2].entries()) {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: away.x, y: away.y + dy });
      await wait(`window.__moves>${index}`, 'the pointer move');
    }
    await wait(`${panel}.querySelector('.usage-hint').dataset.state==='closed'`, 'the tooltip to close');

    // ── Daily bars: one per day, cached and uncached segments where reported, tallest where most input. ──
    assert.equal(await js(`${panel}.querySelectorAll('.usage-bar').length`), 30);
    const segments = (part: string) => js<number>(`${panel}.querySelectorAll('.usage-bar-stack [data-part=${part}]').length`);
    assert.equal(await segments('cached'), month.daily.filter((day) => day.cached).length);
    assert.equal(await segments('uncached'), month.daily.filter((day) => day.uncached).length);
    assert.equal(await segments('unsplit'), month.daily.filter((day) => day.unsplit).length);
    const sums = month.daily.map((day) => (day.cached ?? 0) + (day.uncached ?? 0) + (day.unsplit ?? 0));
    const heights = await js<number[]>(
      `[...${panel}.querySelectorAll('.usage-bar-stack')].map(s=>[...s.children].reduce((h,c)=>h+c.getBoundingClientRect().height,0))`
    );
    assert.equal(heights.indexOf(Math.max(...heights)), sums.indexOf(Math.max(...sums)), 'the tallest bar is the day with the most input');
    const busiest = sums.indexOf(Math.max(...sums));
    await js(`${panel}.querySelectorAll('.usage-bar')[${busiest}].dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`);
    await wait(`${panel}.querySelector('.usage-chart-readout').textContent.includes(${JSON.stringify(formatTokens(sums[busiest]))})`, 'the bar readout');
    // Leaving the bars clears the readout's day, so the captures show every bar undimmed.
    await js(`${panel}.querySelectorAll('.usage-bar')[${busiest}].dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}))`);
    await wait(`!${panel}.querySelector('.usage-bar[data-active]')`, 'the bars to clear');
    // From the keyboard: the chart is one tab stop, and End and Home read the last and first days out.
    await js(`${panel}.querySelector('.usage-bars').focus()`);
    await js(`${panel}.querySelector('.usage-bars').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))`);
    await wait(`${panel}.querySelector('.usage-bar:last-child')?.dataset.active==='true'`, 'End to select the last day');
    assert.ok((await js<string>(`${panel}.querySelector('.usage-chart-readout').textContent`)).includes(formatTokens(sums[sums.length - 1])));
    await js(`${panel}.querySelector('.usage-bars').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))`);
    await wait(`${panel}.querySelector('.usage-bar:first-child')?.dataset.active==='true'`, 'Home to select the first day');
    // Focus moves on (the dialog keeps focus inside, so a bare blur would come straight back to the chart).
    await js(`${panel}.querySelector('.usage-period [aria-pressed=true]').focus()`);
    await wait(`!${panel}.querySelector('.usage-bar[data-active]')`, 'the bars to clear on blur');
    // The text alternative: a table of the same days.
    assert.equal(await js(`${panel}.querySelectorAll('.usage-chart table.sr-only tbody tr').length`), 30);
    assert.equal(await js(`${panel}.querySelector('.usage-legend').children.length >= 2`), true);

    // ── Four tables, sorted by input, with shares; numbers right-aligned. ──
    for (const [table, groups] of [['feature', month.byFeature], ['kind', month.byKind], ['model', month.byModel], ['repo', month.byRepo]] as const) {
      const rows = await js<{ key: string; cells: string[] }[]>(
        `[...${panel}.querySelectorAll('[data-table=${table}] tbody tr')].map(r=>({key:r.dataset.key,cells:[...r.cells].map(c=>c.textContent)}))`
      );
      assert.deepEqual(rows.map((r) => r.key), groups.map((g) => g.key), `${table}: one row per group, most input first`);
      const share = inputShare(groups[0], month.totals);
      assert.equal(rows[0].cells[3], `${Math.round(share! * 100)}%`, `${table}: the share column`);
      assert.equal(rows[0].cells[2], formatTokens(groups[0].input!));
    }
    assert.equal(await js(`getComputedStyle(${panel}.querySelector('[data-table=feature] td.numeric')).textAlign`), 'right');
    assert.ok(month.byRepo.some((group) => group.key === 'local'), 'worktree calls group together');

    // ── The most expensive explanations: the fixture's explanation first, named from saved explanations. ──
    const runs = await js<{ run: string; text: string; link: boolean }[]>(
      `[...${panel}.querySelectorAll('[data-table=runs] tbody tr')].map(r=>({run:r.dataset.run,text:r.innerText,link:!!r.querySelector('.usage-run-link')}))`
    );
    assert.equal(runs.length, 10);
    assert.deepEqual(runs.map((r) => r.run), month.topRuns.map((r) => r.runId));
    assert.equal(runs[0].run, review.id);
    assert.ok(runs[0].text.includes(review.prTitle), 'the PR title, looked up from the saved explanation');
    assert.deepEqual(
      runs.map((r) => r.link),
      month.topRuns.map((r) => !!(r.reviewId || (r.repo && r.prNumber))),
      'each run with a PR or a saved explanation opens it'
    );
    assert.equal(await js(`${panel}.querySelector('[data-table=runs] tbody tr').cells[5].textContent`), '6', 'sections');
    await both('usage-30-days');
    await js(`${panel}.querySelector('[data-table=feature]').scrollIntoView({block:'start'})`);
    await both('usage-tables');
    await js(`${panel}.querySelector('[data-table=runs]').scrollIntoView({block:'end'})`);
    await both('usage-top-runs');
    await js(`${panel}.scrollIntoView({block:'start'})`);

    // ── A failed read shows no numbers, only the failure and Retry, which reads again. ──
    await js("window.__usageReport=window.electronAPI.usageReport;window.electronAPI.usageReport=()=>Promise.reject(new Error('worker gone'));void 0");
    await click('7 days');
    await wait(`!!${panel}.querySelector('.usage-report-failed') && !${panel}.querySelector('.usage-totals')`, 'the failed read');
    await js('window.electronAPI.usageReport=window.__usageReport;void 0');
    await click('Retry', panel);
    await wait(`${ready(7)} && !${panel}.querySelector('.usage-report-failed')`, 'the retried read');
    await click('30 days');
    await wait(ready(30));

    // ── The period switch. ──
    await click('7 days');
    await wait(ready(7), 'the 7-day report');
    assert.equal(await js(`${panel}.querySelectorAll('.usage-bar').length`), 7);
    assert.equal(digits(await total('calls')), String(reports[7].totals.calls));
    assert.ok(reports[7].totals.calls < month.totals.calls);
    await capture('usage-7-days-light');
    await click('90 days');
    await wait(ready(90), 'the 90-day report');
    assert.equal(await js(`${panel}.querySelectorAll('.usage-bar').length`), 90);
    assert.equal(digits(await total('calls')), String(reports[90].totals.calls));
    await both('usage-90-days');

    // ── Live: new usage while the panel is open is read again. ──
    insertModelUsage(db, [{ at: Date.now(), provider: 'claude', model: 'claude-opus-5-5', feature: 'chat', kind: 'chat', input: 5_000, outcome: 'ok' }]);
    const live = read(90);
    await js(`window.fixtureUsageReports[90]=${JSON.stringify(live)};window.fixtureUsageChanged()`);
    await wait(`(${panel}.querySelector('[data-total=calls]').textContent.replace(/\\D/g,''))===${JSON.stringify(String(live.totals.calls))}`, 'the live update');

    // ── Export CSV for the period shown. ──
    await click('Export CSV…');
    await wait('window.fixtureUsageExports?.length===1', 'the export');
    const exported = await js<{ days: number; csv: string }>('window.fixtureUsageExports[0]');
    assert.equal(exported.days, 90);
    assert.equal(exported.csv.split('\r\n')[0], USAGE_CSV_COLUMNS.join(','));
    assert.equal(exported.csv.split('\r\n').length - 2, seeded.rows.length, 'one line per call');
    await wait(`${panel}.querySelector('.usage-report-notice')?.textContent.includes('/tmp/gnosis-usage-90-days.csv')`, 'the saved notice');

    // ── A run opens its saved explanation, and Settings closes. ──
    await js("window.__opened=[];window.addEventListener('gnosis-open-explanation',e=>window.__opened.push(e.detail))");
    await js(`${panel}.querySelector('[data-table=runs] .usage-run-link').click()`);
    await wait("!document.querySelector('[role=dialog] [data-testid=usage-report]') && !!document.querySelector('.workbench-review')", 'the explanation');
    assert.deepEqual(await js('window.__opened'), [{ reviewId: review.id }]);

    // ── Reopened, it reads the report again; Clear asks first, then leaves the empty state. ──
    await openUsage();
    await wait(ready(30), 'the report on reopen');
    await click('Clear usage history…');
    await wait("!!document.querySelector('.usage-report-confirm[role=alertdialog]')", 'the confirmation');
    await capture('usage-clear-confirm-light');
    await click('Clear usage history', "document.querySelector('.usage-report-confirm')");
    await wait("!!document.querySelector('[data-testid=usage-empty]') && !document.querySelector('.usage-report-confirm')", 'the empty state');
    assert.equal(await js('window.fixtureUsageHistory.calls'), 0, 'the usage history was cleared');
    assert.equal(await js(`${panel}.querySelector('.usage-totals')`), null);
    await both('usage-empty');
    console.log('Usage report browser checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    console.error(await js<string>("document.querySelector('[role=dialog]')?.innerText.slice(0, 3000) ?? document.body.innerText.slice(0, 2000)").catch(() => ''));
    // A render error shows in the tab's error boundary: print its details.
    console.error(await js<string>("[...document.querySelectorAll('details')].map(d=>d.textContent).join('\\n').slice(0, 3000)").catch(() => ''));
    app.exit(1);
  }
});
