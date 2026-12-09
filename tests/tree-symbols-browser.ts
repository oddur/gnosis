import { loadWorkbenchPage, waitFor, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { chooseWorkspaceMenuItem } from './workspace-menu';
import { SYMBOL_LINKS_DUP_FILE, SYMBOL_LINKS_TALL_FILE, TREE_SYMBOLS_FILE, TREE_SYMBOLS_LONG_FILE, TREE_SYMBOLS_MOVE_SOURCE, TREE_SYMBOLS_MOVE_TARGET, TREE_SYMBOLS_NEXT_FILE } from './fixtures/tree-symbols';

/**
 * The Changes tree's changed symbols (Settings › Review, Beta; components/ChangesSymbolTree.tsx). `?tree-symbols`
 * (tests/fixtures/tree-symbols.ts) turns the setting on and adds `src/symbols/store.ts`: a new import, `flush` changed
 * inside an unchanged class `Store`, `gone` removed and `added` added.
 *
 * - The file expands to its symbols, nested: Imports first, then Store › flush, gone, added.
 * - Clicking the file's name opens it; only its chevron expands and collapses it.
 * - Clicking a symbol scrolls the diff to it and lights its row.
 * - V marks the symbol Viewed, and goes on to the next one: the file's outline ticks it, and the file itself stays
 *   unviewed.
 * - The file row then shows its progress, 1/4 (Imports counts as one), as the outline does, and its folder the sum of
 *   what is known; V on Imports ticks it in the tree and the outline.
 * - The last tick marks the file Viewed (lib/symbol-file-sync.ts): its row reads Viewed and its header's checkbox is
 *   ticked, but it stays open while the reader is on it, and collapses once n takes them on to the next file.
 * - n and Shift+N go to the next and previous unviewed symbol, on into `src/symbols/tasks.ts`, lighting each row; at
 *   the end a notice says there are none after it.
 * - A function moved across files is one item, its new copy: the old copy reads "Moved", goes to the new copy, and
 *   reads "✓ moved" once V ticks the new one.
 * - V on a file without symbols (an SVG) marks it Viewed, and again unviewed.
 * - Reset viewed clears every file and tick of these changes, and its toast's Undo puts them back.
 * - Enter on the item under review opens the comment composer on its lines; ⌘↩ adds the draft and puts the keyboard back
 *   on its row; ⌘⇧↩ adds it and goes on as V does.
 * - Space peeks at a symbol: its own diff and the changed symbols calling it (start calls flush); Enter on a caller
 *   peeks at it, Backspace goes back, Esc closes with the keyboard back on the row, V marks it without moving on.
 * - With Symbols on, a second row shows Auto-mark and Peek on hover; with Peek on hover off the setting is saved, the
 *   tree reads it as off, and Space still peeks.
 * - Review with V: with Unviewed only, V from a file's top goes to its first item, then ticks each item and goes on,
 *   lighting and focusing the next row, out of store.ts and through every file, files without symbols one stop each,
 *   to "Everything viewed" with its Review PR action; Shift+V takes the last one back.
 * - Search matches a symbol's name.
 * - With the setting off, the tree is the plain file tree again.
 * - Symbol links (`?symbol-links`): inline code in a review thread and in the explanation that names a changed symbol is
 *   a link, an ambiguous name is not; a comment's link goes to the symbol in Changes, the explanation's goes to its own
 *   section when one shows the symbol, else to Changes.
 * - ⌘-click in a diff (components/DiffSymbolLinks.tsx): with ⌘ held, a call to a changed method under the pointer is
 *   underlined, and a click goes to it; an unchanged name, a function called as a member, a local that shadows a
 *   changed function, a name at its own definition and a hover without ⌘ underline nothing; without ⌘ a linking name
 *   gets a dotted underline. A name only an unopened file defines (`tall`) links too, and ⌘-click opens that file. ⌘ held on its own underlines every linking name on screen and every link in review text,
 *   until it is released or another key is pressed with it. A selection of exactly that name offers "Go to flush". The same in the
 *   Explanation's diff, where flush, shown by no section, opens Changes.
 *
 * Every step waits for what the page shows; none sleeps for a fixed time.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    useContentSize: true,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const errors: string[] = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' && !message.includes('ResizeObserver')) errors.push(message);
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 400) + ': ' + String(error));
    }) as Promise<T>;
  const wait = (expression: string, tries = 400) =>
    waitFor(win.webContents, expression, { timeoutMs: Math.max(15_000, tries * 40) }).catch((error: unknown) => {
      throw Error(`${(error as Error).message}\n${errors.join('\n')}`);
    });
  const clickButton = (label: string) =>
    js(
      `(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()===${JSON.stringify(label)}||e.getAttribute('aria-label')===${JSON.stringify(label)}));if(!e)throw Error('Missing '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  const fileRow = `.commit-stream-row[data-file=${JSON.stringify(TREE_SYMBOLS_FILE)}]`;
  // Tree rows live in Pierre's shadow DOM; their names carry invisible marks (lib/tree-symbol-paths.ts).
  const install = () =>
    js(
      `window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];` +
        `window.treeName=e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'');` +
        `window.treeRows=()=>window.deepAll('[role=treeitem]').map(e=>({name:window.treeName(e),level:Number(e.getAttribute('aria-level')),expanded:e.getAttribute('aria-expanded'),lit:e.getAttribute('data-item-git-status')==='untracked',decoration:e.querySelector('[data-item-section=decoration]')?.textContent.trim()??''}));` +
        `window.treeRow=n=>window.deepAll('[role=treeitem]').find(e=>window.treeName(e)===n);` +
        // The tree row with the keyboard, by activeElement through shadow roots: :focus matches only while the window
        // itself has the system focus, which a CI window under a virtual display often does not.
        `window.focusedTreeRow=()=>{let e=document.activeElement;while(e&&e.shadowRoot&&e.shadowRoot.activeElement)e=e.shadowRoot.activeElement;const r=e&&e.closest&&e.closest('[role=treeitem]');return r?window.treeName(r):''};void 0`
    );
  const rows = () => js<{ name: string; level: number; expanded: string | null; lit: boolean; decoration: string }[]>('window.treeRows()');
  const openChanges = async () => {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?tree-symbols`);
    await waitForWorkbenchQueue(win.webContents);
    await install();
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Open PR')");
    await clickButton('Open PR');
    await wait("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Changes')");
    await clickButton('Changes');
    await wait("!!document.querySelector('.changes-file-tree')");
  };
  const name = TREE_SYMBOLS_FILE.slice(TREE_SYMBOLS_FILE.lastIndexOf('/') + 1);
  const expandedState = () => js<string | null>(`window.treeRow(${JSON.stringify(name)})?.getAttribute('aria-expanded')??null`);
  const clickChevron = () => js(`window.treeRow(${JSON.stringify(name)}).querySelector('[data-item-section=icon]').click()`);

  try {
    await openChanges();
    await wait(`!!window.treeRow(${JSON.stringify(name)})`);
    // A file with symbol support has a chevron; one without (the SVG) does not.
    assert.notEqual(await expandedState(), null, 'store.ts expands');
    assert.equal(await js("window.treeRow('flow.svg')?.getAttribute('aria-expanded')??null"), null, 'An image has no symbols');

    // ── The name opens the file; the chevron alone expands and collapses it ──
    if ((await expandedState()) === 'true') {
      await clickChevron();
      await wait(`window.treeRow(${JSON.stringify(name)})?.getAttribute('aria-expanded')==='false'`);
    }
    await js(`window.treeRow(${JSON.stringify(name)}).querySelector('[data-item-section=content]').click()`);
    await wait(`document.querySelector(${JSON.stringify(fileRow)})?.dataset.active==='true' && !!document.querySelector(${JSON.stringify(fileRow + ' .changes-diff')})`);
    // Selecting the file opens it in the tree by itself: the current file shows what it touches.
    await wait(`window.treeRow(${JSON.stringify(name)})?.getAttribute('aria-expanded')==='true'`);
    await clickChevron();
    await wait(`window.treeRow(${JSON.stringify(name)})?.getAttribute('aria-expanded')==='false'`);
    assert.equal(await js(`document.querySelector(${JSON.stringify(fileRow)})?.dataset.active`), 'true', 'The chevron leaves the open file as it was');
    await clickChevron();
    await wait(`window.treeRow(${JSON.stringify(name)})?.getAttribute('aria-expanded')==='true'`);

    // ── Nested symbols, top-level changes first ──
    await wait("!!window.treeRow('added')");
    const tree = await rows();
    const at = tree.findIndex((r) => r.name === name);
    const level = tree[at].level;
    const under = tree.slice(at + 1).filter((r, i, all) => all.slice(0, i + 1).every((x) => x.level > level));
    console.log('store.ts rows:', JSON.stringify(under.map((r) => [r.name, r.level - level, r.decoration])));
    assert.deepEqual(
      under.map((r) => [r.name, r.level - level]),
      [
        ['Imports', 1],
        ['Store', 1],
        ['flush', 2],
        ['gone', 1],
        ['added', 1],
      ],
      'The file lists Imports, then the class with its changed method, then the removed and added functions'
    );
    assert.equal(under.find((r) => r.name === 'flush')?.decoration, '+1−1', 'A symbol row counts its changes');

    // ── A symbol jumps the diff to it and lights its row ──
    await js("window.treeRow('flush').querySelector('[data-item-section=content]').click()");
    await wait("window.treeRows().find(r=>r.name==='flush')?.lit===true");
    await wait(
      `(()=>{const s=document.querySelector('.commit-diff-stream').getBoundingClientRect();const line=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(fileRow)})).find(e=>e.textContent.includes('flush() {'));if(!line)return false;const b=line.getBoundingClientRect();return b.top>=s.top&&b.bottom<=s.top+s.height/2})()`
    );
    // Landed, as the reader is before the V below (an eased jump passes the line through view on its way).
    await waitSettled(win.webContents, 'changes-jump');

    // ── The one-time tip names V, until the first V ──
    const hint = "!!document.querySelector('.changes-tree-hint')";
    await wait(hint);
    assert.match(await js<string>("document.querySelector('.changes-tree-hint').textContent"), /Press V to mark what you’re reading/);
    // ── V marks the symbol Viewed, shared with the outline, and goes on; the file stays unviewed ──
    // The reader picks the row, as a click does: it becomes the item under review, which V acts on.
    await js("(()=>{const r=window.treeRow('flush');r.querySelector('[data-item-section=content]').click();r.focus()})()");
    await js("window.treeRow('flush').dispatchEvent(new KeyboardEvent('keydown',{key:'v',bubbles:true,composed:true,cancelable:true}))");
    await wait("window.treeRows().find(r=>r.name==='flush')?.decoration==='✓'");
    await wait(`!${hint}`);
    await wait(
      `[...document.querySelectorAll(${JSON.stringify(fileRow + ' .diff-outline-go')})].some(b=>b.textContent.includes('flush')&&b.closest('[data-viewed]'))`
    );
    assert.notEqual((await rows()).find((r) => r.name === name)?.decoration, 'Viewed', 'The file stays unviewed');
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(fileRow + ' .changes-diff')})`), true, 'The file stays open');

    // ── The file row shows how many of its symbols are viewed; its folder sums what is known ──
    // The file's top-level changes (Imports) count as one more: flush, gone, added and Imports.
    await wait(`window.treeRows().find(r=>r.name===${JSON.stringify(name)})?.decoration==='1/4'`);
    const outlineProgress = () => js<string>(`document.querySelector(${JSON.stringify(fileRow + ' .diff-outline-end')})?.textContent.trim()??''`);
    await wait(`document.querySelector(${JSON.stringify(fileRow + ' .diff-outline-end')})?.textContent.trim()==='1/4 viewed'`);
    // tasks.ts counts towards the folder once its symbols are known (the prefetch may not have read it yet).
    await wait("/^1\\/(4|6)$/.test(window.treeRows().find(r=>r.name==='symbols')?.decoration??'')");

    // ── n and Shift+N: the next and previous unviewed symbol, across files ──
    const press = (key: string) =>
      js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},shiftKey:${key === 'N'},bubbles:true,cancelable:true}))`);
    // A record of what happens between presses, for a timeout's report: every notice shown (they leave after a few
    // seconds), the events that count as the reader moving, and each change of focus.
    await js(`(()=>{window.__log=[];const t0=performance.now();const log=(m)=>window.__log.push(Math.round(performance.now()-t0)+' '+m);
      new MutationObserver(()=>{for(const t of document.querySelectorAll('.app-toast'))if(!t.dataset.logged){t.dataset.logged='1';log('toast '+t.textContent)}}).observe(document.body,{childList:true,subtree:true});
      for(const type of ['wheel','pointerdown','touchstart'])document.addEventListener(type,(e)=>log(type+' '+(e.target&&e.target.className||e.target&&e.target.tagName)),true);
      document.addEventListener('keydown',(e)=>log('key '+e.key),true);
      document.addEventListener('focusin',(e)=>{let a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;log('focus '+(a&&(a.getAttribute('aria-label')||a.className||a.tagName)||'').toString().replace(/[\u2061-\u2064\u200b\u200c]/g,'').slice(0,40))},true);
      return true})()`);
    // On a timeout, say where things stood: what is lit, any notice, the active file and the rows, so a CI failure
    // names the cause.
    const lit = (symbol: string) =>
      wait(`window.treeRows().find(r=>r.name===${JSON.stringify(symbol)})?.lit===true`).catch(async (error: unknown) => {
        const state = await js(
          `({log:(window.__log||[]).slice(-40),lit:window.treeRows().filter(r=>r.lit).map(r=>r.name),toasts:[...document.querySelectorAll('.app-toast')].map(t=>t.textContent),active:document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file,rows:window.treeRows().map(r=>r.name+' '+r.decoration)})`
        ).catch(() => 'unreadable');
        throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
      });
    /**
     * Waits for the keyboard to stay in the tree, with the same report as `lit` on a timeout. Which row holds it can trail
     * the light by a frame, or sit on a folder once Unviewed only drops a finished file's rows; V acts on the item under
     * review either way (ChangesSymbolTree), so the check is that the keyboard is still in the tree, ready for the next V.
     */
    const inTreeFocus = () =>
      wait(`window.focusedTreeRow()!==''`).catch(async (error: unknown) => {
        const state = await js(
          `({log:(window.__log||[]).slice(-40),focused:window.focusedTreeRow(),active:document.activeElement&&(document.activeElement.className||document.activeElement.tagName),lit:window.treeRows().filter(r=>r.lit).map(r=>r.name),rows:window.treeRows().map(r=>r.name+' '+r.decoration)})`
        ).catch(() => 'unreadable');
        throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
      });
    const nextRow = `.commit-stream-row[data-file=${JSON.stringify(TREE_SYMBOLS_NEXT_FILE)}]`;
    // The line is in the top half of the view once the jump to it has landed. An eased jump can pass the line through
    // view on its way (components/ChangesDiff.tsx), so the check waits for the landing, before and after (a jump can
    // start a frame after the key or click), and the next key acts on where the reader landed.
    const inView = async (row: string, text: string) => {
      await waitSettled(win.webContents, 'changes-jump');
      await wait(
        `(()=>{const s=document.querySelector('.commit-diff-stream').getBoundingClientRect();const line=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row)})).find(e=>e.textContent.includes(${JSON.stringify(text)}));if(!line)return false;const b=line.getBoundingClientRect();return b.top>=s.top&&b.bottom<=s.top+s.height/2})()`
      );
      await waitSettled(win.webContents, 'changes-jump');
    };
    // V on flush went on to the next unviewed item, gone, as V does (it stays the target, so n starts there); n then
    // goes to added.
    await lit('gone');
    await inView(fileRow, 'function gone()');
    await press('n');
    await lit('added');
    await inView(fileRow, 'function added()');
    // On into the next file, which opens in the tree.
    await press('n');
    await lit('start');
    await inView(nextRow, 'function start()');
    await wait(`window.treeRow('tasks.ts')?.getAttribute('aria-expanded')==='true'`);
    // Back again.
    await press('N');
    await lit('added');
    await press('n');
    await lit('start');
    await press('n');
    await lit('stop');
    // On through the rest, until a notice says nothing is left. Which items new.ts, old.ts and worker.ts have depends on their parse, so the walk
    // is followed rather than listed. Each press must move the light, or end in the notice.
    // The notice leaves after NOTICE_MS (components/PrChangesView.tsx): read from the log of notices since here, so a
    // slow step between presses cannot miss it.
    const notices = await js<number>('window.__log.length');
    const atEnd = `window.__log.slice(${notices}).some(m=>/^\\d+ toast No unviewed items after this/.test(m))`;
    const litName = () => js<string | undefined>(`window.treeRows().find(r=>r.lit)?.name`);
    // Each press must move the item under review, or end in the notice. The item, not the light: the light follows it,
    // but two items can share a light for a moment, while the next one's row is still being drawn.
    const targetNow = () => js<string>('JSON.stringify(window.__review.target()??null)');
    const walked: string[] = [];
    for (let step = 0; step < 40 && !(await js<boolean>(atEnd)); step++) {
      const before = await targetNow();
      await press('n');
      await wait(`${atEnd}||JSON.stringify(window.__review.target()??null)!==${JSON.stringify(before)}`).catch(async (error: unknown) => {
        const state = await js(
          `({walked:${JSON.stringify(walked)},log:(window.__log||[]).slice(-20),target:window.__review.target(),lit:window.treeRows().filter(r=>r.lit).map(r=>r.name),toasts:[...document.querySelectorAll('.app-toast')].map(t=>t.textContent),active:document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file,rows:window.treeRows().map(r=>r.name+' '+r.decoration)})`
        ).catch(() => 'unreadable');
        throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
      });
      if (await js<boolean>(atEnd)) break;
      // The item's row lights once it is drawn; a file without symbols lights its own row.
      const target = await js<{ key: string; id: string } | null>('window.__review.target()');
      const fileName = target ? target.key.slice(target.key.lastIndexOf('/') + 1) : '';
      await wait(target?.id === '@file' ? `window.treeRows().find(r=>r.lit)?.name===${JSON.stringify(fileName)}` : 'window.treeRows().some(r=>r.lit)');
      walked.push((await litName()) ?? '');
    }
    await wait(atEnd);
    console.log(`n walked after stop: ${walked.join(', ') || '(nothing)'}`);
    // Files without symbols are stops of their own, lit like any item.
    assert.ok(walked.includes('pnpm-lock.yaml'), `A file without symbols is a lit stop: ${walked.join(', ')}`);
    // Past the last one the reader stays where they are: nothing wraps around to the first file.
    const last = walked.at(-1) ?? 'stop';
    assert.equal((await rows()).find((r) => r.name === last)?.lit, true, 'Nothing wraps around');

    // ── Every symbol viewed, Imports too: the file is Viewed, and stays open while the reader is on it ──
    // Back in store.ts first, so its diff is on screen.
    await js("window.treeRow('added').querySelector('[data-item-section=content]').click()");
    await lit('added');
    await inView(fileRow, 'function added()');
    // V ticks and goes on to the next item, which stays in store.ts until its last one.
    // As a reader does: choose the row, see its lines, then V. V never marks lines that have not been on screen (a long
    // item pages first), and the click's jump is still on its way the moment after the click.
    const lineOf: Record<string, string> = { Imports: "import { b } from 'b';", gone: 'export function gone()' };
    for (const symbol of ['Imports', 'gone']) {
      await js(`(()=>{const r=window.treeRow(${JSON.stringify(symbol)});r.querySelector('[data-item-section=content]').click();r.focus()})()`);
      await inView(fileRow, lineOf[symbol]);
      const pressRowV = () =>
        js(`window.treeRow(${JSON.stringify(symbol)}).dispatchEvent(new KeyboardEvent('keydown',{key:'v',bubbles:true,composed:true,cancelable:true}))`);
      await pressRowV();
      // V marks only lines that have been on screen: if the jump had not brought them there yet, this V showed them
      // ("Read"), and the next one marks the item.
      await wait(`['✓','Read'].includes(window.treeRows().find(r=>r.name===${JSON.stringify(symbol)})?.decoration)`);
      if ((await rows()).find((r) => r.name === symbol)?.decoration === 'Read') await pressRowV();
      await wait(`window.treeRows().find(r=>r.name===${JSON.stringify(symbol)})?.decoration==='✓'`);
    }
    await lit('added');
    // The last one ticked in the outline, which (unlike V) does not move the reader on.
    await js(`(()=>{const o=document.querySelector(${JSON.stringify(fileRow + ' .diff-outline')});if(!o.hasAttribute('data-expanded'))o.querySelector('.diff-outline-toggle').click()})()`);
    await wait(`!!document.querySelector(${JSON.stringify(fileRow + ' input.diff-outline-tick[aria-label="Viewed function added"]')})`);
    await js(`document.querySelector(${JSON.stringify(fileRow + ' input.diff-outline-tick[aria-label="Viewed function added"]')}).click()`);
    await wait("window.treeRows().find(r=>r.name==='added')?.decoration==='✓'");
    await wait(`window.treeRows().find(r=>r.name===${JSON.stringify(name)})?.decoration==='Viewed'`);
    await wait(`document.querySelector(${JSON.stringify(fileRow + ' .changes-file-actions input[type=checkbox]')})?.checked===true`);
    console.log('Outline after every tick:', await outlineProgress());
    const bodyHidden = () => js<boolean>(`!!document.querySelector(${JSON.stringify(fileRow + ' .commit-stream-file-body')})?.hidden`);
    assert.equal(await bodyHidden(), false, 'Marked by its ticks, the file stays open while the reader is on it');
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(fileRow + ' .changes-diff')})`), true, 'Its code is still there');
    // Moving on collapses it.
    await press('n');
    await lit('start');
    // Collapsed, or no longer mounted at all (the stream keeps only rows near the view): either way, not held open.
    await wait(`(()=>{const b=document.querySelector(${JSON.stringify(fileRow + ' .commit-stream-file-body')});return !b||b.hidden})()`);

    // ── A moved function is one item, its new copy; the old copy reads Moved, goes there, and is viewed with it ──
    const sourceName = TREE_SYMBOLS_MOVE_SOURCE.slice(TREE_SYMBOLS_MOVE_SOURCE.lastIndexOf('/') + 1);
    const moveRows = () => js<{ decoration: string; level: number }[]>("window.treeRows().filter(r=>r.name==='parseHeader')");
    await js(`window.treeRow(${JSON.stringify(sourceName)}).querySelector('[data-item-section=content]').click()`);
    await wait(`window.treeRow(${JSON.stringify(sourceName)})?.getAttribute('aria-expanded')==='true'`);
    // The match lands once both files are read and fingerprinted.
    await wait("window.treeRows().some(r=>r.name==='parseHeader'&&r.decoration==='Moved')");
    console.log('Moved rows:', JSON.stringify(await moveRows()));
    // Choosing the old copy goes to the new copy.
    await js("window.deepAll('[role=treeitem]').find(e=>window.treeName(e)==='parseHeader'&&e.querySelector('[data-item-section=decoration]')?.textContent.trim()==='Moved').querySelector('[data-item-section=content]').click()");
    await wait(`document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file===${JSON.stringify(TREE_SYMBOLS_MOVE_TARGET)}`);
    // V on the new copy ticks it, and the old copy with it. Found and pressed in one step: a rebuild can redraw the row
    // between a check and a later press.
    const pressNewCopy =
      "(()=>{const e=window.deepAll('[role=treeitem]').find(e=>window.treeName(e)==='parseHeader'&&!/[Mm]oved/.test(e.querySelector('[data-item-section=decoration]')?.textContent??''));if(!e)return false;e.focus();e.dispatchEvent(new KeyboardEvent('keydown',{key:'v',bubbles:true,composed:true,cancelable:true}));return true})()";
    await wait(pressNewCopy);
    if ((await js<string | null>(`window.treeRow(${JSON.stringify(sourceName)})?.getAttribute('aria-expanded')??null`)) === 'false')
      await js(`window.treeRow(${JSON.stringify(sourceName)}).querySelector('[data-item-section=icon]').click()`);
    // V marks only lines that have been on screen: if the jump had not shown the new copy yet, that V showed it ("Read",
    // and the reader stays on it), and the next one marks it. Pressed once more at most: V on a marked row takes it back.
    const oldViewed = "window.treeRows().some(r=>r.name==='parseHeader'&&r.decoration==='✓ moved')";
    const newRead = "window.treeRows().some(r=>r.name==='parseHeader'&&r.decoration==='Read')";
    // V waits for the jump to the new copy to land before it acts, and moving on can fold the old copy's file again:
    // opened anew while waiting, so its mark shows.
    const openSource = `(()=>{const r=window.treeRow(${JSON.stringify(sourceName)});if(r&&r.getAttribute('aria-expanded')==='false')r.querySelector('[data-item-section=icon]').click();return false})()`;
    await wait(`${openSource}||${oldViewed}||${newRead}`).catch(async (error: unknown) => {
      const state = await js(
        `({log:(window.__log||[]).slice(-20),rows:window.treeRows().filter(r=>/parseHeader|source|target|zmoves/.test(r.name)).map(r=>r.name+' '+r.decoration+(r.lit?' *':'')),focused:window.focusedTreeRow(),active:document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file})`
      ).catch(() => 'unreadable');
      throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
    });
    if (await js<boolean>(newRead)) await wait(pressNewCopy);
    await wait(`${openSource}||${oldViewed}`);

    // ── V on a file without symbols marks the file, as its header's checkbox does ──
    const pressV = (row: string) =>
      js(`(()=>{const r=window.treeRow(${JSON.stringify(row)});r.querySelector('[data-item-section=content]').click();r.focus();r.dispatchEvent(new KeyboardEvent('keydown',{key:'v',bubbles:true,composed:true,cancelable:true}))})()`);
    await pressV('flow.svg');
    await wait("window.treeRows().find(r=>r.name==='flow.svg')?.decoration.startsWith('Viewed')");
    await pressV('flow.svg');
    await wait("!window.treeRows().find(r=>r.name==='flow.svg')?.decoration.startsWith('Viewed')");

    // ── Reset viewed clears every file and tick of these changes; Undo puts them back ──
    await pressV('flow.svg');
    await wait("window.treeRows().find(r=>r.name==='flow.svg')?.decoration.startsWith('Viewed')");
    await wait(`window.treeRows().find(r=>r.name===${JSON.stringify(name)})?.decoration.startsWith('Viewed')`);
    await clickButton('Reset viewed');
    await wait("!window.treeRows().find(r=>r.name==='flow.svg')?.decoration.startsWith('Viewed')");
    await wait(`!window.treeRows().find(r=>r.name===${JSON.stringify(name)})?.decoration.startsWith('Viewed')`);
    // store.ts expands again, its ticks gone: flush shows its counts.
    await wait("window.treeRows().find(r=>r.name==='flush')?.decoration==='+1−1'");
    await wait(`document.querySelector(${JSON.stringify(fileRow + ' .changes-file-actions input[type=checkbox]')})?.checked===false`);
    assert.equal(await js(`document.querySelector('button[aria-label="Reset viewed"]')?.disabled`), true, 'Nothing left to reset');
    await clickButton('Undo');
    await wait("window.treeRows().find(r=>r.name==='flow.svg')?.decoration.startsWith('Viewed')");
    await wait(`window.treeRows().find(r=>r.name===${JSON.stringify(name)})?.decoration.startsWith('Viewed')`);
    await wait("window.treeRows().find(r=>r.name==='flush')?.decoration==='✓'");

    // ── Search matches a symbol's name ──
    const search = (value: string) =>
      js(
        `(()=>{const i=document.querySelector('.changes-tree-controls input[placeholder]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}))})()`
      );
    await search('flus');
    await wait("window.treeRows().some(r=>r.name==='flush') && !window.treeRows().some(r=>r.name==='worker.ts')");
    assert.ok((await rows()).some((r) => r.name === name), 'The matching symbol keeps its file');
    await search('');
    // The tree draws only the rows near its view. With store.ts open, worker.ts sits below the fold of a window the
    // runner's screen clamps (Windows), so it is looked for through the whole list: each try that does not find it
    // scrolls the tree on by half a view, and from the end back to the top.
    const treeScroller = `(()=>{let e=window.deepAll('[role=treeitem]')[0];while(e&&!(e instanceof Element&&/(auto|scroll)/.test(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight))e=e.parentNode instanceof ShadowRoot?e.parentNode.host:e.parentElement;return e})()`;
    await waitFor(
      win.webContents,
      `document.querySelector('.changes-tree-controls input[placeholder]')?.value===''&&(window.treeRows().some(r=>r.name==='worker.ts')||(()=>{const e=${treeScroller};if(e)e.scrollTop=e.scrollTop+e.clientHeight>=e.scrollHeight-1?0:e.scrollTop+Math.max(1,e.clientHeight/2);return false})())`,
      {
        label: 'worker.ts back in the tree after clearing the search',
        dump: `(()=>{const e=${treeScroller};return {search:document.querySelector('.changes-tree-controls input[placeholder]')?.value,rows:window.treeRows().map(r=>r.name+' '+r.level+(r.expanded?' '+r.expanded:'')),scroller:e?{top:e.scrollTop,height:e.scrollHeight,client:e.clientHeight}:null,files:document.querySelectorAll('.commit-stream-row[data-file]').length,viewport:[innerWidth,innerHeight]}})()`,
      }
    );
    // Back to the top, where the next steps find store.ts and its symbols.
    await js(`(()=>{const e=${treeScroller};if(e)e.scrollTop=0})()`);

    // ── Review with V: Unviewed only and Symbols on, V ticks each item and goes on, to the end ──
    await js(`document.querySelector('button[aria-label="Reset viewed"]:not(:disabled)')?.click()`);
    await wait(`document.querySelector('button[aria-label="Reset viewed"]')?.disabled===true`);

    // ── Space peeks at a symbol: its own diff and its changed callers, without moving the review ──
    if (!(await js<boolean>("!!window.treeRow('flush')"))) await js(`window.treeRow(${JSON.stringify(name)}).querySelector('[data-item-section=icon]').click()`);
    await wait("!!window.treeRow('flush')");
    const keyIn = (key: string, extra = '') =>
      js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,composed:true,cancelable:true${extra}}))`);
    const peekOf = (symbol: string) => `!!document.querySelector('[role=dialog][aria-label="Peek: ${symbol}"]')`;
    const spaceOn = (row: string) =>
      js(`(()=>{const r=window.treeRow(${JSON.stringify(row)});r.focus();r.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true,composed:true,cancelable:true}))})()`);
    const activeBefore = await js<string>(`document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file??''`);
    await spaceOn('flush');
    await wait(peekOf('flush'));
    // Its own hunk, drawn as Changes draws it, and start, which calls it from tasks.ts.
    await wait("window.deepAll('[data-line]',document.querySelector('.symbol-peek')).some(e=>e.textContent.includes('return 2;'))");
    await wait("[...document.querySelectorAll('.symbol-peek [role=option]')].some(o=>o.textContent.includes('start'))");
    assert.equal(await js<string>(`document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file??''`), activeBefore, 'A peek moves nothing');
    // Down and Enter peek at the caller; Backspace goes back.
    await wait("!!document.activeElement?.closest('.symbol-peek')");
    await keyIn('ArrowDown');
    await keyIn('Enter');
    await wait(peekOf('start'));
    await keyIn('Backspace');
    await wait(peekOf('flush'));
    // Esc closes, and the keyboard is back on the row.
    await keyIn('Escape');
    await wait("!document.querySelector('.symbol-peek')");
    await wait("window.focusedTreeRow()==='flush'");
    // V in a peek marks it, and the review does not move on.
    await spaceOn('flush');
    await wait(peekOf('flush'));
    await wait("!!document.activeElement?.closest('.symbol-peek')");
    await keyIn('v');
    await wait("!document.querySelector('.symbol-peek')");
    await wait("window.treeRows().find(r=>r.name==='flush')?.decoration==='✓'");
    assert.equal(await js<string>(`document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file??''`), activeBefore, 'and moves nothing');
    // With Symbols on, a second row holds Auto-mark and Peek on hover. Off, a resting pointer opens no peek, and Space
    // still does. The hover peek opens on a 400 ms timer, so "no peek opened" alone would need a fixed sleep; the
    // step checks instead that the setting is saved and that the tree's hover handler reads it as off.
    const subOption = (label: string) =>
      `[...document.querySelectorAll('.changes-tree-suboptions label')].find(l=>l.textContent.trim()===${JSON.stringify(label)})?.querySelector('input')`;
    await wait(`!!${subOption('Auto-mark')}&&${subOption('Peek on hover')}?.checked===true`);
    await js(`${subOption('Peek on hover')}.click()`);
    await wait('window.electronAPI.loadPreferences().then(p=>p.peekOnHover===false)');
    await wait(`${subOption('Peek on hover')}?.checked===false&&document.querySelector('.changes-file-tree')?.dataset.peekOnHover==='false'`);
    await spaceOn('flush');
    await wait(peekOf('flush'));
    await wait("!!document.activeElement?.closest('.symbol-peek')");
    await keyIn('Escape');
    await wait("!document.querySelector('.symbol-peek')");
    await js(`${subOption('Peek on hover')}.click()`);
    await wait('window.electronAPI.loadPreferences().then(p=>p.peekOnHover!==false)');
    await wait(`document.querySelector('.changes-file-tree')?.dataset.peekOnHover==='true'`);
    // Back to nothing viewed for the walk below.
    await js(`document.querySelector('button[aria-label="Reset viewed"]:not(:disabled)')?.click()`);
    await wait(`document.querySelector('button[aria-label="Reset viewed"]')?.disabled===true`);
    await js("[...document.querySelectorAll('.changes-tree-controls label')].find(l=>l.textContent.includes('Unviewed only')).querySelector('input').click()");
    const leftNow = () => js<number>(`(()=>{const e=document.querySelector('.changes-progress-left');return e?Number(e.textContent.replace(/\\D/g,'')):0})()`);
    const activeFile = () => js<string>(`document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file??''`);
    const focusedRow = () => js<string>(`window.focusedTreeRow()`);
    const toastWith = (text: string) => `[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes(${JSON.stringify(text)}))`;
    // From store.ts's first item, chosen in the tree.
    await wait("!!window.treeRow('Imports')");
    await js("window.treeRow('Imports').querySelector('[data-item-section=content]').click()");
    await lit('Imports');
    // Its line on screen, as a reader sees it before pressing V (V never marks lines that have not been on screen).
    await inView(fileRow, "import { b } from 'b';");
    // A reader's click also puts the keyboard on the row. A script's click() does not, and the search above left the
    // find field focused: the tree rightly leaves a text field alone, so focus the row as the click would.
    await js("window.treeRow('Imports').focus()");
    // ── Enter on the item under review comments on it; ⌘↩ adds the draft and hands the keyboard back ──
    const composer = `${fileRow} .changes-comment-composer`;
    const enterOn = (row: string) =>
      js(`(()=>{const r=window.treeRow(${JSON.stringify(row)});r.focus();r.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,composed:true,cancelable:true}))})()`);
    const typeComment = (text: string) =>
      js(
        `(()=>{const t=document.querySelector(${JSON.stringify(composer + ' textarea')});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}))})()`
      );
    const submitComment = (shift: boolean) =>
      js(
        `document.querySelector(${JSON.stringify(composer + ' textarea')}).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,metaKey:true,shiftKey:${shift},bubbles:true,cancelable:true}))`
      );
    const drafts = () => js<number>(`document.querySelectorAll(${JSON.stringify(fileRow + ' .changes-pending-comment')}).length`);
    const draftsBefore = await drafts();
    await enterOn('Imports');
    await wait(`!!document.querySelector(${JSON.stringify(composer)})`).catch(async (error: unknown) => {
      const state = await js(
        `({lit:window.treeRows().filter(r=>r.lit).map(r=>r.name),focused:window.focusedTreeRow(),active:document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file,composers:[...document.querySelectorAll('.changes-comment-composer')].map(c=>c.closest('.commit-stream-row')?.dataset.file),toasts:[...document.querySelectorAll('.app-toast')].map(t=>t.textContent),activeElement:document.activeElement&&(document.activeElement.className||document.activeElement.tagName),target:window.__review.target(),pagers:window.__review.pagers(),selection:String(getSelection()),rows:window.treeRows().map(r=>r.name+' '+r.decoration)})`
      ).catch(() => 'unreadable');
      throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
    });
    // On the import the item changed, the new file's line 2, with the keyboard in the composer.
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(composer + ' label')}).textContent`), /new line 2\b/);
    await wait("document.activeElement?.tagName==='TEXTAREA'&&!!document.activeElement.closest('.changes-comment-composer')");
    await typeComment('Is this import needed?');
    await submitComment(false);
    await wait(`!document.querySelector(${JSON.stringify(composer)})`);
    await wait(`document.querySelectorAll(${JSON.stringify(fileRow + ' .changes-pending-comment')}).length===${draftsBefore + 1}`);
    await wait("window.focusedTreeRow()==='Imports'");
    assert.notEqual((await rows()).find((r) => r.name === 'Imports')?.decoration, '✓', 'A comment does not tick the item');
    // Esc cancels, and hands the keyboard back to the item's row: the next V ticks that item, not a row focused before.
    await enterOn('Imports');
    await wait(`!!document.querySelector(${JSON.stringify(composer)})`);
    await wait("document.activeElement?.tagName==='TEXTAREA'&&!!document.activeElement.closest('.changes-comment-composer')");
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
    await wait(`!document.querySelector(${JSON.stringify(composer)})`);
    await wait("window.focusedTreeRow()==='Imports'");
    // The reader closes the class and the folder above it: going on must open both again.
    const expandedOf = (row: string) => js<string | null>(`window.treeRow(${JSON.stringify(row)})?.getAttribute('aria-expanded')??null`);
    const symbolRows = ['Imports', 'Store', 'flush', 'gone', 'added'];
    const decorations = () => js<Record<string, string>>(`Object.fromEntries(window.treeRows().filter(r=>${JSON.stringify(symbolRows)}.includes(r.name)).map(r=>[r.name,r.decoration]))`);
    // Before the class and folder close: closed, their rows are not listed, and V opens them again.
    const openBefore = await decorations();
    await js("window.treeRow('Store').querySelector('[data-item-section=icon]').click()");
    await wait("window.treeRow('Store')?.getAttribute('aria-expanded')==='false'");
    await js("window.treeRow('symbols').querySelector('[data-item-section=icon]').click()");
    await wait("window.treeRow('symbols')?.getAttribute('aria-expanded')==='false'");
    // Each V ticks the item it is on, and only that (its class rolls up with it), lights the next, and puts the
    // keyboard focus on its row. Imports is the case that went wrong: landing on a top-level line, the pinned crumb
    // names a neighbour, which must not become what the next V ticks.
    const expectChanged: Record<string, string[]> = { Imports: ['Imports'], flush: ['flush', 'Store'], gone: ['gone'] };
    for (const [ticked, next] of [['Imports', 'flush'], ['flush', 'gone'], ['gone', 'added']] as const) {
      const before = ticked === 'Imports' ? openBefore : await decorations();
      await press('v');
      await lit(next);
      await wait(`window.treeRows().find(r=>r.name===${JSON.stringify(ticked)})?.decoration==='✓'`);
      if (ticked === 'Imports') {
        // flush is under the closed folder and class: both open, and flush is lit and focused.
        await wait("window.treeRow('symbols')?.getAttribute('aria-expanded')==='true'&&window.treeRow('Store')?.getAttribute('aria-expanded')==='true'");
        assert.equal(await expandedOf('Store'), 'true');
        await inTreeFocus();
      }
      const after = await decorations();
      const changed = symbolRows.filter((row) => before[row] !== after[row]).sort();
      assert.deepEqual(changed, [...expectChanged[ticked]].sort(), `V on ${ticked} ticked ${ticked} only: ${JSON.stringify({ before, after })}`);
      await inTreeFocus();
    }
    // The last of store.ts, with a comment: ⌘⇧↩ adds it and goes on as V does, into tasks.ts; store.ts, Viewed, leaves
    // the Unviewed only tree.
    await enterOn('added');
    await wait(`!!document.querySelector(${JSON.stringify(composer)})`);
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(composer + ' label')}).textContent`), /new lines \d+–\d+/, 'Over the function');
    await typeComment('Name this for what it adds.');
    await submitComment(true);
    await lit('start');
    await wait(`!window.treeRow(${JSON.stringify(name)})`);
    assert.notEqual(await focusedRow(), '', 'The keyboard stays in the tree for the next V');
    // On to the end: each V ticks one item. Files without symbols are stops of their own.
    const visited: string[] = [];
    // A function taller than the screen (report.ts's) pages first: V scrolls on, and its row reads "Reading N%", until
    // every line has been on screen; then V ticks it.
    const readingRow = () => js<string>(`window.treeRows().find(r=>r.decoration.startsWith('Read'))?.decoration??''`);
    const readings: string[] = [];
    for (let presses = 0; presses < 80 && !(await js<boolean>(toastWith('Everything viewed'))); presses++) {
      const before = await leftNow();
      const reading = await readingRow();
      await press('v');
      await wait(
        `${toastWith('Everything viewed')}||(()=>{const e=document.querySelector('.changes-progress-left');return (e?Number(e.textContent.replace(/\\D/g,'')):0)<${before}})()||((window.treeRows().find(r=>r.decoration.startsWith('Read'))?.decoration??'')!==${JSON.stringify(reading)}&&!!window.treeRows().find(r=>r.decoration.startsWith('Read')))`
      ).catch(
        async (error: unknown) => {
          const state = await js(
            `({log:(window.__log||[]).slice(-30),left:document.querySelector('.changes-progress-left')?.textContent,lit:window.treeRows().filter(r=>r.lit).map(r=>r.name),focused:window.focusedTreeRow(),active:document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file,visited:${JSON.stringify(visited)},rows:window.treeRows().map(r=>r.name+' '+r.decoration)})`
          ).catch(() => 'unreadable');
          throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
        }
      );
      const now = await readingRow();
      if (now) readings.push(now);

      visited.push(await activeFile());
    }
    console.log('V paged through:', JSON.stringify(readings));
    assert.ok(readings.length >= 1, 'The long function paged before it ticked');
    assert.ok(visited.some((file) => file === TREE_SYMBOLS_LONG_FILE), 'and V went through its file');
    console.log('V walked through:', JSON.stringify(visited));
    assert.ok(await js<boolean>(toastWith('Everything viewed')), 'V reaches the end');
    assert.ok(visited.some((file) => file.endsWith('flow.svg')), 'An image is a stop of its own');
    assert.ok(await js<boolean>(`[...document.querySelectorAll('.app-toast button')].some(b=>/^Review PR #\\d+$/.test(b.textContent.trim()))`), 'The end offers the review');
    // Shift+V takes the last V back: one item left again, and the reader is back on it.
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'V',shiftKey:true,bubbles:true,cancelable:true}))");
    await wait(`(()=>{const e=document.querySelector('.changes-progress-left');return !!e&&Number(e.textContent.replace(/\\D/g,''))===1})()`);
    await press('v');
    await wait('!document.querySelector(".changes-progress-left")');
    await js("[...document.querySelectorAll('.changes-tree-controls label')].find(l=>l.textContent.includes('Unviewed only')).querySelector('input').click()");

    // ── The setting off: the plain tree ──
    await js(chooseWorkspaceMenuItem('[aria-label="Settings"]'));
    await wait("!!document.querySelector('[role=dialog]')");
    await js(
      "[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(t=>t.textContent==='Review').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))"
    );
    await wait("!!document.querySelector('[role=switch][aria-label=\"Show changed symbols in the file tree\"]')");
    assert.equal(
      await js("document.querySelector('[role=switch][aria-label=\"Show changed symbols in the file tree\"]').getAttribute('aria-checked')"),
      'true'
    );
    await js("document.querySelector('[role=switch][aria-label=\"Show changed symbols in the file tree\"]').click()");
    await wait("window.electronAPI.loadPreferences().then(p=>p.treeSymbols===false)");
    await openChanges();
    await wait(`!!window.treeRow(${JSON.stringify(name)})`);
    assert.equal(await expandedState(), null, 'With the setting off, files have no chevron');
    assert.equal(await js("!!window.treeRow('flush')"), false, 'and no symbol rows');

    // ── Symbol links in review text (components/SymbolLink.tsx) ──
    // A fresh session with ?symbol-links: Fix reconnect's explanation and a review thread on store.ts name changed
    // symbols in inline code (tests/fixtures/workbench.tsx). `start` is changed in tasks.ts and dup.ts, so it alone stays
    // code; the qualified names link. Links appear as Changes' prefetch parses the files, so each check waits for them.
    await js('localStorage.clear();sessionStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?tree-symbols&symbol-links`);
    await waitForWorkbenchQueue(win.webContents);
    await install();
    const linkHelpers =
      "window.symbolLinks=root=>window.deepAll(root+' code').map(c=>({text:c.textContent,link:c.parentElement?.matches('.symbol-link')?c.parentElement.getAttribute('aria-label'):null,id:c.parentElement?.getAttribute('data-symbol-link')??null,kind:c.querySelector(':scope > .symbol-kind-icon')?.dataset.symbolKind??null,height:Math.round(c.getBoundingClientRect().height*10)/10}));" +
        "window.clickSymbol=(root,text)=>{const b=window.deepAll(root+' .symbol-link').find(b=>b.textContent===text);if(!b)throw Error('No link '+text);b.click()};" +
        "window.deepActiveLine=()=>{let e=document.activeElement;while(e&&e.shadowRoot&&e.shadowRoot.activeElement)e=e.shadowRoot.activeElement;return e?.closest?.('[data-line]')?.textContent??''};void 0";
    await js(linkHelpers);
    const waitLinks = (root: string, count: number) =>
      wait(`window.symbolLinks(${JSON.stringify(root)}).filter(c=>c.link).length===${count}`).catch(async (error: unknown) => {
        const state = await js(`({links:window.symbolLinks(${JSON.stringify(root)}),target:window.__review.target(),scopes:window.__review.symbolLinks()})`).catch(() => 'unreadable');
        throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
      });
    const target = () => js<{ key?: string; id?: string } | undefined>('window.__review.target()');
    const waitStepLayout = (expression: string, describe: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(await js(describe).catch(() => 'unreadable'))}`);
      });
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Open PR')");
    await clickButton('Open PR');
    await wait("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Changes')");
    await clickButton('Changes');
    await wait(`!!window.treeRow(${JSON.stringify(name)})`);
    await js(`window.treeRow(${JSON.stringify(name)}).querySelector('[data-item-section=content]').click()`);
    // The review thread on store.ts: five names link, the ambiguous `start` does not.
    const comment = '.pr-changes .github-comment-body';
    await waitLinks(comment, 5);
    const commentCodes = await js<{ text: string; link: string | null; id: string | null; kind: string | null }[]>(`window.symbolLinks(${JSON.stringify(comment)})`);
    console.log('Comment symbol links:', JSON.stringify(commentCodes));
    assert.equal(commentCodes.find((c) => c.text === 'start')?.link, null, 'An ambiguous name stays code');
    assert.equal(commentCodes.find((c) => c.text === 'flush()')?.link, `Go to function flush in ${TREE_SYMBOLS_FILE}`, 'Call parentheses are dropped; the link names its kind and file');
    assert.equal(commentCodes.find((c) => c.text === 'tasks.ts:start')?.link, `Go to function start in ${TREE_SYMBOLS_NEXT_FILE}`, 'A qualified name links');
    // Each link's code starts with its kind's glyph, the tree's (components/SymbolLink.tsx); the ambiguous name has none.
    assert.equal(commentCodes.find((c) => c.text === 'flush()')?.kind, 'method', 'A method shows its glyph');
    assert.equal(commentCodes.find((c) => c.text === 'tasks.ts:start')?.kind, 'function', 'A function shows its glyph');
    assert.equal(commentCodes.find((c) => c.text === 'start')?.kind, null, 'Plain code has no glyph');
    // The glyph has no text and is hidden from assistive tech. (Its size is checked below, in the explanation's prose,
    // which is on screen: the thread may be laid out off screen here, every chip 0 px tall.)
    assert.deepEqual(
      await js(`(()=>{const i=window.deepAll(${JSON.stringify(`${comment} .symbol-kind-icon`)})[0];return {select:getComputedStyle(i).userSelect,hidden:i.getAttribute('aria-hidden'),text:i.textContent}})()`),
      { select: 'none', hidden: 'true', text: '' }
    );
    // A comment's link goes to the symbol in Changes, as its tree row does.
    await js(`window.clickSymbol(${JSON.stringify(comment)},'tasks.ts:start')`);
    await wait(`window.__review.target()?.id==='function:start'&&window.__review.target()?.key===${JSON.stringify(TREE_SYMBOLS_NEXT_FILE)}`).catch(async (error: unknown) => {
      // What the link went to, where Changes is, and whether tasks.ts's rows were known.
      const state = await js(
        `({target:window.__review.target(),active:document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file??null,tab:[...document.querySelectorAll('[role=tab][aria-selected=true]')].map(t=>t.textContent.trim()),startRow:!!window.treeRow('start')})`
      ).catch(() => 'unreadable');
      throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
    });

    // The explanation's text: the same links, with Changes now hidden in its tab (its effects cleaned up): what it
    // published stays for the PR view. `added` is in the one section, so it goes there; `flush()` is not, so it opens
    // Changes.
    await clickButton('Explanation');
    const prose = '.slide-prose';
    await waitLinks(prose, 5);
    const proseCodes = await js<{ text: string; link: string | null; kind: string | null }[]>(`window.symbolLinks(${JSON.stringify(prose)})`);
    assert.equal(proseCodes.find((c) => c.text === 'start')?.link, null, 'An ambiguous name stays code in the explanation too');
    assert.equal(proseCodes.find((c) => c.text === 'start')?.kind, null, 'and shows no glyph');
    assert.equal(proseCodes.find((c) => c.text === 'added')?.kind, 'function', "The explanation's links show their glyph too");
    // Another app tab hides this PR view in its <Activity>, and its effects clean up; back on it, the links come back,
    // though Changes is still hidden in its own tab and publishes nothing.
    const tabs = await js<number>('document.querySelectorAll(".workspace-tab").length');
    const own = await js<number>(`[...document.querySelectorAll('.workspace-tab-select')].findIndex(t=>t.getAttribute('aria-selected')==='true')`);
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'t',metaKey:true,bubbles:true}))");
    await wait(`document.querySelectorAll('.workspace-tab').length===${tabs + 1}`);
    await js(`document.querySelectorAll('.workspace-tab-select')[${own}].click()`);
    await wait(`document.querySelectorAll('.workspace-tab-select')[${own}].getAttribute('aria-selected')==='true'&&!!document.querySelector('.slide-prose')?.checkVisibility()`);
    await waitLinks(prose, 5);
    // On screen, the glyph sizes like the code's text: it has a width, and a linked chip is as tall as a plain one.
    // Waited for as a condition: the prose lays out once its tab shows.
    await waitStepLayout(
      `(()=>{const c=window.symbolLinks(${JSON.stringify(prose)});const i=window.deepAll(${JSON.stringify(`${prose} .symbol-kind-icon`)})[0];return !!i&&i.getBoundingClientRect().width>0&&c.length>0&&c[0].height>0&&new Set(c.map(x=>x.height)).size===1})()`,
      `({codes:window.symbolLinks(${JSON.stringify(prose)}),icon:window.deepAll(${JSON.stringify(`${prose} .symbol-kind-icon`)}).map(i=>i.getBoundingClientRect().width)})`
    );
    await js(`window.clickSymbol(${JSON.stringify(prose)},'added')`);
    await wait("window.deepActiveLine().includes('export function added()')").catch(async (error: unknown) => {
      const state = await js('({line:window.deepActiveLine(),route:window.__review.symbolRoute()})').catch(() => 'unreadable');
      throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(state)}`);
    });
    // The review target is not a signal here: leaving Changes for another tab ends it. The routing decision and the
    // explanation still showing are.
    assert.deepEqual(await js('window.__review.symbolRoute()?.to'), 'section', 'A symbol its section shows stays in the explanation');
    assert.equal(await js("!!document.querySelector('.slide-prose')?.checkVisibility()"), true, 'The explanation still shows');
    await js(`window.clickSymbol(${JSON.stringify(prose)},'flush()')`);
    await wait(`window.__review.target()?.id==='class:Store>method:flush'&&document.querySelector(${JSON.stringify(fileRow)})?.dataset.active==='true'`);
    assert.equal((await target())?.key, TREE_SYMBOLS_FILE, 'flush() opens store.ts in Changes');

    // ── ⌘-click a name in a diff (components/DiffSymbolLinks.tsx) ──
    // Events go to the row at the name's own point, with ⌘ (metaKey: the fixture's platform is macOS). The jump hit-tests
    // synchronously, so each hover's answer is there when the dispatch returns; a hover first waits for the name to be on
    // screen at that point, so "nothing underlined" is never read off a row that is not there yet.
    const diffHelpers =
      "window.diffWord=(root,text,word)=>{const scope=document.querySelector(root);if(!scope)return null;const line=window.deepAll('[data-code] [data-line]',scope).find(e=>e.textContent.includes(text));if(!line)return null;const at=line.textContent.indexOf(text)+text.indexOf(word);const w=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);let seen=0;for(let n=w.nextNode();n;n=w.nextNode()){const l=n.textContent.length;if(at>=seen&&at+word.length<=seen+l){const range=document.createRange();range.setStart(n,at-seen);range.setEnd(n,at-seen+word.length);const r=range.getBoundingClientRect();return{line,range,x:r.left+r.width/2,y:r.top+r.height/2}}seen+=l}return null};" +
        "window.diffAt=(root,text,word)=>{let p=window.diffWord(root,text,word);if(!p)return {state:'missing'};p.line.scrollIntoView({block:'center',behavior:'instant'});p=window.diffWord(root,text,word);const hit=p.line.getRootNode().elementFromPoint?.(p.x,p.y);return hit&&p.line.contains(hit)?{state:'ready',p}:{state:'hidden'}};" +
        "window.diffHover=(root,text,word,meta=true)=>{const at=window.diffAt(root,text,word);if(at.state!=='ready')return at.state;const p=at.p;p.line.dispatchEvent(new PointerEvent('pointermove',{clientX:p.x,clientY:p.y,metaKey:meta,bubbles:true,composed:true}));const h=CSS.highlights.get('gnosis-symbol-link');const host=p.line.getRootNode().host;return h&&h.size?'underlined '+[...h][0].toString()+' '+host.getAttribute('data-symbol-link-hover'):'none'};" +
        "window.diffClick=(root,text,word)=>{const at=window.diffAt(root,text,word);if(at.state!=='ready')return at.state;const p=at.p;for(const type of ['pointerdown','mousedown','pointerup','mouseup','click']){const C=type.startsWith('pointer')?PointerEvent:MouseEvent;p.line.dispatchEvent(new C(type,{clientX:p.x,clientY:p.y,metaKey:true,button:0,bubbles:true,composed:true,cancelable:true}))}return 'clicked'};" +
        "window.diffSelect=(root,text,word)=>{const at=window.diffAt(root,text,word);if(at.state!=='ready')return at.state;const s=getSelection();s.removeAllRanges();s.addRange(at.p.range);document.dispatchEvent(new Event('selectionchange'));return 'selected'};" +
        "window.diffNamesIn=(name,root)=>{const h=CSS.highlights.get(name),s=document.querySelector(root);return h&&s?[...h].filter(r=>s.contains(r.startContainer.getRootNode().host)).map(r=>r.toString()+(r.startContainer.parentElement.closest('[data-deletions]')?'@old':'@new')):[]};" +
        "window.diffNames=name=>{const h=CSS.highlights.get(name);return h?[...h].map(r=>r.toString()).sort():[]};" +
        "window.symbolKey=(type,key)=>window.dispatchEvent(new KeyboardEvent(type,{key,bubbles:true}));void 0";
    await js(diffHelpers);
    const call = 'new Store().flush()';
    // What the uses wait saw (lib/symbol-uses.ts, components/DiffSymbolLinks.tsx `window.__symbolUses`): the name under
    // the pointer, the tint, every search's rows and names, and whether the window paints frames and has focus.
    const USES_STATE = `({uses:window.diffNames('gnosis-symbol-uses'),count:document.documentElement.dataset.symbolUses??null,search:window.__symbolUses??null,hint:window.diffNames('gnosis-symbol-link-hint'),strong:window.diffNames('gnosis-symbol-link'),hovered:(()=>{const h=CSS.highlights.get('gnosis-symbol-link-hint')??CSS.highlights.get('gnosis-symbol-link');const r=h&&[...h][0];if(!r)return null;const b=r.getBoundingClientRect();return {text:r.toString(),top:Math.round(b.top),left:Math.round(b.left)}})(),lines:window.deepAll('[data-code] [data-line]').length,hosts:[...document.querySelectorAll('diffs-container')].map(h=>{const b=h.getBoundingClientRect();return [Math.round(b.top),Math.round(b.bottom),h.shadowRoot?.querySelectorAll('[data-line]').length??0]}),inner:[innerWidth,innerHeight],dpr:devicePixelRatio,focus:document.hasFocus(),visibility:document.visibilityState})`;
    const USES_FLUSH = `(()=>{const n=window.diffNames('gnosis-symbol-uses');return n.length>0&&n.every(x=>x==='flush')&&document.documentElement.dataset.symbolUses===String(n.length)})()`;
    const tasksRow = `.commit-stream-row[data-file=${JSON.stringify(TREE_SYMBOLS_NEXT_FILE)}]`;
    const diffArgs = (root: string, text: string, word: string) => [root, text, word].map((a) => JSON.stringify(a)).join(',');
    /** `flush` hovered where it is now, without ⌘, and its uses tinted. */
    const usesOf = (root: string) => `(window.diffHover(${diffArgs(root, call, 'flush')},false),${USES_FLUSH})`;
    const hover = (root: string, text: string, word: string, meta = true) =>
      js<string>(`window.diffHover(${diffArgs(root, text, word)},${meta})`);
    const waitStep = (expression: string, describe: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw new Error(`${(error as Error).message}\nState: ${JSON.stringify(await js(describe).catch(() => 'unreadable'))}`);
      });
    /** Waits for the name to be on screen at its point, then hovers it once and says what is underlined. */
    const hoverReady = async (root: string, text: string, word: string, meta = true) => {
      await waitStep(`window.diffAt(${diffArgs(root, text, word)}).state==='ready'`, `window.diffAt(${diffArgs(root, text, word)}).state`);
      return hover(root, text, word, meta);
    };
    // Back on start in tasks.ts by the review thread's link, store.ts opened first so its thread shows.
    const startInTasks = async () => {
      await js(`window.treeRow(${JSON.stringify(name)}).querySelector('[data-item-section=content]').click()`);
      await waitLinks(comment, 5);
      await js(`window.clickSymbol(${JSON.stringify(comment)},'tasks.ts:start')`);
      await wait(`window.__review.target()?.id==='function:start'&&window.__review.target()?.key===${JSON.stringify(TREE_SYMBOLS_NEXT_FILE)}`);
    };
    const atFlush = `window.__review.target()?.id==='class:Store>method:flush'&&window.__review.target()?.key===${JSON.stringify(TREE_SYMBOLS_FILE)}&&document.querySelector(${JSON.stringify(fileRow)})?.dataset.active==='true'`;
    const goToFlush = async (root: string) => {
      await waitStep(`window.diffSelect(${diffArgs(root, call, 'flush')})==='selected'`, `window.diffAt(${diffArgs(root, call, 'flush')}).state`);
      await wait("document.querySelector('.review-selection-actions [data-symbol-go]')?.textContent.trim()==='Go to flush'");
      await js("document.querySelector('.review-selection-actions [data-symbol-go]').click()");
      await waitStep(atFlush, 'window.__review.target()');
    };

    // Changes: tasks.ts's `start` calls `flush`, changed once in the PR: ⌘ over it underlines it.
    await startInTasks();
    await waitStep(`window.diffHover(${diffArgs(tasksRow, call, 'flush')})==='underlined flush flush'`, `window.diffHover(${diffArgs(tasksRow, call, 'flush')})`);
    assert.equal(await hover(tasksRow, call, 'Store'), 'none', 'An unchanged class is not underlined');
    assert.equal(await hover(tasksRow, call, 'flush', false), 'none', 'Without ⌘ nothing is underlined');
    assert.equal(await hoverReady(tasksRow, 'export function start()', 'start'), 'none', 'A name at its own definition is no link to itself');
    // Without ⌘ a linking name under the pointer has a dotted underline, saying ⌘-click goes there.
    assert.equal(await hover(tasksRow, call, 'flush', false), 'none');
    // The hover above scrolled the line into view; the scroll's follow-up frame can repaint the hover after this read,
    // so wait for the dotted underline rather than reading it at once (one Windows run read [] here).
    await waitStep(
      `JSON.stringify(window.diffNames("gnosis-symbol-link-hint"))==='["flush"]'`,
      `({hint:window.diffNames("gnosis-symbol-link-hint"),strong:window.diffNames("gnosis-symbol-link"),at:window.diffAt(${diffArgs(tasksRow, call, 'flush')}).state})`
    );
    // The name under the pointer tints its uses in the file's rows on screen (lib/symbol-uses.ts): only `flush`. The tint
    // is the hover's: content that moves the name from under a still pointer ends both, as it ends the underline. So
    // each look hovers the name again where it is now, as a reader's pointer on it would be.
    await waitStep(usesOf(tasksRow), USES_STATE);
    // A name that goes nowhere has none.
    assert.equal(await hover(tasksRow, call, 'Store', false), 'none');
    await wait("!CSS.highlights.has('gnosis-symbol-uses')");
    // ⌘ held on its own: every linking name in the rows on screen underlines, and so does every link in review text.
    await js("window.symbolKey('keydown','Meta')");
    await waitStep(
      "window.diffNames('gnosis-symbol-link-all').includes('flush')&&document.documentElement.hasAttribute('data-symbol-links-reveal')",
      "({names:window.diffNames('gnosis-symbol-link-all'),reveal:document.documentElement.hasAttribute('data-symbol-links-reveal')})"
    );
    const revealedNames = await js<string[]>("window.diffNames('gnosis-symbol-link-all')");
    assert.ok(!revealedNames.includes('Store') && !revealedNames.includes('start'), `Only names that go somewhere: ${revealedNames.join(', ')}`);
    // A link in the review thread underlines: its code's underline is no longer transparent.
    await wait(`(()=>{const c=window.deepAll(${JSON.stringify(`${comment} .symbol-link > code`)})[0];return !!c&&!['rgba(0, 0, 0, 0)','transparent'].includes(getComputedStyle(c).textDecorationColor)})()`);
    // A shortcut pressed with ⌘ ends it, as releasing ⌘ does.
    await js("window.symbolKey('keydown','k')");
    await wait("!CSS.highlights.has('gnosis-symbol-link-all')&&!document.documentElement.hasAttribute('data-symbol-links-reveal')");
    await js("window.symbolKey('keydown','Meta')");
    await wait("window.diffNames('gnosis-symbol-link-all').includes('flush')");
    await js("window.symbolKey('keyup','Meta')");
    await wait("!CSS.highlights.has('gnosis-symbol-link-all')&&!document.documentElement.hasAttribute('data-symbol-links-reveal')");
    // `tall` is defined only in src/zlinks/tall.ts, which nothing has opened: every file's patch says what it changes,
    // so it links all the same, and ⌘-click opens that file at the definition.
    const tallFile = `.commit-stream-row[data-file=${JSON.stringify(SYMBOL_LINKS_TALL_FILE)}]`;
    assert.notEqual(await js(`document.querySelector(${JSON.stringify(tallFile)})?.dataset.active`), 'true', 'tall.ts is not open');
    await waitStep(`window.diffHover(${diffArgs(tasksRow, 'flush() + tall()', 'tall')})==='underlined tall tall'`, `window.diffHover(${diffArgs(tasksRow, 'flush() + tall()', 'tall')})`);
    // Diagnostics for a CI-only flake (PR #693's run): the jump target was set, but tall.ts's row was not even rendered
    // and the breadcrumb named assets/flow.svg, the stream's first file. From the click on, every scroll of the stream
    // and every change of its active row is noted, with tall.ts's row and the review target then: the dump says what
    // scrolled the stream away. Event-driven, read only when the wait times out.
    await js(`(()=>{window.__tallTrace?.stop();const from=Math.round(performance.now());const events=[];
      const s=document.querySelector('.commit-diff-stream');
      const note=(why)=>{if(events.length>=150)return;const r=document.querySelector(${JSON.stringify(tallFile)});const st=s.getBoundingClientRect().top;const t=window.__review.target();
        events.push([Math.round(performance.now())-from,why,Math.round(s.scrollTop),document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file??null,r?[Math.round(r.getBoundingClientRect().top-st),Math.round(r.getBoundingClientRect().height)]:null,t?t.key+'#'+t.id:null,window.__gnosisSettled?.settled('changes-jump')??null,window.__gnosisSettled?.settled('diff-stream-hold')??null])};
      const scrolled=()=>note('scroll');s.addEventListener('scroll',scrolled,{passive:true});
      const rows=new MutationObserver((ms)=>{if(ms.some(m=>m.type==='attributes'?m.target.dataset?.active==='true':m.target.classList?.contains('commit-stream-content')))note('rows')});
      rows.observe(s,{subtree:true,attributes:true,attributeFilter:['data-active'],childList:true});
      window.__tallTrace={from,events,stop:()=>{s.removeEventListener('scroll',scrolled);rows.disconnect()}};note('start')})()`);
    assert.equal(await js(`window.diffClick(${diffArgs(tasksRow, 'flush() + tall()', 'tall')})`), 'clicked');
    await waitStep(
      `document.querySelector(${JSON.stringify(tallFile)})?.dataset.active==='true'&&(()=>{const s=document.querySelector('.commit-diff-stream').getBoundingClientRect();const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(tallFile)})).find(e=>e.textContent.includes('export function tall()'));if(!l)return false;const b=l.getBoundingClientRect();return b.top>=s.top&&b.bottom<=s.bottom})()`,
      `(()=>{const r=window.__gnosisSettled;const keys=['changes-jump','diff-stream-hold','diff-stream','diff-stream-anchor','diff-heights','pinned-headers'];
        const s=document.querySelector('.commit-diff-stream');const st=s?.getBoundingClientRect().top??0;const row=document.querySelector(${JSON.stringify(tallFile)});
        const line=row?window.deepAll('[data-line]',row).find(e=>e.textContent.includes('export function tall()')):undefined;const t=window.__tallTrace;t?.stop();
        return {active:row?.dataset.active??'no row',target:window.__review.target(),activeRow:document.querySelector('.commit-stream-row[data-active="true"]')?.dataset.file??null,
          rendered:[...document.querySelectorAll('.commit-stream-row')].map(e=>e.dataset.file),
          stream:s?{top:Math.round(s.scrollTop),height:Math.round(s.scrollHeight),client:Math.round(s.clientHeight)}:null,
          row:row?{top:Math.round(row.getBoundingClientRect().top-st),height:Math.round(row.getBoundingClientRect().height)}:null,
          line:line?{top:Math.round(line.getBoundingClientRect().top-st),here:line.hasAttribute('data-here')}:null,
          settled:Object.fromEntries(keys.map(k=>[k,r?.settled(k)??null])),recent:Object.fromEntries(keys.map(k=>[k,(r?.states?.get(k)?.recent??[]).map(e=>[e.at-(t?.from??0),e.value])])),
          notes:(r?.log??[]).filter(e=>e.at>=(t?.from??0)).map(e=>[e.at-(t?.from??0),e.kind,e.where,e.scrollTop,e.shift??null,e.detail??null]),
          trace:t?.events??null}})()`
    );
    await js('window.__tallTrace?.stop()');
    // ⌘-click goes to flush in store.ts, as its tree row does.
    assert.equal(await js(`window.diffClick(${diffArgs(tasksRow, call, 'flush')})`), 'clicked');
    await waitStep(atFlush, 'window.__review.target()');
    // The selection actions offer the same jump, for the keyboard, when the selection is exactly the name.
    await startInTasks();
    await goToFlush(tasksRow);
    // dup.ts's `runner.start()` names a function as a member, so it is not underlined; nor is its local `added`, which
    // would otherwise go to store.ts's `added`, the PR's one function of that name.
    const dupRow = `.commit-stream-row[data-file=${JSON.stringify(SYMBOL_LINKS_DUP_FILE)}]`;
    await js("window.treeRow('dup.ts').querySelector('[data-item-section=content]').click()");
    assert.equal(await hoverReady(dupRow, 'runner.start()', 'start'), 'none', 'A function called as a member is not underlined');
    assert.equal(await hoverReady(dupRow, 'return added', 'added'), 'none', 'A local that shadows a changed function is not underlined');
    // Split view, a hunk taller than the screen: ⌘ held underlines `flush` near the top of the new column, though the
    // old column, listed first, runs past the bottom.
    const tallRow = `.commit-stream-row[data-file=${JSON.stringify(SYMBOL_LINKS_TALL_FILE)}]`;
    await js("document.querySelector('.commit-diff-stream').dispatchEvent(new KeyboardEvent('keydown',{key:'s',bubbles:true,cancelable:true,composed:true}))");
    await js("window.treeRow('tall.ts').querySelector('[data-item-section=content]').click()");
    await waitStep(`window.deepAll('[data-code][data-deletions]',document.querySelector(${JSON.stringify(tallRow)})).length>0`, 'document.querySelector(".commit-diff-stream")?.className');
    await hoverReady(tallRow, call, 'flush');
    await js("window.symbolKey('keydown','Meta')");
    await waitStep(`window.diffNamesIn('gnosis-symbol-link-all',${JSON.stringify(tallRow)}).includes('flush@new')`, `window.diffNamesIn('gnosis-symbol-link-all',${JSON.stringify(tallRow)})`);
    await js("window.symbolKey('keyup','Meta')");
    await wait("!CSS.highlights.has('gnosis-symbol-link-all')");
    await js("document.querySelector('.commit-diff-stream').dispatchEvent(new KeyboardEvent('keydown',{key:'u',bubbles:true,cancelable:true,composed:true}))");
    await wait(`window.deepAll('[data-code][data-deletions]',document.querySelector(${JSON.stringify(tallRow)})).length===0`);

    // The Explanation's diff: its section shows tasks.ts's `start` too. The same underline, and flush, which no section
    // shows, opens Changes.
    await startInTasks();
    await clickButton('Explanation');
    const code = '.review-code';
    await waitStep(`window.diffHover(${diffArgs(code, call, 'flush')})==='underlined flush flush'`, `window.diffHover(${diffArgs(code, call, 'flush')})`);
    // Its uses in the section's code are tinted, as in Changes (diff parity).
    await waitStep(usesOf(code), USES_STATE);
    assert.equal(await hover(code, call, 'Store'), 'none', 'An unchanged class is not underlined in the explanation either');
    await wait("!CSS.highlights.has('gnosis-symbol-uses')");
    assert.equal(await hoverReady(code, 'export function start()', 'start'), 'none', 'Nor a name at its own definition');
    await js("window.symbolKey('keydown','Meta')");
    await waitStep("window.diffNames('gnosis-symbol-link-all').includes('flush')", "window.diffNames('gnosis-symbol-link-all')");
    await js("window.symbolKey('keyup','Meta')");
    await wait("!CSS.highlights.has('gnosis-symbol-link-all')");
    assert.equal(await js(`window.diffClick(${diffArgs(code, call, 'flush')})`), 'clicked');
    await waitStep(atFlush, 'window.__review.target()');
    await startInTasks();
    await clickButton('Explanation');
    await goToFlush(code);

    // Straight to the Explanation, Changes never opened: links come from every file's patch, not from Changes, so the
    // explanation's names link and ⌘ held underlines the section diff's `flush` all the same.
    await js('localStorage.clear();sessionStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?tree-symbols&symbol-links`);
    await waitForWorkbenchQueue(win.webContents);
    await install();
    await js(linkHelpers);
    await js(diffHelpers);
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Open PR')");
    await clickButton('Open PR');
    await wait("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Explanation')");
    await clickButton('Explanation');
    await waitLinks(prose, 5);
    assert.equal(await js('!!document.querySelector(".pr-changes")'), false, 'Changes was never opened');
    await hoverReady(code, call, 'flush');
    await js("window.symbolKey('keydown','Meta')");
    // `tall()` is a bare name: what tasks.ts defines and binds comes from the section diff's own parse of it.
    await waitStep(
      "window.diffNames('gnosis-symbol-link-all').includes('flush')&&window.diffNames('gnosis-symbol-link-all').includes('tall')",
      "window.diffNames('gnosis-symbol-link-all')"
    );
    await js("window.symbolKey('keyup','Meta')");
    await wait("!CSS.highlights.has('gnosis-symbol-link-all')");
    await waitStep(`window.diffHover(${diffArgs(code, 'flush() + tall()', 'tall')})==='underlined tall tall'`, `window.diffHover(${diffArgs(code, 'flush() + tall()', 'tall')})`);

    assert.equal(errors.filter((e) => !/favicon/.test(e)).length, 0, errors.join('\n'));
    console.log('Tree symbols checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
