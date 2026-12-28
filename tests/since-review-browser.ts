import { clickControl } from './workbench-controls';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, setViewport, settleStill, waitFor, waitForWorkbenchQueue, waitSettled } from './workbench-ready';

/**
 * "Changes since your review" (lib/since-review.ts), on the workbench fixture's `?since-review` scenario: the reader
 * reviewed "Fix reconnect" on an earlier commit, and one line of src/since.ts changed since. Changes opens on the
 * "Changed since your review" filter, says what it hides, and counts what it shows; it folds the hunk that did not
 * change into one bar with its lines, and a changed hunk's header switches it to only what changed, drawn as the PR
 * diff is. The first visit to the Explanation shows all of it under the card; on return, it opens in return mode: the
 * unchanged sections and the overview folded, the changed section's diff folded as in Changes. Show the whole
 * explanation is remembered; Mark changes as read clears the changes. Then the card's other states (tests/fixtures/
 * workbench.tsx): many changes, an explanation older than them, a failed summary and its Retry, a rebased branch whose
 * re-spaced hunk folds as a quiet change, a rewritten branch, and a stack, grouped by PR; and its keys.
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
    "({tab:document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab,filter:document.querySelector('[data-since-review-filter]')?.getAttribute('aria-pressed'),note:document.querySelector('[data-since-review-filter-note]')?.textContent,rows:[...document.querySelectorAll('.commit-stream-row')].map(r=>r.dataset.file),folds:[...document.querySelectorAll('[data-since-review-fold]')].map(e=>e.dataset.sinceReviewFold+':'+e.textContent),only:document.querySelectorAll('[data-since-review-only]').length,card:document.querySelector('[data-since-review-card]')?.outerHTML.slice(0,1500),sections:[...document.querySelectorAll('.explanation-document > [data-explanation-section]')].map(s=>s.dataset.explanationSection+':'+s.hasAttribute('data-collapsed')),status:[...document.querySelectorAll('.explanation-status')].map(e=>e.textContent),reading:document.querySelector('[aria-label=\"Explanation section\"]')?.title,title:document.querySelector('h1')?.textContent,format:document.querySelector('.commit-stream-row[data-file=\"src/format.ts\"]')?.innerText.slice(0,300),stackCalls:window.fixtureSinceReviewCalls,added:(r=>r&&{diffs:r.querySelectorAll('diffs-container').length,only:r.querySelectorAll('[data-since-review-only]').length,data:{...r.dataset},height:r.getBoundingClientRect().height})(document.querySelector('.commit-stream-row[data-file=\"src/transport/reconnect-policy.ts\"]')),since:(r=>r?{diffs:r.querySelectorAll('diffs-container').length,only:r.querySelectorAll('[data-since-review-only]').length}:'not mounted')(document.querySelector('.commit-stream-row[data-file=\"src/since.ts\"]')),stream:(e=>e&&{scrollTop:e.scrollTop,clientHeight:e.clientHeight,scrollHeight:e.scrollHeight})(document.querySelector('.commit-stream-content')?.parentElement),viewport:innerWidth+'x'+innerHeight,platform:navigator.platform,focus:document.activeElement?.outerHTML.slice(0,200)})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/since-review');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const openPr = async (query: string, row = 'Fix reconnect') => {
    // What the reader read and chose stays across reloads (since-review and since-read records), but nothing else:
    // each visit starts from the queue, not the PR it was on.
    await js("for (const key of Object.keys(localStorage)) if (!/^gnosis-(since-review|explanation-read):/.test(key)) localStorage.removeItem(key); sessionStorage.clear()").catch(() => undefined);
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?since-review&keep-progress&theme=light${query}`);
    // The macOS and Windows runners clamp the window to a 1024px screen; the page lays out at 1440×900 everywhere.
    await setViewport(win, 1440, 900);
    await waitForWorkbenchQueue(win.webContents);
    // The window reopens the tabs the last check left open: close them, so each check opens its subject from the queue.
    await wait(
      "(()=>{const close=[...document.querySelectorAll('.workspace-tab-close')].find(b=>/Fix reconnect|bounded command queue/.test(b.getAttribute('aria-label')??'')); if (!close) return true; close.click(); return false})()",
      'no PR tab left open'
    );
    const page = `[...document.querySelectorAll('[role=tab][data-pr-tab=explanation]')].some(t=>t.checkVisibility())`;
    const titled = `[...document.querySelectorAll('h1')].some(h=>h.checkVisibility() && h.textContent.includes(${JSON.stringify(row)}))`;
    const shown = `${page} && ${titled}`;
    await js(`[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes(${JSON.stringify(row)})).click()`);
    // The row opens its drawer, or, once the subject was opened before in this window, the subject itself.
    await wait(`[...document.querySelectorAll('button[data-open-subject]')].some(b=>b.checkVisibility()) || (${shown})`, 'the drawer or the PR');
    if (!(await js<boolean>(shown))) await clickControl(win.webContents, row === 'Fix reconnect' ? 'openPr' : 'openStack');
    await wait(shown, 'the PR page');
  };
  const openExplanation = async (card = true) => {
    await clickControl(win.webContents, 'explanation');
    await wait("!!document.querySelector('.explanation-reader')", 'the explanation');
    await waitSettled(win.webContents, 'since-review');
    if (card) await wait("!!document.querySelector('[data-since-review-card] #since-review-heading')", 'the card');
  };
  /** A fresh reader of `query`: the first visit, then the return, which opens in return mode. */
  const returnTo = async (query: string, row?: string, card = true) => {
    await js("for (const key of Object.keys(localStorage)) if (/^gnosis-(since-review|explanation-read):/.test(key)) localStorage.removeItem(key)").catch(() => undefined);
    await openPr(query, row);
    await openExplanation(card);
    await openPr(query, row);
    await openExplanation(card);
  };
  /** A key, as the reader types it; the caller waits for what it does. */
  const press = (keyCode: string, modifiers: 'shift'[] = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  /** Selects a file in Changes' tree (in a shadow root), so the stream goes to it and draws it. */
  const openFile = (name: string) =>
    js(
      `(()=>{const deep=(s,r=document)=>[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].flatMap(e=>e.shadowRoot?deep(s,e.shadowRoot):[])];deep('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)}).click()})()`
    );
  const started = Date.now();
  /** Prints how far the suite got, for the job log. */
  const step = (name: string) => console.log(`[since-review] ${name} at ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const collapsed = "[...document.querySelectorAll('.explanation-document > .explanation-section')].map(s=>s.hasAttribute('data-collapsed')).join()";
  const card = "document.querySelector('[data-since-review-card]')";
  const sectionOne = "document.querySelector('[data-explanation-section=\"1\"]')";
  const reading = (index: number) =>
    `document.querySelector('[aria-label="Explanation section"]')?.title===document.querySelector('[data-explanation-section="${index}"] h2')?.textContent`;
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
    // The filter names itself, a line says what it hides, and the counts are of the files it shows.
    assert.ok((await js<string>(`${filter}.textContent`)).includes('since your review'), 'the filter shows its label');
    assert.ok(await js<boolean>(`!!document.querySelector('[data-since-review-filter-note] [data-since-review-show-all]')`), 'the line above the files offers them all');
    assert.ok((await js<string>("document.querySelector('[data-since-review-filter-note]').textContent")).startsWith('2 of '), 'the line counts the files shown');
    assert.equal(await js("document.querySelector('[data-file-tree-count]')?.textContent"), '2', 'the tree counts the files shown');
    assert.ok((await js<string>("document.querySelector('.changes-toolbar .changes-progress').textContent")).includes('/ 2 files'), 'the viewed count is of the files shown');
    // A file whose comparison has no patch says so on its code, and offers no Only what changed.
    const big = "document.querySelector('.commit-stream-row[data-file=\"src/big.ts\"]')";
    await wait(`!!${big}?.querySelector('.diff-gap[data-since-review-unknown]')`, 'the note on a file without a patch, on the code');
    assert.equal(await js(`${big}.querySelectorAll('[data-since-review-only], [data-since-review-fold]').length`), 0, 'nothing to toggle or fold');
    step('one file');
    const changes = "document.querySelector('.commit-stream-row[data-file=\"src/since.ts\"]')";
    await wait(`${changes}?.querySelectorAll('[data-since-review-fold]').length===1 && ${changes}.querySelectorAll('[data-since-review-only]').length===1`, 'one folded hunk, one changed');
    const fold = `${changes}.querySelector('[data-since-review-fold]')`;
    assert.equal(await js(`${fold}.dataset.sinceReviewFold`), '1');
    // One bar: it names its lines, holds the file's last lines too, and heads no hunk of its own.
    assert.ok(await js<boolean>(`!!${fold}.querySelector('.diff-gap-range')`), 'the fold names its lines');
    assert.ok(await js<boolean>(`${fold}.hasAttribute('data-since-review-fold-trailing') && !${changes}.querySelector('[data-gap][data-trailing]')`), 'the file’s last lines are in the fold');
    assert.equal(await js(`!!${fold}.closest('.diff-hunk')?.querySelector('[data-hunk-header]')`), false, 'the fold is not under a hunk header');
    // The switch is in the changed hunk's header, beside its link to the change; "Changed since your review" names the filter only.
    assert.ok(await js<boolean>(`!!${changes}.querySelector('[data-since-review-only]').closest('[data-hunk-header]')`), 'Only what changed is in the hunk header');
    assert.ok(await js<boolean>(`!!${changes}.querySelector('[data-hunk-header] [data-since-jump]')`), 'the header links to the change');
    assert.equal(await js(`[...${changes}.querySelectorAll('button, [role=group]')].filter(e=>(e.textContent+(e.getAttribute('aria-label')??'')).includes('Changed since your review')).length`), 0, 'the diff does not reuse the filter’s name');
    await capture('changes-folded');
    step('folds');
    await js(`${changes}.querySelector('[data-since-review-only]').click()`);
    await wait(`!!${changes}.querySelector('[data-since-review-interdiff]')`, 'only what changed');
    assert.equal(await js(`${changes}.querySelector('[data-since-review-only]').getAttribute('aria-pressed')`), 'true');
    const interdiff = `${changes}.querySelector('[data-since-review-interdiff]')`;
    assert.equal(await js(`${interdiff}.dataset.sinceReviewInterdiffRows`), 'context,removed,added,context', 'the comparison since the review, not the PR diff');
    // Drawn by the PR diff's own renderer, under a label with its lines; no raw @@ header.
    await wait(`!!${interdiff}.querySelector('diffs-container') && !!${interdiff}.querySelector('[data-since-review-interdiff-label] .diff-gap-range')`, 'the shared diff renderer');
    assert.equal(await js(`${interdiff}.textContent.includes('@@')`), false, 'no raw hunk header');
    // Its rows are the comparison's, not the PR diff's: none of the PR diff's line marks land on them.
    const comparisonRows = `[...${interdiff}.querySelectorAll('diffs-container')].flatMap(h=>[...(h.shadowRoot?.querySelectorAll('[data-line]')??[])])`;
    await wait(`${comparisonRows}.length>=4`, 'the comparison’s rows drawn');
    assert.equal(
      await js(`[...${interdiff}.querySelectorAll('diffs-container')].flatMap(h=>[...(h.shadowRoot?.querySelectorAll('[data-since-line],[data-moved-line],[data-noise-line],[data-written-line],[data-scope-rail]')??[])]).length`),
      0,
      'no PR line marks on the comparison'
    );
    await capture('changes-only-what-changed');
    // Go to change in the same header jumps to the PR diff's changed line: the hunk shows the PR diff again, and lands.
    await js(`${changes}.querySelector('[data-hunk-header] [data-since-jump]').click()`);
    await wait(
      `!${changes}.querySelector('[data-since-review-interdiff]') && ${changes}.querySelector('[data-since-review-only]').getAttribute('aria-pressed')==='false' && [...${changes}.querySelectorAll('diffs-container')].some(h=>[...(h.shadowRoot?.querySelectorAll('[data-line="4"]')??[])].some(r=>{const b=r.getBoundingClientRect();return b.height>0&&b.top>=0&&b.bottom<=innerHeight}))`,
      'Go to change shows the PR diff again and lands on its line'
    );
    await js(`${changes}.querySelector('[data-since-review-show]').click()`);
    await wait(`!${changes}.querySelector('[data-since-review-fold]')`, 'the folded hunk shown');
    step('fold shown');
    // Show all files, from the line above them: every file of the PR lists again, and the counts follow.
    await js("document.querySelector('[data-since-review-show-all]').click()");
    await wait(`${filter}.getAttribute('aria-pressed')==='false' && document.querySelectorAll('.commit-stream-row').length>2 && !document.querySelector('[data-since-review-filter-note]')`, 'every file again');
    assert.notEqual(await js("document.querySelector('[data-file-tree-count]')?.textContent"), '2', 'the tree counts every file again');

    step('first visit');
    // ── Explanation, first visit: everything shows, under the card ──
    await openExplanation();
    assert.equal(await js(`${card}.hasAttribute('data-return-mode')`), false, 'a first visit is not return mode');
    assert.equal(await js(collapsed), 'false,false,false', 'a first visit shows every section');
    assert.deepEqual(await js(`[...${card}.querySelectorAll('[data-since-review-section]')].map(b=>b.dataset.sinceReviewSection)`), ['1']);
    // The heading names the baseline on its line; with one section, no overall line repeats its facts.
    assert.equal(await js(`${card}.querySelector('#since-review-heading [data-since-review-baseline]')?.dataset.sinceReviewBaseline`), 'review');
    assert.equal(await js(`!!${card}.querySelector('[data-since-review-overall]')`), false, 'no overall line for one section');
    assert.ok(/since\.ts/.test(await js<string>(`${card}.querySelector('[data-since-review-facts]').textContent`)), 'the facts line names the file');
    // The facts first, then the sentence once it arrives: here, after the reader left the tab while it was written. Its
    // slot is a live region that screen readers hear, before and after.
    const summary = `${card}.querySelector('[data-since-review-row="1"] .since-review-summary')`;
    await wait(`${summary}?.dataset.sinceReviewSummary==='loading'`, 'the summary on its way');
    assert.equal(await js(`${summary}.getAttribute('aria-live')`), 'polite');
    assert.equal(await js(`${summary}.closest('[aria-hidden=true]')`), null, 'Summarizing… is not hidden from screen readers');
    assert.ok(await js<boolean>(`!!(${summary}.compareDocumentPosition(${card}.querySelector('[data-since-review-row="1"] [data-since-review-facts]')) & Node.DOCUMENT_POSITION_FOLLOWING)`), 'the sentence comes before the facts');
    await clickControl(win.webContents, 'changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab==='changes'", 'away from the explanation');
    await js('window.fixtureReleaseSummary()');
    await clickControl(win.webContents, 'explanation');
    await wait(`${summary}?.dataset.sinceReviewSummary==='ready'`, 'the summary sentence after coming back');

    step('return');
    // ── Explanation, on return: return mode ──
    await openPr('');
    await openExplanation();
    await wait(`${card}.hasAttribute('data-return-mode')`, 'return mode');
    await wait(`${collapsed}==='false,true,true'`, 'unchanged sections folded');
    assert.equal(await js("!!document.querySelector('[data-explanation-section=\"0\"][data-brief-folded]')"), true, 'the overview folded');
    await wait(`${sectionOne}.querySelectorAll('[data-since-review-fold]').length===1 && ${sectionOne}.querySelectorAll('[data-since-review-only]').length===1`, 'the section’s diff folds as Changes does');
    assert.ok(await js<boolean>(`!!${sectionOne}.querySelector('[data-since-review-only]').closest('[data-hunk-header]')`), 'the switch is in the hunk header here too');
    await capture('return-mode');
    await js("document.documentElement.classList.add('dark')");
    await capture('return-mode-dark');
    await js("document.documentElement.classList.remove('dark')");
    // The explanation's diff shows only what changed, as Changes does.
    await js(`${sectionOne}.querySelector('[data-since-review-only]').click()`);
    await wait(`${sectionOne}.querySelector('[data-since-review-interdiff]')?.dataset.sinceReviewInterdiffRows==='context,removed,added,context'`, 'only what changed in the explanation');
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
    await wait(reading(1), 'the jump');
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

    step('many');
    // ── Many changes: the overall line, the lists, the keyboard through the card ──
    await returnTo('&sr-many');
    await wait(`!!${card}.querySelector('[data-since-review-overall]') && !!${card}.querySelector('[data-since-review-uncovered]') && !!${card}.querySelector('[data-since-review-reverted]')`, 'the overall line and the lists');
    assert.ok(await js<boolean>(`!!${card}.querySelector('[data-since-review-uncovered-file="src/transport/reconnect-policy.ts"]')`), 'an added file in no section');
    // Changes: an added file has nothing to show "only" of, so it has no switch; a changed one has (retry-budget.ts and
    // format.ts below). The stream mounts only the rows near the view, so src/since.ts, further down, may not be drawn.
    await clickControl(win.webContents, 'changes');
    const added = "document.querySelector('.commit-stream-row[data-file=\"src/transport/reconnect-policy.ts\"]')";
    await wait(`${filter}?.getAttribute('aria-pressed')==='true' && !!${added}?.querySelector('diffs-container')`, 'the added file under the filter');
    assert.equal(await js(`${added}.querySelectorAll('[data-since-review-only]').length`), 0, 'no Only what changed on an added file');
    // A file the PR adds that changed again after the review has rows of its own to show: they draw, removed line too.
    const budget = "document.querySelector('.commit-stream-row[data-file=\"src/transport/retry-budget.ts\"]')";
    await openFile('retry-budget.ts');
    await wait(`!!${budget}?.querySelector('[data-since-review-only]')`, 'the added, edited file’s switch');
    await js(`${budget}.querySelector('[data-since-review-only]').click()`);
    await wait(
      `${budget}.querySelector('[data-since-review-interdiff]')?.dataset.sinceReviewInterdiffRows==='context,removed,added,context' && [...${budget}.querySelectorAll('[data-since-review-interdiff] diffs-container')].flatMap(h=>[...(h.shadowRoot?.querySelectorAll('[data-line]')??[])]).length>=4`,
      'the added file’s comparison rows'
    );
    // A hunk Diff appearance hides as a quiet change has no switch: o goes to a real one.
    const format = "document.querySelector('.commit-stream-row[data-file=\"src/format.ts\"]')";
    await openFile('format.ts');
    // Its re-indented hunk, hidden or shown, whichever Diff appearance starts with: hidden as a quiet change, it has no
    // switch; shown, it has one. w turns it. Hidden, its change since the review is quiet too (lib/since-review-noise.ts),
    // so it folds with the unchanged hunk, and the bar names it.
    const quiet = "[data-noise-bar]:not([data-since-review-fold]), [data-noise-file], [data-since-review-fold-quiet]";
    const hidden = `!!${format}?.querySelector(${JSON.stringify(quiet)}) && !${format}.querySelector('[data-since-review-only]')`;
    const shown = `!!${format}?.querySelector('[data-since-review-only]') && !${format}.querySelector(${JSON.stringify(quiet)})`;
    await wait(`(${hidden}) || (${shown})`, 'the re-indented file, hidden or with its switch');
    const startedHidden = await js<boolean>(hidden);
    await js('document.activeElement?.blur()');
    press('w');
    await wait(startedHidden ? shown : hidden, startedHidden ? 'the switch with the hunk shown' : 'no switch on the hidden hunk');
    press('w');
    await wait(startedHidden ? hidden : shown, startedHidden ? 'no switch on the hidden hunk' : 'the switch with the hunk shown');
    await openExplanation();
    // Tab goes from one changed section to the next; Enter on one jumps to it.
    await js(`${card}.querySelector('[data-since-review-section="1"]').focus()`);
    press('Tab');
    await wait(`document.activeElement===${card}.querySelector('[data-since-review-section="2"]')`, 'Tab to the next changed section');
    press('Return');
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(reading(2), 'Enter jumps to it');
    // Shift+N goes back to the changed section before; o, in it, shows only what changed, as the button does, and
    // again the whole hunk. Reading the changes does not take the folds or the switch away while return mode holds.
    await js('document.activeElement?.blur()');
    press('N', ['shift']);
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(reading(1), 'Shift+N to the changed section before');
    press('o');
    await wait(`!!${sectionOne}.querySelector('[data-since-review-interdiff] diffs-container')`, 'o shows only what changed in the explanation');
    press('o');
    await wait(`!${sectionOne}.querySelector('[data-since-review-interdiff]')`, 'o shows the whole hunk again');
    // Caps Lock's N, without Shift, goes forward as n does: the direction is Shift's, not the key's case.
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', shiftKey: false, bubbles: true }))");
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(reading(2), 'N without Shift to the next changed section');
    // The fourth section shows src/shrink.ts's lines 2 and 20 and leaves out the lines dropped between them, so the
    // fold over line 20 starts after a gap it does not take in. Its old-side lines are its own (19-21), 3 above its new
    // ones: a left-side jump to old line 17, in the gap, does not open it, and one to old line 20 does.
    const sectionFour = "document.querySelector('[data-explanation-section=\"4\"]')";
    await js(`${sectionFour}.scrollIntoView({ block: 'start' })`);
    await wait(`!!${sectionFour}.querySelector('[data-since-review-fold]')`, 'the fold in the fourth section');
    const openOld = (line: number) => js<boolean>(`import('/lib/diff-here.ts').then(({ openQuietLine }) => openQuietLine(${sectionFour}, ${line}, 'before'))`);
    assert.equal(await openOld(17), false, 'old line 17 is not the fold’s');
    assert.ok(await js<boolean>(`!!${sectionFour}.querySelector('[data-since-review-fold]')`), 'the fold stays');
    assert.equal(await openOld(20), true, 'old line 20 is the fold’s');
    await wait(`!${sectionFour}.querySelector('[data-since-review-fold]')`, 'the fold opens');

    step('big jump');
    // ── Jumps into what a fold bar stands for open it: a check's line in a folded hunk lands, and a line the bar took
    // in from the file's end (line 400) opens it through the same hook as a quiet change's (lib/diff-here.ts) ──
    await returnTo('&sr-big');
    const check = `${sectionOne}.querySelector('.review-check-source')`;
    const trailingFold = `${sectionOne}.querySelector('[data-since-review-fold-trailing]')`;
    await wait(`!!${check} && !!${trailingFold}`, 'the check and the fold over the file’s end');
    const row = (line: number) =>
      `[...${sectionOne}.querySelectorAll('diffs-container')].some(h=>[...(h.shadowRoot?.querySelectorAll('[data-line-number="${line}"]')??[])].some(r=>{const b=r.getBoundingClientRect();return b.height>0&&b.top>=0&&b.bottom<=innerHeight}))`;
    await js(`${check}.click()`);
    await wait(`!${trailingFold} && ${row(353)}`, 'the jump to line 353, in a folded hunk, lands');
    await returnTo('&sr-big');
    await wait(`!!${trailingFold}`, 'the fold again');
    assert.equal(await js(`import('/lib/diff-here.ts').then(({ openQuietLine }) => openQuietLine(${sectionOne}, 400))`), true, 'line 400 is the fold bar’s');
    await wait(`!${trailingFold} && [...${sectionOne}.querySelectorAll('[data-gap][data-trailing]')].length===1`, 'the fold opens on the file’s last lines');

    step('rebased');
    // ── A rebased branch: the PR's own change since the review, the base's left out; a re-spaced hunk folds as quiet ──
    await returnTo('&sr-rebased');
    await wait(`${card}?.querySelector('[data-since-review-rebased]')?.dataset.sinceReviewRebased==='rebase'`, 'the card says the base’s changes are left out');
    assert.equal(await js("!!document.querySelector('[data-since-review-rewritten]')"), false, 'lines compare: no rewritten note');
    await wait(
      `${sectionOne}?.querySelector('[data-since-review-fold]')?.dataset.sinceReviewFoldQuiet==='1' && ${sectionOne}.querySelectorAll('[data-since-review-only]').length===1`,
      'the re-spaced hunk folds in the explanation, the changed one stays'
    );
    await capture('rebased-explanation');
    await clickControl(win.webContents, 'changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab==='changes'", 'the Changes tab');
    await wait("document.querySelector('[data-since-review-filter-note] [data-since-review-rebased]')?.dataset.sinceReviewRebased==='rebase'", 'the filter note says the base’s changes are left out');
    await wait(
      `${changes}?.querySelector('[data-since-review-fold]')?.dataset.sinceReviewFoldQuiet==='1' && ${changes}.querySelectorAll('[data-since-review-only]').length===1`,
      'the same fold in Changes'
    );
    assert.ok((await js<string>(`${changes}.querySelector('[data-since-review-fold]').textContent`)).includes('1 hunk with spaces only'), 'the bar says what it hid');
    await capture('rebased-changes');

    step('behind');
    // ── The explanation is older than the changes: one note, and Update explanation on the card alone ──
    await returnTo('&sr-behind&sr-many');
    await wait(`!!${card}.querySelector('[data-since-review-behind]') && !!${card}.querySelector('[data-since-review-update]')`, 'the note and the card’s Update explanation');
    assert.equal(await js("document.querySelectorAll('.explanation-status').length"), 0, 'no second Update explanation on the page');
    assert.equal(await js(`${card}.querySelectorAll('.since-read-badge').length`), 0, 'no note on each section');

    step('failed summary');
    // ── A failed summary says so, and Retry asks again ──
    await returnTo('&sr-fail');
    await wait(`${summary}?.dataset.sinceReviewSummary==='failed' && !!${summary}.querySelector('[data-since-review-retry]')`, 'No summary, with Retry');
    await js(`window.fixtureSummaryFails = false; ${summary}.querySelector('[data-since-review-retry]').click()`);
    await wait(`${summary}?.dataset.sinceReviewSummary==='ready'`, 'the summary after Retry');

    step('rewritten');
    // ── A rewritten branch: no card, a note that says what it means, and Changes one click away ──
    await returnTo('&sr-rewritten', undefined, false);
    await wait("!!document.querySelector('[data-since-review-rewritten] [data-since-review-open-changes]')", 'the rewritten note');
    await js("document.querySelector('[data-since-review-open-changes]').click()");
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.dataset.prTab==='changes'", 'Open Changes');

    step('stack');
    // ── A stack: the changed sections grouped by PR, each with its own baseline ──
    await returnTo('&sr-stack', 'bounded command queue');
    await wait(`${card}?.hasAttribute('data-stack') && ${card}.querySelectorAll('[data-since-review-group]').length===2`, 'two PRs with changes');
    assert.equal(
      await js(`[...${card}.querySelectorAll('[data-since-review-group]')].every(g=>!!g.querySelector('.since-review-group-heading .since-review-baseline') && !!g.querySelector('[data-since-review-section]'))`),
      true,
      'each PR names its baseline and lists its changed sections'
    );
    assert.equal(await js(`!!${card}.querySelector('#since-review-heading [data-since-review-baseline]')`), false, 'the heading leaves the baselines to each PR');
    await capture('stack');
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
