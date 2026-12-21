import { clickControl } from './workbench-controls';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, settleStill, waitFor, waitForWorkbenchQueue, waitSettled } from './workbench-ready';

/**
 * "Changes since your review" (lib/since-review.ts), on the workbench fixture's `?since-review` scenario: the reader
 * reviewed "Fix reconnect" on an earlier commit, and one line of src/since.ts changed since. Changes opens on the
 * "Changed since your review" filter, folds the hunk that did not change, and a changed hunk shows only what changed.
 * The first visit to the Explanation shows all of it under the card; on return, it opens in return mode: the unchanged
 * sections and the overview folded, the changed section's diff folded as in Changes. Show the whole explanation is
 * remembered; Mark changes as read clears the changes.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((e: unknown) => {
      throw new Error(`${code}: ${String(e)}`);
    }) as Promise<T>;
  const dump =
    "({tab:document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab,filter:document.querySelector('[data-since-review-filter]')?.getAttribute('aria-pressed'),rows:[...document.querySelectorAll('.commit-stream-row')].map(r=>r.dataset.file),folds:[...document.querySelectorAll('[data-since-review-fold]')].map(e=>e.dataset.sinceReviewFold),only:document.querySelectorAll('[data-since-review-only]').length,card:document.querySelector('[data-since-review-card]')?.outerHTML.slice(0,600),sections:[...document.querySelectorAll('.explanation-document > [data-explanation-section]')].map(s=>s.dataset.explanationSection+':'+s.hasAttribute('data-collapsed')),status:[...document.querySelectorAll('.explanation-status')].map(e=>e.textContent)})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/since-review');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const openPr = async (query: string) => {
    // What the reader read and chose stays across reloads (since-review and since-read records), but nothing else:
    // each visit starts from the queue, not the PR it was on.
    await js("for (const key of Object.keys(localStorage)) if (!/^gnosis-(since-review|explanation-read):/.test(key)) localStorage.removeItem(key); sessionStorage.clear()").catch(() => undefined);
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?since-review&keep-progress&theme=light${query}`);
    await waitForWorkbenchQueue(win.webContents);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    // The row opens its drawer, or, once the PR was opened before in this window, the PR itself.
    await wait("!!document.querySelector('button[data-open-subject=pr]') || !!document.querySelector('[role=tab][data-pr-tab=explanation]')", 'the drawer or the PR');
    if (!(await js<boolean>("!!document.querySelector('[role=tab][data-pr-tab=explanation]')"))) await clickControl(win.webContents, 'openPr');
    await wait("!!document.querySelector('[role=tab][data-pr-tab=explanation]')", 'the PR page');
  };
  const openExplanation = async () => {
    await clickControl(win.webContents, 'explanation');
    await wait("!!document.querySelector('.explanation-reader')", 'the explanation');
    await waitSettled(win.webContents, 'since-review');
    await wait("!!document.querySelector('[data-since-review-card] [data-since-review-overall]')", 'the card');
  };
  const started = Date.now();
  /** Prints how far the suite got, for the job log. */
  const step = (name: string) => console.log(`[since-review] ${name} at ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const collapsed = "[...document.querySelectorAll('.explanation-document > .explanation-section')].map(s=>s.hasAttribute('data-collapsed')).join()";
  const card = "document.querySelector('[data-since-review-card]')";
  const sectionOne = "document.querySelector('[data-explanation-section=\"1\"]')";
  try {
    // ── Changes: the filter, the fold and Only what changed ──
    await openPr('&hold-summary');
    step('changes tab');
    await clickControl(win.webContents, 'changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab==='changes'", 'the Changes tab');
    step('settle');
    await waitSettled(win.webContents, 'since-review');
    const filter = "document.querySelector('[data-since-review-filter]')";
    await wait(`${filter}?.getAttribute('aria-pressed')==='true'`, 'the filter, on by default on return');
    step('filter on');
    await wait("[...document.querySelectorAll('.commit-stream-row')].map(r=>r.dataset.file).sort().join()==='src/big.ts,src/since.ts'", 'only the changed files');
    // A file whose comparison has no patch says so, and offers no Only what changed.
    const big = "document.querySelector('.commit-stream-row[data-file=\"src/big.ts\"]')";
    await wait(`!!${big}?.querySelector('[data-since-review-unknown]')`, 'the note on a file without a patch');
    assert.equal(await js(`${big}.querySelectorAll('[data-since-review-only], [data-since-review-fold]').length`), 0, 'nothing to toggle or fold');
    step('one file');
    const changes = "document.querySelector('.commit-stream-row[data-file=\"src/since.ts\"]')";
    await wait(`${changes}?.querySelectorAll('[data-since-review-fold]').length===1 && ${changes}.querySelectorAll('[data-since-review-only]').length===1`, 'one folded hunk, one changed');
    assert.equal(await js(`${changes}.querySelector('[data-since-review-fold]').dataset.sinceReviewFold`), '1');
    await capture('changes-folded');
    step('folds');
    await js(`${changes}.querySelector('[data-since-review-only]').click()`);
    await wait(`!!${changes}.querySelector('[data-since-review-interdiff]')`, 'only what changed');
    assert.equal(await js(`${changes}.querySelector('[data-since-review-only]').getAttribute('aria-pressed')`), 'true');
    assert.deepEqual(
      await js(`[...${changes}.querySelectorAll('[data-since-review-interdiff] tr[data-row]')].map(r=>r.dataset.row)`),
      ['context', 'removed', 'added', 'context'],
      'the comparison since the review, not the PR diff'
    );
    await capture('changes-only-what-changed');
    await js(`${changes}.querySelector('[data-since-review-only]').click()`);
    await wait(`!${changes}.querySelector('[data-since-review-interdiff]')`, 'the PR diff again');
    await js(`${changes}.querySelector('[data-since-review-show]').click()`);
    await wait(`!${changes}.querySelector('[data-since-review-fold]')`, 'the folded hunk shown');
    step('fold shown');
    // Off, every file of the PR lists again.
    await js(`${filter}.click()`);
    await wait(`${filter}.getAttribute('aria-pressed')==='false' && document.querySelectorAll('.commit-stream-row').length>1`, 'every file again');

    step('first visit');
    // ── Explanation, first visit: everything shows, under the card ──
    await openExplanation();
    assert.equal(await js(`${card}.hasAttribute('data-return-mode')`), false, 'a first visit is not return mode');
    assert.equal(await js(collapsed), 'false,false,false', 'a first visit shows every section');
    assert.deepEqual(await js(`[...${card}.querySelectorAll('[data-since-review-section]')].map(b=>b.dataset.sinceReviewSection)`), ['1']);
    assert.ok(/since\.ts/.test(await js<string>(`${card}.querySelector('[data-since-review-facts]').textContent`)), 'the facts line names the file');
    // The facts first, then the sentence once it arrives: here, after the reader left the tab while it was written.
    await wait(`!!${card}.querySelector('[data-since-review-section="1"] [data-since-review-summary=loading]')`, 'the summary on its way');
    await clickControl(win.webContents, 'changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab==='changes'", 'away from the explanation');
    await js('window.fixtureReleaseSummary()');
    await clickControl(win.webContents, 'explanation');
    await wait(`!!${card}.querySelector('[data-since-review-section="1"] [data-since-review-summary=ready]')`, 'the summary sentence after coming back');

    step('return');
    // ── Explanation, on return: return mode ──
    await openPr('');
    await openExplanation();
    await wait(`${card}.hasAttribute('data-return-mode')`, 'return mode');
    await wait(`${collapsed}==='false,true,true'`, 'unchanged sections folded');
    assert.equal(await js("!!document.querySelector('[data-explanation-section=\"0\"][data-brief-folded]')"), true, 'the overview folded');
    await wait(`${sectionOne}.querySelectorAll('[data-since-review-fold]').length===1 && ${sectionOne}.querySelectorAll('[data-since-review-only]').length===1`, 'the section’s diff folds as Changes does');
    await capture('return-mode');
    await js("document.documentElement.classList.add('dark')");
    await capture('return-mode-dark');
    await js("document.documentElement.classList.remove('dark')");
    // The explanation's diff shows only what changed, as Changes does.
    await js(`${sectionOne}.querySelector('[data-since-review-only]').click()`);
    await wait(`!!${sectionOne}.querySelector('[data-since-review-interdiff]')`, 'only what changed in the explanation');
    step('whole');
    // Show the whole explanation: every section opens, and it is remembered until the next push.
    await js(`${card}.querySelector('[data-since-review-whole]').click()`);
    await wait(`${collapsed}==='false,false,false' && !${card}.hasAttribute('data-return-mode')`, 'the whole explanation');
    assert.equal(await js(`${sectionOne}.querySelectorAll('[data-since-review-fold]').length`), 0, 'nothing folds in the whole explanation');
    await openPr('');
    await openExplanation();
    assert.equal(await js(`${card}.hasAttribute('data-return-mode')`), false, 'the whole explanation is remembered');
    assert.equal(await js(collapsed), 'false,false,false');
    step('jump');
    // A changed section on the card jumps to it, and reading every changed section reads the changes.
    await js(`${card}.querySelector('[data-since-review-section="1"]').click()`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait("document.querySelector('[aria-label=\"Explanation section\"]')?.title===document.querySelector('[data-explanation-section=\"1\"] h2')?.textContent", 'the jump');
    await wait(`!!${card}.querySelector('[data-since-review-read]') && !${card}.querySelector('[data-since-review-mark-read]')`, 'all read by reading');
    await capture('all-read');
    // Changes no longer filters: every change is read.
    await clickControl(win.webContents, 'changes');
    await wait("!document.querySelector('[data-since-review-filter]')", 'no filter once read');
    step('mark read');
    // Mark changes as read, from a fresh start: the card says so at once.
    await js("for (const key of Object.keys(localStorage)) if (key.startsWith('gnosis-since-review:')) localStorage.removeItem(key)");
    await openPr('');
    await openExplanation();
    await js(`${card}.querySelector('[data-since-review-mark-read]').click()`);
    await wait(`!!${card}.querySelector('[data-since-review-read]') && !${card}.querySelector('[data-since-review-mark-read]')`, 'all read by Mark changes as read');
    console.log('Since your review browser checks passed');
  } catch (e) {
    console.error(e);
    console.log(await js(dump).catch(() => 'no dump'));
    await capture('failure');
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});
