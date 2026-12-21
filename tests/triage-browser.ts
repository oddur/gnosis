/**
 * Triage (lib/triage.ts): the guided session (#596) as its own page. Covers the sidebar's Triage row and its badge;
 * Overview's "Triage · N" into the page; the list grouped Next up, the buckets (Ready to merge, To fix) and To decide beside the card; j and k
 * moving the list with the card following; the approve guard (A on a deep step not yet opened opens the approval
 * form, Esc gives the keyboard back); a reply sent from the step; a PR opened from Triage in the same tab with the
 * Triage bar, finished there, and Back restoring the selection; a ready stack's base merged with Enter, its next PR
 * joining at the bottom under New; handled steps leaving their groups for Handled today, folded at the bottom, so each
 * group's count is its rows; the done summary once nothing is open; the outcomes kept on disk across a reload,
 * with g t back in; and the narrow strip that opens the list as a popover. Synthetic data only
 * (tests/fixtures/overview.ts, `?overview&session`): every write is recorded, never sent.
 *
 * Screenshots go to $GNOSIS_TRIAGE_SHOTS, else .impeccable/review/triage/.
 */
import { loadWorkbenchPage, screenshotsEnabled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const P = '.workspace-panel[data-workspace-active=true]';
const url = (repo: string, n: number) => `https://github.com/${repo}/pull/${n}`;
const TRIAGE = `${P} [data-guided-session]`;
const STEP = `${TRIAGE} [data-triage-card] [data-session-step]`;
const ROWS = `${TRIAGE} [data-triage-list] [data-triage-row]`;
const BAR = `${P} [data-triage-bar]`;

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  let step = 'start';
  const dir = path.resolve(process.env.GNOSIS_TRIAGE_SHOTS || '.impeccable/review/triage');
  fs.mkdirSync(dir, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    await js('document.fonts.ready');
    if (!screenshotsEnabled()) return;
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  // On a timeout: the screen, the page's text, and Triage's state on disk, so a CI-only failure says what it saw.
  const wait = async (code: string, tries = 300) => {
    for (let i = 0; i < tries; i++) {
      if (await js(code)) return;
      await new Promise((r) => setTimeout(r, 50)); // timing-ok: poll
    }
    await capture(`failure-${step}`).catch(() => undefined);
    const state = await js<string>(`JSON.stringify({
      active: document.activeElement?.outerHTML.slice(0, 200),
      rows: [...document.querySelectorAll('${ROWS}')].map((row) => [row.dataset.triageRow, row.dataset.outcome ?? '', row.getAttribute('aria-current') ?? '', [...row.querySelectorAll('[data-triage-badge]')].map((b) => b.textContent).join(' + ')]),
      card: document.querySelector('${STEP}')?.dataset.sessionStep ?? null,
      width: [window.innerWidth, Math.round(document.querySelector('${P} [data-triage]')?.getBoundingClientRect().width ?? -1), screen.width],
      narrow: !!document.querySelector('${P} [data-triage-strip]'),
      now: new Date().toISOString(),
      saved: ${SAVED},
    })`).catch((error: unknown) => `state dump failed: ${String(error)}`);
    throw Error(`Timed out in "${step}": ${code}\n${state}\n${await js<string>(`(document.querySelector('${P}')?.innerText ?? document.body.innerText).slice(0, 3000)`)}`);
  };
  // The saved days, summarized so a dump shows what matters: per account, the day, marks, New and the selection.
  const SAVED = `(() => Object.keys(localStorage).filter((key) => key.startsWith('gnosis-triage:')).map((key) => {
    try { const d = JSON.parse(localStorage.getItem(key)); return { key, day: new Date(d.day).toISOString(), seen: d.seen, order: d.order.length, marks: Object.entries(d.marks).map(([id, m]) => id.split('|').at(-1) + ':' + m.outcome + (m.act ? '/' + m.act : '')), fresh: d.fresh.map((id) => id.split('|').at(-1)), selected: d.selected?.split('|').at(-1) ?? null, open: d.open }; }
    catch (error) { return { key, error: String(error), raw: localStorage.getItem(key)?.slice(0, 300) }; }
  }))()`;
  const cdp = win.webContents.debugger;
  const CODES: Record<string, [string, number]> = { Enter: ['Enter', 13], Escape: ['Escape', 27], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], ArrowUp: ['ArrowUp', 38], ']': ['BracketRight', 221], '[': ['BracketLeft', 219] };
  const key = async (name: string, modifiers = 0) => {
    if (!cdp.isAttached()) cdp.attach('1.3');
    const [code, vk] = CODES[name] ?? [`Key${name.toUpperCase()}`, name.toUpperCase().charCodeAt(0)];
    const text = modifiers ? {} : name.length === 1 ? { text: name } : name === 'Enter' ? { text: '\r' } : {};
    await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, modifiers, ...text, windowsVirtualKeyCode: vk });
    await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, modifiers, windowsVirtualKeyCode: vk });
  };
  const type = async (text: string) => {
    if (!cdp.isAttached()) cdp.attach('1.3');
    await cdp.sendCommand('Input.insertText', { text });
  };
  const writes = () => js<{ kind: string; url: string; comment?: string }[]>('window.fixtureOverview.writes');
  const outcomes = () => js<string[]>(`[...document.querySelectorAll('${ROWS}')].map((row) => row.dataset.outcome ?? '')`);
  const HANDLED = `${TRIAGE} [data-triage-group=handled]`;
  // Each group's heading count and its rows, and Handled today's count: the open groups list open rows only.
  const groups = () =>
    js<[string, string, number][]>(`[...document.querySelectorAll('${TRIAGE} [data-triage-list] [data-triage-group]')].map((g) => [g.dataset.triageGroup, g.querySelector('.triage-group-count')?.textContent ?? '', g.querySelectorAll('[data-triage-row]').length])`);
  const handledCount = () => js<string>(`document.querySelector('${HANDLED} .triage-group-count')?.textContent ?? ''`);
  const countsMatchRows = async () => {
    for (const [group, count, rows] of await groups()) {
      if (group === 'handled' || group === 'decide') continue;
      const selectedHere = await js<number>(`document.querySelectorAll('${TRIAGE} [data-triage-group=${group}] [data-triage-row]:not([data-open])').length`);
      assert.equal(selectedHere, 0, `${group} lists open rows only`);
      assert.equal(count, String(rows), `${group}'s count is its rows`);
    }
  };
  // The card and the list's selected line are both on PR `n`.
  const onStep = (n: number) =>
    wait(`document.querySelector('${STEP}')?.dataset.sessionStep.endsWith('|#${n}') && document.querySelector('${ROWS}[aria-current=true]')?.dataset.triageRow.endsWith('|#${n}')`);
  const home = () => wait(`document.activeElement === document.querySelector('${TRIAGE}')`);
  const clickIn = (scope: string, label: string) =>
    js<boolean>(`(() => { const b = [...document.querySelectorAll('${scope} button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return !!b; })()`);
  try {
    step = 'load';
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview`);
    await js('sessionStorage.clear();localStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview&session`);
    await wait(`!!document.querySelector('${P} [data-triage-start]') && !document.querySelector('${P} [data-overview-check="unknown"]')`, 600);

    step = 'nav and badge';
    // Next up stays a preview on the Overview; its button leads to Triage with the open steps of Next up and Quick wins
    // (decisions are counted on their own group only). The sidebar's first Reviews row is Triage, with the same count.
    // Read just the displayed numbers, independent of punctuation, wording and spacing.
    const counts = (selector: string) =>
      `(document.querySelector(${JSON.stringify(selector)})?.textContent.match(/[0-9]+/g) ?? []).join(',')`;
    await wait(`${counts(`${P} [data-triage-start]`)} === '9'`);
    assert.equal(await js(`document.querySelector('${P} [data-sidebar-triage] .nav-count')?.textContent`), '9');
    assert.equal(await js(`document.querySelector('${P} .sidebar-group-reviews [data-sidebar-destination]')?.hasAttribute('data-sidebar-triage') ?? null`), true, 'Triage is the first row of Reviews');
    assert.equal(await js(`!!document.querySelector('${P} .morning')`), true, 'The Overview keeps Next up');
    await js(`document.querySelector('${P} [data-triage-start]').click()`);
    await wait(`!!document.querySelector('${TRIAGE}') && document.querySelector('${P} [data-sidebar-triage]')?.getAttribute('aria-current') === 'page'`);
    assert.equal(await js(`!!document.querySelector('${P} .morning')`), false, 'Triage is its own page');

    // A small screen (Windows runners have 1024×768) leaves the page under the strip's width with the sidebar open:
    // fold it to the rail, so the list shows beside the card.
    win.setSize(1440, 900);
    await wait(`window.innerWidth >= 1400 || screen.availWidth < 1460`);
    if (await js(`!!document.querySelector('${P} [data-triage-strip]')`)) {
      await js(`document.querySelector('.sidebar-toggle[aria-label="Collapse sidebar"]')?.click()`);
      await wait(`!document.querySelector('${P} [data-triage-strip]')`);
    }

    step = 'list and card';
    await onStep(321);
    assert.deepEqual(await js(`[...document.querySelectorAll('${TRIAGE} [data-triage-group]')].map((g) => [g.dataset.triageGroup, g.querySelectorAll('[data-triage-row]').length])`), [['next', 5], ['merge', 3], ['fix', 1], ['decide', 2]]);
    assert.match(await js<string>(`document.querySelector('${STEP} details[open] .guided-step-about').textContent`), /^Streams each build step/, 'The briefing starts expanded');
    const preview = `${STEP} [data-triage-preview]`;
    // The tooltip describes the action. The visible label identifies the selected file.
    const filePath = `document.querySelector('${preview} .triage-file-path span')?.textContent`;
    await wait(`${filePath} === 'src/build/log-stream.ts'`);
    await wait(`document.querySelector('${STEP} [data-session-facts] [data-fact=files]')?.textContent === 'src/build/log-stream.ts'`);
    // The card's top line counts the PR's files by kind of work, from the same file list.
    const mix = `${STEP} [data-session-mix] > span:only-child`;
    await wait(`${counts(mix)} === '1'`);
    assert.match(await js<string>(`document.querySelector('${mix}').textContent`), /implementation/i);
    const facts = `${STEP} [data-session-facts]`;
    const checks = `${facts} [data-fact=checks][data-tone=success]`;
    assert.equal(await js(counts(checks)), '10');
    assert.match(await js<string>(`document.querySelector('${facts} [data-fact=waited]').textContent`), /\d+\s*d/i);
    assert.match(await js<string>(`document.querySelector('${facts} [data-fact=reviews]').textContent`), /your review requested/i);
    assert.deepEqual(await outcomes(), Array(11).fill(''));
    // The first selection is an open step, and Next up's count is its rows. Nothing is handled yet.
    assert.equal(await js(`document.querySelector('${ROWS}[aria-current=true]')?.dataset.open ?? null`), 'true');
    assert.equal(await js(`document.querySelector('${TRIAGE} [data-triage-group=next] .triage-group-count')?.textContent`), '5');
    assert.equal(await js(`!!document.querySelector('${HANDLED}')`), false);
    assert.equal(await js(`!!document.querySelector('${STEP} [data-file-step=next]')`), false);
    await capture('triage-list-card');

    step = 'step search and navigation';
    await js(`document.querySelector('${P} [data-triage-help]').click()`);
    await wait(`!!document.querySelector('.triage-shortcuts')`);
    await key('Escape');
    await wait(`!document.querySelector('.triage-shortcuts')`);
    await home();
    await js(`document.querySelector('${P} .triage-tools [aria-label="Find a step"]').click()`);
    await wait(`document.activeElement?.matches('.triage-find input')`);
    await type('#324');
    await wait(`document.querySelectorAll('.triage-find button').length === 1`);
    await key('Enter');
    await onStep(324);
    await home();
    step = 'browse files within a single Triage step';
    const nextFile = `document.querySelector('${preview} [data-file-step=next]')`;
    await wait(`!!${nextFile}`);
    await js(`${nextFile}.focus();${nextFile}.click()`);
    const fileCount = counts(`${preview} .triage-file-count`);
    await wait(`${filePath} === 'src/server/events.ts' && ${fileCount} === '2,4' && !!document.querySelector('${preview} .review-file-group')`);
    await key('ArrowRight');
    await wait(`${filePath} === 'src/dashboard/BuildLog.tsx' && !!document.querySelector('${preview} .triage-no-preview')`);
    await key('ArrowLeft');
    await wait(`${filePath} === 'src/server/events.ts'`);
    await js(`document.querySelector('${preview} [data-file-step=previous]').click()`);
    await wait(`${filePath} === 'src/build/log-stream.ts'`);
    await onStep(324);
    assert.ok(await js(`document.activeElement === ${nextFile}`), 'Paging keeps the keyboard on the file controls');
    await js(`document.querySelector('${P} .triage-tools [aria-label="Previous step"]').click()`);
    await onStep(321);
    await home();
    assert.deepEqual(await outcomes(), Array(11).fill(''));

    step = 'j and k';
    // j and k move the list, and the card follows; ↓ and ↑ do the same.
    await home();
    await key('j');
    await onStep(324);
    await key('ArrowDown');
    await onStep(312);
    await key('k');
    await key('ArrowUp');
    await onStep(321);

    step = 'menu keys';
    // ↓ on a menu trigger in the card opens its menu; it does not move the list.
    await js(`document.querySelector('${STEP} [aria-label="Snooze until…"]').focus()`);
    await key('ArrowDown');
    await wait(`!!document.querySelector('[role=menu]')`);
    await onStep(321);
    await key('Escape');
    await wait(`!document.querySelector('[role=menu]')`);
    // j and k still move the list from a control in the card.
    await js(`document.querySelector('${STEP} [aria-label="Snooze until…"]').focus()`);
    await key('j');
    await onStep(324);
    await key('k');
    await onStep(321);
    await js(`document.querySelector('${TRIAGE}').focus()`);

    step = 'approve guard';
    // A deep step you have not opened: A opens the approval form instead of approving. Nothing is sent.
    await home();
    await key('a');
    await wait(`!!document.querySelector('${STEP} [data-session-approve] [data-session-unread]') && document.activeElement?.id?.startsWith('approve-')`);
    assert.equal((await writes()).filter((w) => w.kind.startsWith('review-')).length, 0, 'A on an unread deep step sends nothing');
    // Esc closes the form, and the keyboard is Triage's again.
    await key('Escape');
    await wait(`!document.querySelector('${STEP} [data-session-approve]')`);
    await home();
    // The form approves on purpose: ⌘↵ sends it, with its comment, and the selection moves to the next open step.
    await key('a');
    await wait(`document.activeElement?.id?.startsWith('approve-')`);
    await type('Read it on the branch.');
    await key('Enter', process.platform === 'darwin' ? 4 : 2);
    await wait(`window.fixtureOverview.writes.some((w) => w.kind === 'review-approve' && w.url === '${url('klang/engine', 321)}')`);
    assert.equal((await writes()).find((w) => w.kind === 'review-approve')?.comment, 'Read it on the branch.');
    await onStep(324);
    // Approved: #321 leaves Next up for Handled today, folded, and Next up's count drops with its rows.
    await wait(`document.querySelector('${HANDLED} .triage-group-count')?.textContent === '1' && !document.querySelector('${ROWS}[data-triage-row$="|#321"]')`);
    assert.equal(await js(`document.querySelector('${HANDLED} [data-triage-handled-toggle]').getAttribute('aria-expanded')`), 'false');
    await countsMatchRows();
    assert.equal(await js(`document.querySelector('${TRIAGE} [data-triage-group=next] .triage-group-count')?.textContent`), '4');
    await wait(`${counts(`${P} [data-triage-summary]`)} === '8,1'`);

    step = 're-review';
    // A small update to code you reviewed: Review the update is the primary, with its size, and A approves at once.
    await wait(`document.querySelector('${STEP} [data-session-update]')?.textContent.includes('Review the update · 42 lines')`);
    await home();
    await key('a');
    await wait(`window.fixtureOverview.writes.some((w) => w.kind === 'review-approve' && w.url === '${url('klang/engine', 324)}')`);
    await onStep(312);

    step = 'reply inline';
    // A reply waits on you: its thread shows where it sits, with a reply box, the step's primary action.
    await wait(`!!document.querySelector('${STEP} [data-session-thread] textarea')`);
    assert.match(await js<string>(`document.querySelector('${STEP} [data-session-thread]').textContent`), /is waiting on your reply/);
    assert.equal(await js(`document.querySelector('${STEP} [data-session-where]')?.textContent`), 'src/loader.ts:12');
    await js(`document.querySelector('${STEP} [data-session-thread] textarea').focus()`);
    await type('Moved it up, thanks.');
    await wait(`document.querySelector('${STEP} [data-session-thread] textarea').value === 'Moved it up, thanks.'`);
    await key('Enter', process.platform === 'darwin' ? 4 : 2);
    await wait(`window.fixtureOverview.writes.some((w) => w.kind === 'thread-reply' && w.url === '${url('klang/engine', 312)}')`);
    await onStep(322);
    assert.equal(await handledCount(), '3', 'The answered step is handled');
    assert.ok((await outcomes()).every((outcome) => outcome === ''), 'No handled row among the open ones');

    step = 'open the PR';
    // O opens the PR in this tab, with the Triage bar: its place in the list, Back, and Next with their keys.
    const panels = await js<number>(`document.querySelectorAll('.workspace-panel').length`);
    await home();
    await key('o');
    await wait(`!!document.querySelector('${BAR}')`);
    assert.equal(await js<number>(`document.querySelectorAll('.workspace-panel').length`), panels, 'The same tab, no new one');
    // Its place among the open steps as the list shows them: #322 leads Next up now that three are handled.
    assert.equal(await js(`document.querySelector('${BAR} .session-bar-position').textContent`), 'Triage · 1 of 8');
    assert.match(await js<string>(`document.querySelector('${BAR} .session-bar-next').textContent`), /^Next#323 /);
    assert.deepEqual(await js(`[...document.querySelectorAll('${BAR} button kbd')].map((k) => k.textContent)`), ['[', ']']);
    assert.equal(await js(`document.querySelector('${BAR}').dataset.finished ?? null`), null, 'Not done here yet');

    step = 'done here';
    // A review submitted on the PR finishes it here: Done here, and Next becomes the bar's one filled action.
    assert.ok(await clickIn(P, 'Review PR #322'), 'The PR offers its review');
    await wait(`!!document.querySelector('[role=dialog] input[value=APPROVE]')`);
    await js(`document.querySelector('[role=dialog] input[value=APPROVE]').click()`);
    await wait(`[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'Submit review' && !b.disabled)`);
    assert.ok(await clickIn('[role=dialog]', 'Submit review'));
    await wait(`document.querySelector('${BAR}')?.dataset.finished === 'true'`);
    assert.match(await js<string>(`document.querySelector('${BAR}').textContent`), /Done here/);
    assert.ok(await clickIn('[role=dialog]', 'Done'));
    await wait(`!document.querySelector('[role=dialog]')`);
    await capture('triage-bar-done');

    step = 'back from the PR';
    // [ goes back to Triage in the same tab, on this PR's step, now marked moved.
    await js(`document.activeElement?.blur()`);
    await key('[');
    await onStep(322);
    assert.equal(await js(`!!document.querySelector('${BAR}')`), false);
    // Reviewed on the PR: handled, it shows under Handled today, folded but for this one selected row, and j goes on
    // from its place.
    await wait(`document.querySelector('${HANDLED} [data-triage-row$="|#322"]')?.dataset.outcome === 'done'`);
    assert.equal(await handledCount(), '4');
    await home();
    await key('j');
    await onStep(323);
    await wait(`!document.querySelector('${HANDLED} [data-triage-row]')`);

    step = 'merge a stack base';
    // The ready stack's base is a quick win. Enter takes its primary action, the merge; Esc on the confirmation gives
    // the keyboard back to Triage.
    await js(`document.querySelector('${ROWS}[data-triage-row$="|#308"]').click()`);
    await onStep(308);
    assert.deepEqual(await js(`[...document.querySelectorAll('${STEP} .triage-stack button')].map(b => b.querySelector('span').textContent)`), ['#308', '#309']);
    assert.equal(await js(`!!document.querySelector('${STEP} [data-session-mute]')`), false, 'No Mute on your own PR');
    await home();
    await key('Enter');
    await wait(`[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'Merge pull request')`);
    await key('Escape');
    await wait(`!document.querySelector('[role=dialog]')`);
    await home();
    await key('Enter');
    await wait(`[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'Merge pull request')`);
    assert.ok(await clickIn('[role=dialog]', 'Merge pull request'));
    await wait(`window.fixtureOverview.writes.some((w) => w.kind === 'merge' && w.url === '${url('klang/cli', 308)}')`);
    // Merged: the selection moves on, and the stack's next PR joins at the bottom, under New, below the selection.
    // A done row goes to Handled today.
    await wait(`document.querySelector('${HANDLED} .triage-group-count')?.textContent === '5' && !document.querySelector('${ROWS}[data-triage-row$="|#308"]') && !!document.querySelector('${ROWS}[aria-current=true]')`);
    await countsMatchRows();
    await wait(`!!document.querySelector('${TRIAGE} [data-triage-group=new] [data-triage-row$="|#309"]')`);
    const order = await js<string[]>(`[...document.querySelectorAll('${ROWS}')].map((row) => row.dataset.triageRow)`);
    const selectedAt = await js<number>(`[...document.querySelectorAll('${ROWS}')].findIndex((row) => row.getAttribute('aria-current') === 'true')`);
    assert.ok(order.findIndex((id) => id.endsWith('|#309')) > selectedAt, 'New joins below the selection');
    await capture('triage-new');

    step = 'snooze';
    // Z snoozes the selected step: it leaves its group for Handled today, the group's count drops, and the selection
    // moves on to an open step.
    const snoozed = await js<string>(`document.querySelector('${STEP}').dataset.sessionStep`);
    const snoozedGroup = await js<string>(`document.querySelector('${ROWS}[aria-current=true]').closest('[data-triage-group]').dataset.triageGroup`);
    const groupCount = () => js<string>(`document.querySelector('${TRIAGE} [data-triage-group=${snoozedGroup}] .triage-group-count')?.textContent ?? ''`);
    const countBefore = Number(await groupCount());
    await home();
    await key('z');
    await wait(`document.querySelector('${HANDLED} .triage-group-count')?.textContent === '6' && !document.querySelector('${ROWS}[data-triage-row="${snoozed}"]')`);
    await wait(`!!document.querySelector('${ROWS}[aria-current=true][data-open]')`);
    assert.equal(Number((await groupCount()) || '0'), countBefore - 1, `${snoozedGroup}'s count drops`);
    await countsMatchRows();
    // Unfolded, Handled today shows the snoozed row with its mark, below every open row, and the choice is kept.
    await js(`document.querySelector('${HANDLED} [data-triage-handled-toggle]').click()`);
    await wait(`document.querySelector('${HANDLED} [data-triage-row="${snoozed}"]')?.dataset.outcome === 'snoozed'`);
    assert.equal(await js(`document.querySelectorAll('${HANDLED} [data-triage-row]').length`), 6);
    assert.match(await js<string>(`document.querySelector('${HANDLED} [data-triage-row="${snoozed}"]').getAttribute('aria-label')`), /: snoozed$/);
    await capture('triage-handled');
    // A click on it selects it: the card says it is snoozed.
    await js(`document.querySelector('${HANDLED} [data-triage-row="${snoozed}"]').click()`);
    await wait(`document.querySelector('${STEP}')?.dataset.sessionStep === ${JSON.stringify(snoozed)} && [...document.querySelectorAll('${STEP} [role=status]')].some((s) => s.textContent.startsWith('Snoozed'))`);
    await js(`document.querySelector('${HANDLED} [data-triage-handled-toggle]').click()`);
    await wait(`document.querySelector('${HANDLED} [data-triage-handled-toggle]').getAttribute('aria-expanded') === 'false'`);
    // Back to an open step, then the snooze wakes: the step is open again, at the bottom under New, so nothing moves
    // above the selection.
    await js(`document.querySelector('${ROWS}[data-open]').click()`);
    await wait(`!!document.querySelector('${ROWS}[aria-current=true][data-open]')`);
    // The PR's address, from the day Triage saved.
    const snoozedUrl = await js<string>(`Object.keys(localStorage).filter((key) => key.startsWith('gnosis-triage:')).map((key) => JSON.parse(localStorage.getItem(key)).steps[${JSON.stringify(snoozed)}]?.url).find(Boolean) ?? ''`);
    const woke = await js<string[]>(`window.fixtureSnoozeWake(${JSON.stringify(snoozedUrl)}, { kind: 'comment', actor: 'lena' })`);
    assert.ok(woke.length > 0, `The fixture woke ${snoozedUrl}`);
    const selectedBefore = await js<string>(`document.querySelector('${ROWS}[aria-current=true]').dataset.triageRow`);
    const above = () => js<string[]>(`(() => { const rows = [...document.querySelectorAll('${ROWS}')].map((row) => row.dataset.triageRow); return rows.slice(0, rows.indexOf(${JSON.stringify(selectedBefore)})); })()`);
    const aboveBefore = await above();
    await wait(`document.querySelector('${TRIAGE} [data-triage-group=new] [data-triage-row="${snoozed}"]')?.dataset.open === 'true'`);
    assert.equal(await handledCount(), '5');
    assert.deepEqual(await above(), aboveBefore, 'Nothing moved above the selection');
    await countsMatchRows();

    step = 'done';
    // Skip whatever is still open: Triage is done, with today's tally and no celebration.
    for (let i = 0; i < 12 && !(await js(`!!document.querySelector('${TRIAGE} [data-triage-done]')`)); i++) {
      const before = await js<string>(`document.querySelector('${STEP}')?.dataset.sessionStep ?? ''`);
      await home();
      await key('s');
      await wait(`(document.querySelector('${STEP}')?.dataset.sessionStep ?? '') !== ${JSON.stringify(before)} || !!document.querySelector('${TRIAGE} [data-triage-done]')`);
    }
    await wait(`!!document.querySelector('${TRIAGE} [data-triage-done]')`);
    const tally = await js<string>(`document.querySelector('${TRIAGE} [data-triage-tally]').textContent`);
    for (const part of ['1 merged', '3 reviewed', '1 reply sent', 'skipped']) assert.ok(tally.includes(part), `The tally says ${part}: ${tally}`);
    assert.equal(await js(`document.querySelector('${TRIAGE} [data-triage-done] h2').textContent`), 'Triage done');
    await wait(`document.querySelector('${P} [data-sidebar-triage] .nav-count')?.textContent === '0'`);
    await capture('triage-done');

    step = 'kept on disk';
    // A reload keeps the day: g t comes back to Triage, done, every outcome where it was. Handled today is unfolded
    // first, so every row shows, and stays unfolded for the day.
    await js(`document.querySelector('${HANDLED} [data-triage-handled-toggle]').click()`);
    await wait(`document.querySelectorAll('${ROWS}').length === 12`);
    const kept = await js<[string, string][]>(`[...document.querySelectorAll('${ROWS}')].map((row) => [row.dataset.triageRow, row.dataset.outcome ?? ''])`);
    // keep-progress: the fixture keeps localStorage across this load, as the app keeps it across a restart. The tab
    // may come back on Triage itself; from the Overview, g t goes there.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview&session&keep-progress`);
    await wait(`!!document.querySelector('${P} [data-triage-start]') || !!document.querySelector('${TRIAGE}')`, 600);
    if (!(await js(`!!document.querySelector('${TRIAGE}')`))) {
      await js(`document.activeElement?.blur()`);
      await key('g');
      await key('t');
    }
    await wait(`!!document.querySelector('${TRIAGE} [data-triage-done]')`);
    // Every row keeps its place and its mark. The fixture starts over on reload, so #308 is unmerged again and #309,
    // the stack's next PR, is no longer on the page: its row reads as moved on.
    const expected = kept.map(([id, outcome]) => [id, id.endsWith('|#309') ? 'done' : outcome]);
    await wait(`${JSON.stringify(JSON.stringify(expected))} === JSON.stringify([...document.querySelectorAll('${ROWS}')].map((row) => [row.dataset.triageRow, row.dataset.outcome ?? '']))`);

    step = 'narrow';
    // Narrow, the list folds to one line above the card, and opens as a popover.
    win.setSize(760, 900);
    await wait(`window.innerWidth <= 760`);
    await wait(`!!document.querySelector('${TRIAGE} [data-triage-strip]') && !document.querySelector('${TRIAGE} nav[data-triage-list]')`);
    await js(`document.querySelector('${TRIAGE} [data-triage-strip] button').click()`);
    await wait(`document.querySelectorAll('[data-triage-popover] [data-triage-row]').length === 12`);
    await capture('triage-narrow-popover');
    await js(`document.querySelectorAll('[data-triage-popover] [data-triage-row]')[1].click()`);
    await onStepNarrow(324);
    await wait(`document.querySelector('${TRIAGE} .triage-neighbor[aria-current=true] small')?.textContent.includes('#324')`);
    // The strip counts what the heading counts: one number of open steps, never a position among every line.
    const strip = await js<string>(`document.querySelector('${TRIAGE} [data-triage-strip] .triage-strip-position').textContent`);
    const summary = await js<string>(`document.querySelector('${P} [data-triage-summary]').textContent`);
    assert.match(strip, /^(\d+ open|Nothing open)$/);
    assert.ok(summary.startsWith(strip), `strip "${strip}" vs heading "${summary}"`);
    // Enter on the strip opens the list; it is not the card's primary action.
    const before = (await writes()).length;
    await js(`document.querySelector('${TRIAGE} [data-triage-strip] button').focus()`);
    await key('Enter');
    await wait(`!!document.querySelector('[data-triage-popover]')`);
    assert.ok(await js(`document.querySelector('${STEP}')?.dataset.sessionStep.endsWith('|#324')`), 'The card stays on its step');
    assert.equal((await writes()).length, before, 'Nothing was done');
    await key('Escape');
    await wait(`!document.querySelector('[data-triage-popover]')`);
    await capture('triage-narrow');

    step = 'long values';
    // A PR with every long value at once (`triage-long`): a long repository and author, a six-digit number, a big change,
    // files of every kind. Nothing in the card's head overlaps or leaves the card, at the usual widths and narrow.
    win.setSize(1440, 900);
    await wait(`window.innerWidth >= 1400 || screen.availWidth < 1460`);
    await js('sessionStorage.clear();localStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview&session&triage-long`);
    await wait(`!!document.querySelector('${P} [data-triage-start]')`, 600);
    await js(`document.querySelector('${P} [data-triage-start]').click()`);
    await wait(`!!document.querySelector('${STEP}')`);
    const LONG = '|#104857';
    if (await js(`!!document.querySelector('${TRIAGE} [data-triage-strip]')`)) {
      await js(`document.querySelector('${TRIAGE} [data-triage-strip] button').click()`);
      await wait(`!!document.querySelector('[data-triage-popover] [data-triage-row$="${LONG}"]')`);
      await js(`document.querySelector('[data-triage-popover] [data-triage-row$="${LONG}"]').click()`);
    } else {
      await wait(`!!document.querySelector('${ROWS}[data-triage-row$="${LONG}"]')`);
      await js(`(() => { const row = document.querySelector('${ROWS}[data-triage-row$="${LONG}"]'); (row.querySelector('button') ?? row).click(); })()`);
    }
    await wait(`document.querySelector('${STEP}')?.dataset.sessionStep.endsWith('${LONG}') && !document.querySelector('[data-triage-popover]')`);
    await wait(`document.querySelectorAll('${STEP} [data-session-mix] > span').length === 6 && !!document.querySelector('${STEP} [data-session-facts] [data-fact=files]')`);
    // Geometry only: what overlaps, leaves the card, or is cut where it should not be.
    const LAYOUT = `(() => {
      const step = document.querySelector('${STEP}');
      const card = step.getBoundingClientRect();
      const name = (el) => el.dataset.fact ?? (typeof el.className === 'string' && el.className ? el.className : el.tagName);
      const shown = (el) => el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
      const problems = [];
      for (const el of step.querySelectorAll('.guided-step-identity, .guided-step-identity *')) {
        if (shown(el) && el.getBoundingClientRect().right > card.right + 0.5) problems.push('leaves the card: ' + name(el));
      }
      for (const el of step.querySelectorAll('.guided-step-ref, [data-session-mix], [data-session-facts]')) {
        if (el.scrollWidth > el.clientWidth + 1) problems.push('overflows: ' + name(el));
      }
      // Items on one line sit side by side: their boxes are disjoint on the x axis.
      const disjoint = (selector) => {
        const boxes = [...step.querySelectorAll(selector)].filter(shown).map((el) => [name(el), el.getBoundingClientRect()]);
        // One line within a pixel and a half: sub-pixel layout must not read as a second line.
        const middles = boxes.map(([, r]) => r.top + r.height / 2);
        if (middles.length && Math.max(...middles) - Math.min(...middles) >= 1.5) problems.push('not one line: ' + selector);
        boxes.sort((a, b) => a[1].left - b[1].left);
        for (let i = 1; i < boxes.length; i++) if (boxes[i][1].left < boxes[i - 1][1].right - 0.5) problems.push('overlap: ' + boxes[i - 1][0] + ' / ' + boxes[i][0]);
      };
      disjoint('.guided-step-ref .morning-icon, .guided-step-repo, .guided-step-number, .guided-step-author, .guided-step-size');
      disjoint('[data-session-facts] > li');
      // The reviewers are not cut short to make room for the paths: the paths give way first.
      const reviews = step.querySelector('[data-session-facts] [data-fact=reviews]');
      if (reviews && reviews.scrollWidth > reviews.clientWidth + 1) problems.push('reviewers cut short');
      return problems;
    })()`;
    for (const width of [1440, 1100, 760]) {
      win.setSize(width, 900);
      await wait(`Math.abs(window.innerWidth - ${width}) < 40 || window.innerWidth < ${width}`);
      await wait(`${LAYOUT}.length === 0`, 40).catch(() => undefined);
      assert.deepEqual(await js<string[]>(LAYOUT), [], `The long PR's card at ${width}px`);
      await capture(`triage-long-${width}`);
    }

    step = 'badges';
    // Row badges (lib/triage-badges.ts) from the saved state `triage-badges` seeds: Explanation ready, Updated with the
    // queue's words, Partly viewed, at most two a row, each one line that never leaves its row, the first badge whole
    // and every badge's word in view, beside the card, at the list's narrowest column, and in the narrow popover.
    win.setSize(1440, 900);
    await wait(`window.innerWidth >= 1400 || screen.availWidth < 1460`);
    await js('sessionStorage.clear();localStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview&session&triage-badges&keep-progress`);
    // keep-progress may bring the tab back on Triage itself; from the Overview, its button goes there.
    await wait(`!!document.querySelector('${P} [data-triage-start]') || !!document.querySelector('${TRIAGE}')`, 600);
    if (!(await js(`!!document.querySelector('${TRIAGE}')`))) await js(`document.querySelector('${P} [data-triage-start]').click()`);
    await wait(`!!document.querySelector('${STEP}')`);
    if (await js(`!!document.querySelector('${P} [data-triage-strip]')`)) {
      await js(`document.querySelector('.sidebar-toggle[aria-label="Collapse sidebar"]')?.click()`);
      await wait(`!document.querySelector('${P} [data-triage-strip]')`);
    }
    const badgesOf = (n: number, scope = ROWS) =>
      js<[string, string][]>(`[...(document.querySelector('${scope}[data-triage-row$="|#${n}"]')?.querySelectorAll('[data-triage-badge]') ?? [])].map((b) => [b.dataset.triageBadge, b.textContent])`);
    await wait(`document.querySelectorAll('${ROWS}[data-triage-row$="|#322"] [data-triage-badge]').length === 2 && !!document.querySelector('${ROWS}[data-triage-row$="|#324"] [data-triage-badge]')`);
    const ready = await badgesOf(321);
    assert.deepEqual(ready.map(([kind]) => kind), ['ready'], 'An explanation never opened is ready');
    assert.match(ready[0][1], /Explanation ready/);
    // An update after the version opened, with files partly viewed: two badges, Updated first. It is also current and
    // not opened, but Updated takes Explanation ready's place.
    const both = await badgesOf(322);
    assert.deepEqual(both.map(([kind]) => kind), ['updated', 'partly'], 'Updated, then Partly viewed');
    assert.match(both[0][1], /^Updated\b.*\b2 rewritten\b/);
    assert.match(both[1][1], /Partly viewed.*\b3 of 8 files\b/);
    assert.match(await js<string>(`document.querySelector('${ROWS}[data-triage-row$="|#322"]').getAttribute('aria-label')`), /2 sections rewritten.*Partly viewed/, 'The row’s name says its badges');
    const behind = await badgesOf(323);
    assert.deepEqual(behind.map(([kind]) => kind), ['updated']);
    assert.match(behind[0][1], /since you read/i, 'Further behind: no count');
    const partly = await badgesOf(324);
    assert.deepEqual(partly.map(([kind]) => kind), ['partly']);
    assert.match(partly[0][1], /\b2 of 5 files\b/);
    // Read in the same store as #324's count: every file viewed is not partly viewed.
    assert.deepEqual(await badgesOf(312), [], 'Every file viewed: no badge');
    assert.equal(await js(`[...document.querySelectorAll('${ROWS}')].every((row) => row.querySelectorAll('[data-triage-badge]').length <= 2)`), true, 'At most two badges a row');
    // Geometry: each row's title, ref and badges are one line each, badges stay inside the row, the first is whole and
    // every badge shows its word.
    const NO_WRAP = (rows: string) => `(() => {
      const problems = [];
      const canvas = document.createElement('canvas').getContext('2d');
      const oneLine = (el) => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) + 3;
      for (const row of document.querySelectorAll('${rows}')) {
        const id = row.dataset.triageRow.split('|').at(-1);
        const line = row.querySelector('[data-triage-badges]');
        for (const el of [row.querySelector('.triage-row-title'), row.querySelector('.triage-row-ref')]) if (!oneLine(el)) problems.push(id + ': wraps: ' + el.className);
        if (!line) continue;
        const box = row.getBoundingClientRect();
        const badges = [...line.children];
        const middles = badges.map((b) => { const r = b.getBoundingClientRect(); return r.top + r.height / 2; });
        if (Math.max(...middles) - Math.min(...middles) >= 1.5) problems.push(id + ': badges on two lines');
        badges.forEach((b, i) => {
          const style = getComputedStyle(b);
          if (!oneLine(b)) problems.push(id + ': badge wraps: ' + b.textContent);
          if (b.getBoundingClientRect().right > box.right + 0.5) problems.push(id + ': badge leaves the row: ' + b.textContent);
          if (i === 0 && b.scrollWidth > b.clientWidth + 1) problems.push(id + ': first badge cut: ' + b.textContent);
          canvas.font = style.font;
          const word = canvas.measureText(b.textContent.split(' · ')[0]).width;
          if (b.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) < word - 1) problems.push(id + ': word cut: ' + b.textContent);
        });
      }
      return problems;
    })()`;
    assert.deepEqual(await js<string[]>(NO_WRAP(ROWS)), [], 'Badges at 1440px');
    await capture('triage-badges-light');
    await js("document.documentElement.classList.add('dark')");
    await wait(`getComputedStyle(document.querySelector('${ROWS} [data-triage-badge]')).color !== '' && document.documentElement.classList.contains('dark')`);
    assert.deepEqual(await js<string[]>(NO_WRAP(ROWS)), [], 'Badges in dark');
    await capture('triage-badges-dark');
    await js("document.documentElement.classList.remove('dark')");
    // Even squeezed to 280px, two badges still fit on one line.
    await js(`document.querySelector('${TRIAGE} [data-triage-list]').style.width = '280px'`);
    await wait(`Math.round(document.querySelector('${TRIAGE} [data-triage-list]').getBoundingClientRect().width) === 280`);
    assert.deepEqual(await js<string[]>(NO_WRAP(ROWS)), [], 'Badges in a 280px list');
    await capture('triage-badges-280');
    await js(`document.querySelector('${TRIAGE} [data-triage-list]').style.width = ''`);
    // Narrow: the list is the popover; its rows keep their badges on one line.
    win.setSize(760, 900);
    await wait(`window.innerWidth <= 800`);
    await wait(`!!document.querySelector('${TRIAGE} [data-triage-strip]')`);
    await js(`document.querySelector('${TRIAGE} [data-triage-strip] button').click()`);
    const POPOVER_ROWS = '[data-triage-popover] [data-triage-row]';
    await wait(`document.querySelectorAll('${POPOVER_ROWS}[data-triage-row$="|#322"] [data-triage-badge]').length === 2`);
    assert.deepEqual((await badgesOf(322, POPOVER_ROWS)).map(([kind]) => kind), ['updated', 'partly']);
    assert.deepEqual(await js<string[]>(NO_WRAP(POPOVER_ROWS)), [], 'Badges in the narrow popover');
    await capture('triage-badges-popover');

    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture(`failure-${step}`).catch(() => undefined);
    win.destroy();
    app.exit(1);
  }

  // Narrow, the list is in the popover: only the card says which step is selected.
  async function onStepNarrow(n: number) {
    await wait(`document.querySelector('${STEP}')?.dataset.sessionStep.endsWith('|#${n}') && !document.querySelector('[data-triage-popover]')`);
  }
});
