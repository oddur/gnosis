import { clickControl } from './workbench-controls';
import { aimDiffLine, loadWorkbenchPage, screenshotsEnabled, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';

/**
 * Quiet changes (#396): formatting-only and comment-only changes, from both sides' syntax trees, collapse to a bar
 * that shows them. `?noise-filter` (tests/fixtures/noise-filter.ts) has a file of formatting only, one of comments
 * only, one that mixes them with code, a Python file whose re-indented line leaves a loop, and a YAML file whose key
 * leaves its mapping.
 *
 * - The noise switches live in Diff appearance and the Hidden list: spaces, line breaks and formatting hidden, comments
 *   and imports shown, moved code dimmed and nothing set aside by default; each says how many lines it would hide in this
 *   PR, has an info button, is saved by its setting key and survives a reload.
 * - The Hidden list in the toolbar says how many changed lines the reviewer reads, lists each hidden piece by switch, and
 *   its Show goes to the piece and opens it. Each file has its own Hidden list under its last hunk, the same in an
 *   Explanation topic.
 * - Lockfiles and generated files on: the lockfile moves to a folder at the end of the list, collapsed, tagged.
 * - A hunk whose every change is hidden is one bar under its header ("Quote style only · Show N lines"); its header
 *   keeps its counts. Show puts the hunk back.
 * - A file whose every change is hidden is one bar under its header, which says "Spaces and line breaks"; the file tree marks
 *   it in words, and the progress counts it among the files left, quietly.
 * - A hunk that changes code and reformats a line beside it stays, its quiet line dimmed.
 * - Python and YAML indentation that changes structure is never hidden.
 * - An Explanation topic of the same file shows the same bars.
 * - Imports are shown by default. On, a hunk that only adds a name from a module the file already imports is a bar
 *   ("Imports only"); an import of a package the file never imported always shows.
 * - Sorted imports are on by default: Go imports in another order are one bar, and the code change beside them shows.
 * - Dependency bumps are on by default: a lockfile has a one-line summary above its diff, and its lines fold under it. A
 *   new package or a new host is a chip that goes to its line, and that line never folds. The Hidden list lists the
 *   folded lockfile once. The set-aside folder says what it holds. An Explanation topic shows the same summary.
 * - The noise level slider sits above the switches: Standard by default. Home, End and the arrows move it and set the
 *   switches; None hides nothing, Max turns every switch on; a stop's label sets it too. One switch off a level reads as
 *   Custom, and the next move sets a level again.
 * - `?syntax-large`: comparisons run below breadcrumbs, and the numbers are printed.
 *
 * With GNOSIS_NOISE_SHOTS=1 it prints `NOISESHOT <name> <base64 PNG>` lines, light and dark.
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
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wait = async (expression: string, tries = 300) => {
    for (let i = 0; i < tries; i++) {
      if (await js(expression)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(40);
    }
    throw Error(`Timed out: ${expression}\n${errors.join('\n')}`);
  };
  // Clicks the visible button with this text or label, once it shows.
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()===${JSON.stringify(label)}||e.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(`!!${find}`);
    await js(`(()=>{const e=${find};e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`);
  };
  // Settled signals (lib/test-settled.ts): Changes' stream is still with its rows drawn at their measured heights, and
  // each diff has read its pinned headers for where the view is now. An Explanation topic has no stream.
  const settle = async (stream = true) => {
    if (stream) await waitSettled(win.webContents, 'diff-stream');
    await waitSettled(win.webContents, 'pinned-headers');
  };
  // A file chosen in the tree is scrolled to and then held in place a while (components/CommitDiffStream.tsx,
  // lib/jump-retry.ts). Once the jump has put the file where it was asked, a wheel event ends the hold, as the reader's
  // own scrolling does, so a scroll of the check's own is not put back.
  const released = async () => {
    await waitSettled(win.webContents, 'diff-stream-hold');
    await js(`document.querySelector('.commit-diff-stream')?.dispatchEvent(new WheelEvent('wheel',{bubbles:true}));void 0`);
  };
  // Input sent, and handled: input and scripts reach the page on separate channels, and input can come later on a busy
  // runner, so a check made after input waits for the page to have handled it.
  let sent = 0;
  const handled = () => wait(`window.__inputs>=${sent}`);
  const countInputs = () => js(`if(window.__inputs===undefined){window.__inputs=0;addEventListener('keyup',()=>window.__inputs++,true);addEventListener('mouseup',()=>window.__inputs++,true)}void 0`);
  const typeKey = async (keyCode: string, char: string) => {
    await countInputs();
    sent = (await js<number>('window.__inputs')) + 1;
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    win.webContents.sendInputEvent({ type: 'char', keyCode: char });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await handled();
  };
  // GNOSIS_NOISE_SHOTS prints the PNGs; GNOSIS_SCREENSHOT_DIR (the Suite workflow's screenshots) writes them there.
  const shots = !!process.env.GNOSIS_NOISE_SHOTS || screenshotsEnabled();
  const shotDir = process.env.GNOSIS_SCREENSHOT_DIR;
  const capture = async (name: string, rect: string) => {
    if (!shots) return;
    for (const dark of [false, true]) {
      await js(`document.documentElement.classList.toggle('dark',${dark})`);
      await wait(`document.documentElement.classList.contains('dark')===${dark}&&document.fonts.status==='loaded'`);
      const r = await js<{ x: number; y: number; width: number; height: number }>(rect);
      const png = (await win.webContents.capturePage(r)).toPNG();
      if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        writeFileSync(join(shotDir, `noise-${name}-${dark ? 'dark' : 'light'}.png`), png);
      }
      if (process.env.GNOSIS_NOISE_SHOTS) console.log(`NOISESHOT ${name}-${dark ? 'dark' : 'light'} ${png.toString('base64')}`);
    }
    await js(`document.documentElement.classList.toggle('dark',false)`);
  };
  /** An element's box, padded and kept inside the window. */
  const box = (selector: string, pad = 8, extra = 0) =>
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});const b=e.getBoundingClientRect();
      const x=Math.max(0,Math.round(b.left-${pad})),y=Math.max(0,Math.round(b.top-${pad}));return {x,y,width:Math.min(innerWidth-x,Math.round(b.width+2*${pad})),height:Math.min(innerHeight-y,Math.round(b.height+2*${pad}+${extra}))}})()`;
  const row = (path: string) => `.commit-stream-row[data-file=${JSON.stringify(path)}]`;
  /** Scrolls the Changes stream so `selector` sits `offset` px below its top. */
  const scrollTo = async (selector: string, offset = 80) => {
    await released();
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});s.scrollTop+=e.getBoundingClientRect().top-s.getBoundingClientRect().top-${offset}})()`);
    await settle();
  };
  const openChanges = async (query: string) => {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?${query}`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await clickControl(win.webContents, 'openPr');
    await clickControl(win.webContents, 'changes');
  };
  /** Opens a file of the stream from the tree and waits until it has rendered its diff. */
  const openFile = async (path: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    await wait(`window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')===${JSON.stringify(name)})`);
    await js(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)}).click()`);
    await wait(`!!document.querySelector(${JSON.stringify(row(path) + ' .changes-diff')})`, 500);
  };
  /** Every switch in the open Diff appearance menu, by id. */
  const toggles = () =>
    js<Record<string, boolean>>(`Object.fromEntries([...document.querySelectorAll('[role=dialog][aria-label="Diff appearance"] [data-noise-switch]')].map(e=>[e.dataset.noiseSwitch,e.checked]))`);
  const KEYS: Record<string, string> = {
    whitespace: 'diff.hide.whitespace',
    'line-breaks': 'diff.hide.line-breaks',
    quotes: 'diff.hide.quotes',
    commas: 'diff.hide.trailing-commas',
    semicolons: 'diff.hide.semicolons',
    comments: 'diff.hide.comments',
    imports: 'diff.hide.imports',
    reorder: 'diff.hide.import-reorder',
    'import-order': 'diff.hide.import-order',
    renames: 'diff.hide.renames',
    dependencies: 'diff.hide.dependency-bumps',
    moves: 'diff.hide.moved',
    generated: 'diff.hide.generated',
  };
  /** A saved switch, by its setting key, as Gnosis reads it back. */
  const saved = (id: string) => `p.diffAppearance?.hide?.[${JSON.stringify(KEYS[id])}]`;
  // Diff appearance, open: its popover is open, not closing. A popover closing (Radix keeps it, data-state=closed, until
  // it unmounts) still has its toggles for a moment: it is let go, then opened again.
  const menuOpen = `!!document.querySelector('[role=dialog][aria-label="Diff appearance"][data-state=open] [data-noise-switch]')`;
  // Diagnostics for a flake on macOS (the open menu's toggle gone a moment after a wait saw it): from each opening, what
  // took focus, and each time the menu's dialog came, went or changed state, with its trigger's state then.
  const menuTrace = `(()=>{window.__menuTrace?.stop();const from=Math.round(performance.now());const events=[];
    const name=e=>e instanceof Element?e.localName+(e.getAttribute('aria-label')?'['+e.getAttribute('aria-label')+']':'')+(e.className&&typeof e.className==='string'?'.'+e.className.split(' ').slice(0,2).join('.'):''):String(e);
    const trigger=()=>[...document.querySelectorAll('button')].find(b=>b.title==='Diff appearance');
    const note=(kind,detail)=>{if(events.length<60)events.push([Math.round(performance.now())-from,kind,detail,trigger()?.getAttribute('data-state')??'no trigger'])};
    const focus=e=>note('focus',name(e.target));
    const observer=new MutationObserver(()=>{const d=document.querySelector('[role=dialog][aria-label="Diff appearance"]');
      const now=d?d.getAttribute('data-state')+':'+d.querySelectorAll('[data-noise-switch]').length:'none';if(now!==window.__menuTrace.last){window.__menuTrace.last=now;note('dialog',now)}});
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-state']});
    document.addEventListener('focusin',focus,true);const first=trigger();
    window.__menuTrace={events,last:undefined,same:()=>trigger()===first,stop:()=>{observer.disconnect();document.removeEventListener('focusin',focus,true)}};void 0})()`;
  const openMenu = async () => {
    if (await js<boolean>(menuOpen)) return;
    await wait(`!document.querySelector('[role=dialog][aria-label="Diff appearance"]')`);
    await js(menuTrace);
    await click('Diff appearance');
    await wait(menuOpen);
  };
  const closeMenu = async () => {
    await js('window.__menuTrace?.stop()');
    await js(`document.querySelector('[role=dialog]')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`!document.querySelector('[data-noise-switch]')`);
  };
  /** Sets switches in Diff appearance, one by one, each saved before the next. */
  const setToggle = async (ids: string | string[], on: boolean) => {
    for (const id of Array.isArray(ids) ? ids : [ids]) await setSwitch(id, on);
  };
  const setSwitch = async (key: string, on: boolean) => {
    const toggle = `document.querySelector('[role=dialog][aria-label="Diff appearance"][data-state=open] [data-noise-switch=${JSON.stringify(key)}]')`;
    await openMenu();
    await wait(`!!${toggle}`);
    // Each read and click in one go, with the toggle there, or it fails with what became of the menu since it opened.
    const lost = async () => {
      const dump = await js(`(()=>{const t=window.__menuTrace;return {events:t?.events,sameTrigger:t?.same(),active:document.activeElement?.outerHTML.slice(0,160),
        dialogs:[...document.querySelectorAll('[role=dialog]')].map(d=>[d.getAttribute('aria-label'),d.getAttribute('data-state'),d.querySelectorAll('[data-noise-switch]').length])}})()`);
      return Error(`The Diff appearance menu lost its ${key} toggle: ${JSON.stringify(dump)}`);
    };
    const checked = async () => {
      const read = await js<boolean | null>(`${toggle}?.checked??null`);
      if (read === null) throw await lost();
      return read;
    };
    if ((await checked()) !== on && !(await js<boolean>(`(()=>{const t=${toggle};t?.click();return !!t})()`))) throw await lost();
    await wait(`window.electronAPI.loadPreferences().then(p=>${saved(key)}===${on})`);
    await openMenu();
    await wait(`!!${toggle}`);
    assert.equal(await checked(), on, `${key} is ${on ? 'on' : 'off'}`);
  };
  /** Each hunk of a file: its header's counts, and whether it is a quiet bar and of what. */
  const hunks = (path: string) =>
    js<{ counts?: string; bar?: string; show?: string; lines: number }[]>(`[...document.querySelectorAll(${JSON.stringify(row(path) + ' .changes-diff > .diff-hunk')})].map(h=>({
      counts:h.querySelector('.diff-gap-counts > [aria-hidden]')?.textContent,bar:h.querySelector('[data-noise-bar]')?.getAttribute('data-noise-bar')??undefined,
      show:h.querySelector('[data-noise-show]')?.textContent.trim(),lines:window.deepAll('[data-line]',h).filter(e=>e.getBoundingClientRect().height>0).length}))`);
  const shownText = (path: string, text: string) =>
    js<boolean>(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row(path))})).some(e=>e.textContent.includes(${JSON.stringify(text)})&&e.getBoundingClientRect().height>0)`);
  const fileBar = (path: string) => js<string | null>(`document.querySelector(${JSON.stringify(row(path) + ' [data-noise-file]')})?.getAttribute('data-noise-file')??null`);
  const headerStat = (path: string) => js<string | null>(`document.querySelector(${JSON.stringify(row(path) + ' [data-noise-stat]')})?.textContent.trim()??null`);

  try {
    // A review thread on the formatter run's first line: its hunk must never collapse.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?noise-filter`);
    await waitForWorkbenchQueue(win.webContents);
    const threadScript = `(async()=>{const q=await window.electronAPI.workbenchQueue();const m=q.items.flatMap(i=>i.subject.members).find(m=>/reconnect/i.test(m.title));
      const stamp='2026-11-03T10:00:00Z';const c={id:'quiet-c',body:'Why double quotes here?',author:{login:'maya',avatarUrl:''},createdAt:stamp,updatedAt:stamp,url:m.url+'#discussion_r9',diffHunk:'',pullRequestReview:{id:'r9'},viewerCanUpdate:false,viewerCanDelete:false};
      const data={headSha:m.headSha,baseSha:m.baseSha,checkedAt:Date.now(),threads:[{id:'quiet-thread',path:'src/noise/prettier.ts',line:1,startLine:null,diffSide:'RIGHT',isResolved:false,isOutdated:false,viewerCanResolve:true,viewerCanUnresolve:false,comments:[c]}],feedback:{comments:[],reviews:[],requestedReviewers:[],viewerCanUpdate:false,state:'OPEN'}};
      window.electronAPI.getCachedReviewThreads=async url=>url===m.url?structuredClone(data):undefined;
      window.electronAPI.getReviewThreads=async url=>url===m.url?structuredClone(data):{headSha:'',baseSha:'',threads:[],feedback:{comments:[],reviews:[],requestedReviewers:[],viewerCanUpdate:false,state:'OPEN'}};})()`;
    await js(threadScript);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await clickControl(win.webContents, 'openPr');
    await clickControl(win.webContents, 'changes');

    // ── Defaults: the switches as the one Quiet changes switch had them; each with its count and an info button ──
    await openMenu();
    assert.deepEqual(
      await toggles(),
      {
        whitespace: true,
        'line-breaks': true,
        quotes: true,
        commas: true,
        semicolons: true,
        comments: false,
        imports: false,
        reorder: true,
        'import-order': false,
        renames: false,
        dependencies: true,
        moves: true,
        generated: false,
      },
      'Spaces, line breaks, formatting, sorted imports where order never matters and dependency bumps are hidden; comments, imports, import order in JS, TS and Python, and rename sites shown; moves dimmed; nothing set aside'
    );
    assert.equal(await js(`document.querySelectorAll('[role=dialog][aria-label="Diff appearance"] [data-noise-info]').length`), Object.keys(KEYS).length, 'Every switch has an info button');
    assert.deepEqual(
      await js(`[...document.querySelectorAll('[role=dialog][aria-label="Diff appearance"] [data-noise-switch]')].map(e=>e.dataset.settingKey)`),
      Object.values(KEYS),
      'Each switch has its stable setting key'
    );
    // Counts land as the PR's files are compared: a switch off still says what it would hide.
    const count = (id: string) => `Number(document.querySelector('[role=dialog][aria-label="Diff appearance"] [data-noise-count=${JSON.stringify(id)}]')?.textContent.match(/^([\\d,]+) lines? in this PR$/)?.[1].replace(/,/g,'')??-1)`;
    await wait(`${count('whitespace')}>0&&${count('comments')}>0&&${count('generated')}>0`, 500);
    await capture('toggles', box('[role=dialog][aria-label="Diff appearance"]', 6));

    // ── The level slider: Standard by default; the keys and the stops set every switch; one switch off is Custom ──
    const menu = '[role=dialog][aria-label="Diff appearance"][data-state=open]';
    const level = () => js<string | null>(`document.querySelector('${menu} [data-noise-level]')?.dataset.noiseLevel??null`);
    const levelHidden = `Number(document.querySelector('${menu} [data-noise-level-hidden]')?.dataset.noiseLevelHidden??-1)`;
    const levelState = () =>
      js(`(()=>{const l=document.querySelector('${menu} [data-noise-level]');const s=l?.querySelector('[data-noise-level-slider]');
        return {level:l?.dataset.noiseLevel,valuetext:s?.getAttribute('aria-valuetext'),valuenow:s?.getAttribute('aria-valuenow'),hidden:l?.querySelector('[data-noise-level-hidden]')?.dataset.noiseLevelHidden,
          active:document.activeElement===s,switches:Object.fromEntries([...document.querySelectorAll('${menu} [data-noise-switch]')].map(e=>[e.dataset.noiseSwitch,e.checked]))}})()`);
    const waitLevel = async (id: string, also = 'true') => {
      try {
        await wait(`document.querySelector('${menu} [data-noise-level]')?.dataset.noiseLevel===${JSON.stringify(id)}&&(${also})`);
      } catch (error) {
        throw Error(`The slider did not reach ${id}: ${JSON.stringify(await levelState())}`, { cause: error });
      }
    };
    const allSaved = (value: boolean) => `window.electronAPI.loadPreferences().then(p=>${JSON.stringify(Object.values(KEYS))}.every(k=>p.diffAppearance?.hide?.[k]===${value}))`;
    const slide = async (keyCode: string) => {
      await js(`document.querySelector('${menu} [data-noise-level-slider]').focus()`);
      await wait(`document.activeElement?.matches('[data-noise-level-slider]')`);
      await countInputs();
      sent = (await js<number>('window.__inputs')) + 1;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
      await handled();
    };
    assert.equal(await level(), 'standard', 'The defaults read as Standard');
    assert.equal(await js(`document.querySelector('${menu} [data-noise-level-slider]').getAttribute('role')`), 'slider');
    assert.deepEqual(await js(`[...document.querySelectorAll('${menu} [data-noise-level-stop]')].map(e=>e.dataset.noiseLevelStop)`), ['none', 'light', 'standard', 'more', 'max'], 'Five stops');
    await wait(`${levelHidden}>0`, 500);
    const captureLevel = async (name: string) => {
      if (!shots) return;
      await js(`document.querySelector('${menu} .noise-switches').scrollIntoView({block:'start',behavior:'instant'})`);
      await capture(name, box(`${menu} .noise-switches`, 8));
    };
    await captureLevel('level-standard');
    // Home: None hides nothing, and every switch is off.
    await slide('Home');
    await waitLevel('none', `${levelHidden}===0`);
    await wait(allSaved(false));
    assert.ok(Object.values(await toggles()).every((value) => !value), 'None turns every switch off');
    assert.equal(await js(`document.querySelector('${menu} [data-noise-level-slider]').getAttribute('aria-valuetext')`), 'None', 'Its value is the level’s name');
    // Right: Light, spaces and line breaks only.
    await slide('Right');
    await waitLevel('light');
    assert.deepEqual(
      Object.entries(await toggles()).filter(([, value]) => value).map(([id]) => id),
      ['whitespace', 'line-breaks', 'moves'],
      'Light hides spaces and line breaks, and dims moved code'
    );
    // End: Max, every switch on, and it hides more than None.
    await slide('End');
    await waitLevel('max', `${levelHidden}>0`);
    await wait(allSaved(true));
    assert.ok(Object.values(await toggles()).every(Boolean), 'Max turns every switch on');
    // Left: More, which shows import order and renames again.
    await slide('Left');
    await waitLevel('more');
    const more = await toggles();
    assert.equal(more['import-order'] || more.renames, false, 'More leaves import order and renames shown');
    assert.equal(more.comments && more.imports && more.generated, true, 'More hides comments and added imports, and sets generated files aside');
    // A stop's label: back to Standard, the defaults.
    await js(`document.querySelector('${menu} [data-noise-level-stop=standard]').click()`);
    await waitLevel('standard');
    await wait(`window.electronAPI.loadPreferences().then(p=>${saved('comments')}===false&&${saved('generated')}===false&&${saved('whitespace')}===true)`);
    // One switch off the level: Custom, between stops; the arrow down sets the level it holds again.
    await setSwitch('comments', true);
    await waitLevel('custom');
    assert.equal(await js(`document.querySelector('${menu} [data-noise-level-slider]').getAttribute('aria-valuetext')`), 'Custom', 'It says Custom');
    assert.equal(await js(`document.querySelector('${menu} [data-noise-level-slider]').getAttribute('aria-valuenow')`), '2.5', 'Its thumb sits past Standard');
    if (shots) {
      await js(`document.querySelector('${menu} [data-noise-switch-details]').open=true`);
      await wait(`document.querySelector('${menu} [data-noise-switch=whitespace]')?.getBoundingClientRect().height>0`);
    }
    await captureLevel('level-custom');
    await slide('Left');
    await waitLevel('standard');
    await wait(`window.electronAPI.loadPreferences().then(p=>${saved('comments')}===false)`);
    await closeMenu();

    // ── A file of whitespace only: one bar under its header, a header label, a tree marker, the progress ──
    await openFile('src/noise/format.ts');
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/format.ts') + ' [data-noise-file]')})`, 500);
    assert.equal(await fileBar('src/noise/format.ts'), 'Spaces and line breaks', 'The file is one bar, by switch');
    assert.equal(await headerStat('src/noise/format.ts'), 'Spaces and line breaks', 'Its header says so');
    assert.equal(await js(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/format.ts'))})).length`), 0, 'No code lines render');
    assert.match(
      await js<string>(`document.querySelector(${JSON.stringify(row('src/noise/format.ts') + ' [data-noise-file]')}).textContent`),
      /Spaces and line breaks\s*·\s*2 changes, \d+ lines\s*·\s*Show changes/,
      'The bar says how much it holds'
    );
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(row('src/noise/format.ts') + ' .changes-file-counts')}).textContent`), /\+\d+.*−\d+/, 'The file keeps its +/− counts');
    await wait(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='format.ts')?.textContent.includes('Spaces')`);
    await wait(`!!document.querySelector('.changes-progress-quiet')`);
    assert.match(await js<string>(`document.querySelector('.changes-progress').textContent`), /0 \/ \d+ (files? )?viewed · \d+ (quiet|reformatted|[a-z -]+-only) files?/, 'The progress counts it, quietly');
    await scrollTo(row('src/noise/format.ts'), 0);
    await capture('whole-file', box(row('src/noise/format.ts') + ' .changes-file-header', 0, 60));
    // ── The formatter run: "Reformatted", and the hunk with a review thread stays open ──
    await openFile('src/noise/prettier.ts');
    await wait(`document.querySelectorAll(${JSON.stringify(row('src/noise/prettier.ts') + ' [data-noise-bar]')}).length===3`, 500);
    assert.equal(await headerStat('src/noise/prettier.ts'), 'Reformatted', 'A formatter run says Reformatted');
    assert.equal(await fileBar('src/noise/prettier.ts'), null, 'A file with a thread is not one bar');
    assert.equal(await shownText('src/noise/prettier.ts', 'import { join } from "node:path";'), true, 'The thread’s hunk shows');
    await wait(`[...document.querySelectorAll(${JSON.stringify(row('src/noise/prettier.ts'))}+' *')].some(e=>e.textContent==='Why double quotes here?')||window.deepAll('*',document.querySelector(${JSON.stringify(row('src/noise/prettier.ts'))})).some(e=>e.textContent==='Why double quotes here?')`);
    await wait(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='prettier.ts')?.textContent.includes('Format')`);
    await capture('file-tree', box('.changes-tree-pane', 0));
    // Showing the whitespace file puts every change back.
    await openFile('src/noise/format.ts');
    await js(`document.querySelector(${JSON.stringify(row('src/noise/format.ts') + ' [data-noise-file] [data-noise-show]')}).click()`);
    await wait(`!document.querySelector(${JSON.stringify(row('src/noise/format.ts') + ' [data-noise-file]')})`);
    await settle();
    // Its lines render as the diff draws them.
    await wait(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/format.ts'))})).some(e=>e.textContent.includes('return total(values) / values.length;')&&e.getBoundingClientRect().height>0)`).catch(() => undefined);
    assert.equal(await shownText('src/noise/format.ts', 'return total(values) / values.length;'), true, 'Show changes shows the reformatted code');
    assert.equal(await js(`document.querySelectorAll(${JSON.stringify(row('src/noise/format.ts') + ' [data-noise-bar]')}).length`), 0, 'and no hunk stays hidden');

    // ── Mixed: a formatting hunk is a bar, code shows, a quiet line beside code is dimmed ──
    await openFile('src/noise/mixed.ts');
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')})`, 500);
    await settle();
    const mixed = await hunks('src/noise/mixed.ts');
    console.log('Mixed hunks:', JSON.stringify(mixed));
    assert.equal(mixed.length, 6, 'Six hunks');
    assert.equal(mixed[0].bar, 'Quote style only', 'The quote-style hunk is a bar named by its switch');
    assert.match(mixed[0].show ?? '', /^Show \d+ lines$/, 'which offers to show its lines');
    assert.equal(mixed[0].counts, '+1−1', 'Its header keeps its counts');
    assert.equal(mixed[0].lines, 0, 'No line of it renders');
    assert.equal(mixed[1].bar, undefined, 'The code hunk shows');
    assert.equal(await shownText('src/noise/mixed.ts', 'return value * 3;'), true, 'with its code');
    assert.equal(mixed[2].bar, undefined, 'The mixed hunk shows');
    assert.equal(mixed[3].bar, undefined, 'Comments show by default');
    assert.equal(mixed[4].bar, 'Spaces only', 'The respaced signature is a spaces bar');
    assert.equal(mixed[5].bar, undefined, 'The changed return shows');
    const dimmed = await js<string[]>(`window.deepAll('[data-line][data-noise-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).map(e=>e.textContent.trim())`);
    assert.ok(dimmed.length >= 2 && dimmed.every((text) => text.includes('Math.max(value')), `The respaced line beside the code change is dimmed: ${JSON.stringify(dimmed)}`);
    assert.equal(await js(`window.deepAll('[data-line][data-noise-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).some(e=>e.textContent.includes('99'))`), false, 'The code change is not');
    assert.match((await headerStat('src/noise/mixed.ts')) ?? '', /\+\d+\s*−\d+ code · \d+ (quote style|spaces)/, 'The header says the code’s own counts, then the quiet lines');
    await scrollTo(row('src/noise/mixed.ts') + ' [data-noise-bar]', 120);
    await capture('formatting-bar', box(row('src/noise/mixed.ts') + ' .diff-hunk:has([data-noise-bar])', 0, 40));
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const e=window.deepAll('[data-noise-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))}))[0].getRootNode().host.closest('.diff-hunk');s.scrollTop+=e.getBoundingClientRect().top-s.getBoundingClientRect().top-160})()`);
    await settle();
    await capture('mixed-hunk', `(()=>{const h=window.deepAll('[data-noise-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))}))[0].getRootNode().host.closest('.diff-hunk');const b=h.getBoundingClientRect();return {x:Math.round(b.left),y:Math.max(0,Math.round(b.top)),width:Math.round(b.width),height:Math.min(360,Math.round(b.height))}})()`);
    // Showing the bar from the keyboard puts the hunk back.
    await js(`document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar] [data-noise-show]')}).focus()`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await wait(`![...document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')})].some(e=>e.getAttribute('data-noise-bar')==='Quote style only')`);
    await settle();
    // Its lines render as the diff draws them.
    await wait(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).some(e=>e.textContent.includes("export const base = join('a', 'b');")&&e.getBoundingClientRect().height>0)`).catch(() => undefined);
    assert.equal(await shownText('src/noise/mixed.ts', "export const base = join('a', 'b');"), true, 'The shown hunk renders its lines');
    await scrollTo(row('src/noise/mixed.ts') + ' .diff-hunk', 60);
    await capture('expanded-bar', box(row('src/noise/mixed.ts') + ' .diff-hunk', 0, 40));

    // ── The Hidden list: lines to read, each hidden piece by switch, and the switches in one click ──
    await js(`document.querySelector('[data-noise-ledger-chip]').click()`);
    await wait(`!!document.querySelector('[data-noise-ledger=pr] [data-reading-load]')`);
    const ledger = await js<{ total: number; load: string; sentence: string; categories: string[]; entries: number }>(`(()=>{const l=document.querySelector('[data-noise-ledger=pr]');
      return {total:Number(document.querySelector('[data-noise-ledger-chip] [data-ledger-total]').dataset.ledgerTotal),load:l.querySelector('[data-reading-load]').dataset.readingLoad,
        sentence:l.querySelector('[data-reading-load]').textContent,categories:[...l.querySelectorAll('[data-ledger-category]')].map(e=>e.dataset.ledgerCategory),entries:l.querySelectorAll('[data-ledger-entry]').length}})()`);
    console.log('Hidden list:', JSON.stringify(ledger));
    const [toRead, changed] = ledger.load.split('/').map(Number);
    assert.ok(ledger.total > 0 && toRead + ledger.total === changed, `The toolbar counts the hidden lines: ${ledger.total} of ${changed}`);
    assert.match(ledger.sentence, /^You read [\d,]+ of [\d,]+ changed lines\./, 'It says how many lines the reviewer reads');
    assert.ok(ledger.categories.includes('whitespace') && ledger.categories.includes('quotes'), 'Hidden pieces are listed by switch');
    assert.ok(ledger.entries > 0, 'Each piece is listed');
    await capture('hidden-list', box('.quiet-popover', 6));
    // Comments, from the Hidden list.
    await js(`document.querySelector('.quiet-popover [data-noise-switch=comments]').click()`);
    await wait(`window.electronAPI.loadPreferences().then(p=>${saved('comments')}===true)`);
    await js(`document.querySelector('.quiet-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`[...document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')})].some(e=>e.getAttribute('data-noise-bar')==='Comments only')`);
    // The hunk the reader opened stays open.
    assert.equal(await shownText('src/noise/mixed.ts', "export const base = join('a', 'b');"), true, 'A shown hunk stays shown');
    await scrollTo(row('src/noise/mixed.ts') + ' [data-noise-bar="Comments only"]', 120);
    await capture('comments-bar', box(row('src/noise/mixed.ts') + ' .diff-hunk:has([data-noise-bar="Comments only"])', 0, 40));
    await openFile('src/noise/comments.ts');
    await wait(`document.querySelector(${JSON.stringify(row('src/noise/comments.ts') + ' [data-noise-file]')})?.getAttribute('data-noise-file')==='Comments only'`, 500);
    assert.equal(await headerStat('src/noise/comments.ts'), 'Comments only', 'A file of comments only says so');
    await wait(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='comments.ts')?.textContent.includes('Comments')`);

    // ── Python and YAML: indentation that changes structure is code ──
    await openFile('src/noise/indent.py');
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/indent.py') + ' [data-noise-bar]')})`, 500);
    const python = await hunks('src/noise/indent.py');
    console.log('Python hunks:', JSON.stringify(python));
    assert.equal(python[0].bar, undefined, 'The line that moves into the loop shows');
    assert.equal(await shownText('src/noise/indent.py', '        log(total)'), true, 'with its new indentation');
    assert.equal(python[1].bar, 'Spaces only', 'The respaced signature is a bar');
    assert.equal(await fileBar('src/noise/indent.py'), null, 'The file is not quiet');
    await openFile('config/noise.yaml');
    await wait(`!!document.querySelector(${JSON.stringify(row('config/noise.yaml') + ' [data-noise-bar]')})`, 500);
    const yaml = await hunks('config/noise.yaml');
    console.log('YAML hunks:', JSON.stringify(yaml));
    assert.equal(yaml[0].bar, undefined, 'The key that leaves its mapping shows');
    assert.equal(await shownText('config/noise.yaml', 'host: example'), true, 'with its line');
    assert.equal(yaml[1].bar, 'Spaces only', 'The respaced value is a bar');

    // ── Imports: shown by default; on, a name from a module the file imports is a bar; a new package shows ──
    const imports = 'src/noise/imports.ts';
    await openMenu();
    // openMenu waits for any toggle; the one read here can draw a moment later on a slow runner.
    await wait(`!!document.querySelector('[data-noise-switch=imports]')`);
    assert.equal(await js(`document.querySelector('[data-noise-switch=imports]').checked`), false, 'Imports show by default');
    await closeMenu();
    await openFile(imports);
    await js(`document.querySelector('[data-noise-ledger-chip]').click()`);
    await wait(`!!document.querySelector('.quiet-popover [data-noise-switch=imports]')`);
    await js(`document.querySelector('.quiet-popover [data-noise-switch=imports]').click()`);
    await wait(`window.electronAPI.loadPreferences().then(p=>${saved('imports')}===true)`);
    await wait(`document.querySelector(${JSON.stringify(row(imports) + ' [data-noise-bar]')})?.getAttribute('data-noise-bar')==='Imports only'`, 500);
    await wait(`!!document.querySelector('.quiet-popover [data-ledger-category=imports]')`);
    await capture('imports-summary', box('.quiet-popover', 6));
    await js(`document.querySelector('.quiet-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`!document.querySelector('.quiet-popover')`);
    const importHunks = await hunks(imports);
    console.log('Import hunks:', JSON.stringify(importHunks));
    assert.equal(importHunks.length, 3, 'Three hunks');
    assert.equal(importHunks[0].bar, 'Imports only', 'A name from a module the file imports is a bar, with its reason');
    assert.match(importHunks[0].show ?? '', /^Show \d+ lines?$/, 'which offers to show its lines');
    assert.equal(importHunks[1].bar, undefined, 'A package the file never imported shows: it is a new dependency');
    assert.equal(await shownText(imports, "import { z } from 'zod';"), true, 'with its line');
    assert.equal(importHunks[2].bar, undefined, 'The code change shows');
    assert.match((await headerStat(imports)) ?? '', /code · 1 imports/, 'The header counts the quiet import line');
    assert.equal(await js(`document.querySelector(${JSON.stringify(row(imports) + ' .changes-file-noise svg.lucide-import')})!==null`), true, 'with the imports icon');
    await scrollTo(row(imports), 0);
    await capture('imports-bar', box(row(imports) + ' .changes-file-header', 0, 140));
    await capture('toolbar', box('.changes-toolbar', 0));
    // One click shows it.
    await js(`document.querySelector(${JSON.stringify(row(imports) + ' [data-noise-bar] [data-noise-show]')}).click()`);
    await wait(`!document.querySelector(${JSON.stringify(row(imports) + ' [data-noise-bar]')})`);
    await wait(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row(imports))})).some(e=>e.textContent.includes("import { formatBytes } from './units';")&&e.getBoundingClientRect().height>0)`);
    await setToggle('imports', false);
    await closeMenu();

    // ── Lockfiles and generated files: the lockfile moves to the end of the list, collapsed, tagged and listed ──
    await setToggle('generated', true);
    await closeMenu();
    const aside = 'Lockfiles and generated/package-lock.json';
    await wait(`window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='Lockfiles and generated')`, 500);
    await released();
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');s.scrollTop=s.scrollHeight})()`);
    await settle();
    await wait(`[...document.querySelectorAll('.commit-stream-row')].at(-1)?.dataset.file===${JSON.stringify(aside)}`, 500);
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(row(aside) + ' [data-set-aside]')})`), true, 'Its header says it is set aside');
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(row(aside) + ' .changes-diff')})`), false, 'It starts collapsed');
    // The folder says what it holds; the lockfile with something to flag stays in the list.
    await wait(`/1 lockfile/.test(window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='Lockfiles and generated')?.textContent??'')`, 500);
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(row('Lockfiles and generated/web/package-lock.json'))})`), false, 'A lockfile with something to flag is not set aside');
    await js(`document.querySelector('[data-noise-ledger-chip]').click()`);
    await wait(`!!document.querySelector('.quiet-popover [data-ledger-category=generated] [data-ledger-entry]')`);
    await capture('set-aside', box('.quiet-popover', 6));
    await js(`document.querySelector('.quiet-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`!document.querySelector('.quiet-popover')`);
    await setToggle('generated', false);
    await closeMenu();
    await wait(`!window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='Lockfiles and generated')`, 500);
    // The reader is on the lockfile: setting it aside keeps it selected, under its new key, open and in view; and back.
    await openFile('package-lock.json');
    const active = `document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file??null`;
    await wait(`${active}==='package-lock.json'`);
    await setToggle('generated', true);
    await closeMenu();
    await wait(`${active}===${JSON.stringify(aside)}`, 500).catch(async (error: unknown) => {
      console.log('SELECTION DEBUG', JSON.stringify(await js(`[...document.querySelectorAll('.commit-stream-row')].map(e=>[e.dataset.file,e.dataset.active])`)));
      throw error;
    });
    await wait(`!!document.querySelector(${JSON.stringify(row(aside) + ' .changes-diff')})`, 500);
    await setToggle('generated', false);
    await closeMenu();
    await wait(`${active}==='package-lock.json'`, 500);

    // ── Sorted imports: Go imports in another order are one bar; the code change beside them shows ──
    const reorder = 'src/noise/reorder.go';
    await openFile(reorder);
    await wait(`!!document.querySelector(${JSON.stringify(row(reorder) + ' [data-noise-bar]')})`, 500);
    const reorderHunks = await hunks(reorder);
    console.log('Reorder hunks:', JSON.stringify(reorderHunks));
    assert.deepEqual(reorderHunks.map((h) => h.bar), ['Sorted imports only', undefined], 'The sorted imports are a bar, by switch; the code change shows');
    assert.equal(await shownText(reorder, 'return len(os.Args) * 3'), true, 'with its line');
    await scrollTo(row(reorder), 0);
    await capture('import-reorder', box(row(reorder) + ' .changes-file-header', 0, 160));

    // ── Dependency bumps: a lockfile is one line of what changed; what matters for security is a chip and a line ──
    const lock = 'package-lock.json';
    const risky = 'web/package-lock.json';
    const summary = (scope: string) =>
      js<{ format: string; risks: number; kinds: string[]; line: string } | null>(`(()=>{const s=document.querySelector(${JSON.stringify(scope)}+' [data-dependency-summary]');if(!s)return null;
        return {format:s.dataset.dependencySummary,risks:Number(s.dataset.dependencyRisks),kinds:[...s.querySelectorAll('[data-dependency-risk]')].map(e=>e.dataset.dependencyRisk),line:s.querySelector('[data-dependency-line]').textContent}})()`);
    await openFile(lock);
    await wait(`!!document.querySelector(${JSON.stringify(row(lock) + ' [data-dependency-summary]')})`, 500);
    const plain = await summary(row(lock));
    console.log('Plain bump:', JSON.stringify(plain));
    assert.ok(plain, 'The lockfile has its summary');
    assert.equal(plain.format, 'npm', 'read as an npm lockfile');
    assert.equal(plain.risks, 0, 'A bump from the same registry has nothing to flag');
    assert.match(plain.line, /react 18\.2\.0 → 18\.3\.1/, 'The summary names the bump');
    await wait(`!!document.querySelector(${JSON.stringify(row(lock) + ' [data-noise-file]')})`, 500);
    assert.equal(await js(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row(lock))})).filter(e=>e.getBoundingClientRect().height>0).length`), 0, 'Its lines fold under the summary');
    await openFile(risky);
    await wait(`!!document.querySelector(${JSON.stringify(row(risky) + ' [data-dependency-risk]')})`, 500);
    const flagged = await summary(row(risky));
    console.log('Flagged bump:', JSON.stringify(flagged));
    assert.deepEqual([...(flagged?.kinds ?? [])].sort(), ['new-package', 'source'], 'A new package and a new host are chips');
    assert.equal(await fileBar(risky), null, 'A lockfile with something to flag is not one bar');
    assert.equal(await shownText(risky, 'npm.example.net'), true, 'The new host’s line shows');
    assert.equal(await shownText(risky, 'node_modules/loose-envify'), true, 'The new package’s line shows');
    await js(`document.querySelector(${JSON.stringify(row(risky) + ' [data-dependency-risk=source]')}).click()`);
    await wait(`window.deepAll('[data-here]',document.querySelector(${JSON.stringify(row(risky))})).length>0`, 500);
    await scrollTo(row(risky), 0);
    await capture('dependency-summary', box(row(risky) + ' .changes-file-header', 0, 220));
    // The PR's Hidden list lists the folded lockfile under its summary, and the sorted imports.
    await wait(`(()=>{if(!document.querySelector('.quiet-popover'))document.querySelector('[data-noise-ledger-chip]').click();return !!document.querySelector('.quiet-popover [data-ledger-category=dependencies] [data-ledger-path="package-lock.json"]')})()`, 500);
    await wait(`!!document.querySelector('.quiet-popover [data-ledger-category=reorder] [data-ledger-path="src/noise/reorder.go"]')`, 500);
    assert.equal(
      await js(`document.querySelectorAll('.quiet-popover [data-ledger-category=dependencies] [data-ledger-path="package-lock.json"]').length`),
      1,
      'The folded lockfile is one entry'
    );
    assert.equal(
      await js(`document.querySelectorAll('.quiet-popover [data-ledger-category=dependencies] [data-ledger-path="web/package-lock.json"]').length`),
      0,
      'The lockfile with something to flag is not listed as hidden'
    );
    await js(`document.querySelector('.quiet-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`!document.querySelector('.quiet-popover')`);

    // ── Formatting off: formatting shows, whitespace stays hidden; then whitespace off too ──
    await openFile('src/noise/prettier.ts');
    await setToggle(['quotes', 'commas', 'semicolons'], false);
    await closeMenu();
    await wait(`!document.querySelector(${JSON.stringify(row('src/noise/prettier.ts') + ' [data-noise-bar]')})`);
    assert.equal(await shownText('src/noise/prettier.ts', 'export const sum = a => a + 1;'), true, 'Formatting changes show');
    await openFile('config/noise.yaml');
    assert.equal((await hunks('config/noise.yaml'))[1].bar, 'Spaces only', 'Spaces stay hidden');
    await setToggle(['whitespace', 'line-breaks'], false);
    await closeMenu();
    await wait(`![...document.querySelectorAll(${JSON.stringify(row('config/noise.yaml') + ' [data-noise-bar]')})].length`);
    assert.equal(await shownText('config/noise.yaml', 'retries: 3'), true, 'The respaced value shows');

    // ── `w` shows or hides every quiet change, and brings back the reader's own choice ──
    await setToggle(['whitespace', 'line-breaks', 'quotes', 'commas', 'semicolons'], true);
    await closeMenu();
    await openFile('src/noise/indent.py');
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/indent.py') + ' [data-noise-bar]')})`);
    // The stream may still be settling on the file it opened: once it lets go, place the line, each aim once the diffs
    // near the view have taken their real heights (aimDiffLine). Once the layout has settled, a line that still moves
    // fails as a layout shift.
    await released();
    const place = `(()=>{const s=document.querySelector('.commit-diff-stream');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/indent.py'))})).find(e=>e.textContent.includes('return total'));const off=l.getBoundingClientRect().top-s.getBoundingClientRect().top-240;if(Math.abs(off)>1)s.scrollTop+=off;return off})()`;
    await aimDiffLine(
      win.webContents,
      'The line "return total"',
      () => js<{ off: number; atEnd: boolean }>(`(()=>{const off=${place};const s=document.querySelector('.commit-diff-stream');return {off,atEnd:s.scrollTop<=0||s.scrollTop>=s.scrollHeight-s.clientHeight-1}})()`),
      () => settle()
    );
    const top = await js<number>(`(()=>{const s=document.querySelector('.commit-diff-stream');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/indent.py'))})).find(e=>e.textContent.includes('return total'));return Math.round(l.getBoundingClientRect().top-s.getBoundingClientRect().top)})()`);
    await js('document.activeElement?.blur()');
    const press = () => typeKey('W', 'w');
    await press();
    await wait(`window.electronAPI.loadPreferences().then(p=>!${saved('whitespace')}&&!${saved('quotes')}&&!${saved('comments')}&&${saved('moves')})`);
    await wait(`!document.querySelector(${JSON.stringify(row('src/noise/indent.py') + ' [data-noise-bar]')})`);
    await press();
    await wait(`window.electronAPI.loadPreferences().then(p=>${saved('whitespace')}&&${saved('quotes')}&&${saved('comments')})`);
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/indent.py') + ' [data-noise-bar]')})`);
    await settle();
    const after = await js<number>(`(()=>{const s=document.querySelector('.commit-diff-stream');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/indent.py'))})).find(e=>e.textContent.includes('return total'));return Math.round(l.getBoundingClientRect().top-s.getBoundingClientRect().top)})()`);
    console.log('Anchored line:', top, after);
    assert.ok(Math.abs(after - top) <= 40, `The reader's line stays put across the toggle: ${top} → ${after}`);

    // ── Split layout: the same bars ──
    await openFile('src/noise/mixed.ts');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'S' });
    win.webContents.sendInputEvent({ type: 'char', keyCode: 's' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'S' });
    await wait(`window.deepAll('[data-deletions]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).length>0`);
    const split = await hunks('src/noise/mixed.ts');
    assert.equal(split.filter((h) => h.bar).length, 2, 'Split: the comment-only and whitespace hunks are bars; the opened one stays open');
    assert.ok((await js<number>(`window.deepAll('[data-noise-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).length`)) >= 2, 'Split: the quiet line is dimmed on both sides');
    await typeKey('U', 'u');
    await wait("document.querySelector('.pr-changes')?.dataset.diffLayout==='unified'");

    // ── The setting is saved and survives a reload ──
    assert.deepEqual(
      await js(`window.electronAPI.loadPreferences().then(p=>({w:${saved('whitespace')},f:${saved('quotes')},c:${saved('comments')}}))`),
      { w: true, f: true, c: true },
      'The switches are saved with Diff appearance, by setting key'
    );
    await openChanges('noise-filter');
    await openMenu();
    const reloaded = await toggles();
    assert.deepEqual([reloaded.whitespace, reloaded.quotes, reloaded.comments, reloaded.imports], [true, true, true, false], 'The switches are as the reader left them');
    await closeMenu();
    await openFile('src/noise/comments.ts');
    await wait(`document.querySelector(${JSON.stringify(row('src/noise/comments.ts') + ' [data-noise-file]')})?.getAttribute('data-noise-file')==='Comments only'`, 500);
    // ── A pinned crumb's jump into a quiet hunk opens it and lands on the line ──
    await openFile('src/noise/mixed.ts');
    await wait(`document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')}).length===3`, 500);
    const pin = async () => {
      await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).find(e=>e.textContent.includes('return a - b;')&&e.dataset.lineType!=='change-deletion');s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-100})()`);
      await settle();
    };
    // The stream holds the file it just opened, and may still settle: once it lets go, aim again until the header pins.
    await released();
    for (let i = 0; i < 8; i++) {
      await pin();
      if (await js<boolean>(`!!document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' .diff-gap[data-hunk-header][data-stuck][data-live=scope]')})`)) break;
    }
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' .diff-gap[data-hunk-header][data-stuck][data-live=scope]')})`, 300).catch(async (error: unknown) => {
      console.log('PIN DEBUG', JSON.stringify(await js(`(()=>{const r=document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))});const s=document.querySelector('.commit-diff-stream');
        const l=window.deepAll('[data-line]',r).find(e=>e.textContent.includes('return a - b;'));
        return {stream:Math.round(s.getBoundingClientRect().top),file:Math.round(r.querySelector('.changes-file-header').getBoundingClientRect().bottom),line:l?Math.round(l.getBoundingClientRect().top):null,
          headers:[...r.querySelectorAll('.diff-gap[data-hunk-header]')].map(h=>[Math.round(h.getBoundingClientRect().top),h.hasAttribute('data-stuck'),h.getAttribute('data-live'),h.textContent.slice(0,40)])}})()`)));
      throw error;
    });
    const crumb = await js<{ x: number; y: number }>(`(()=>{const b=[...document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-stuck] .diff-gap-live button[data-jump]')})].find(b=>/compute/.test(b.getAttribute('aria-label')));const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: crumb.x, y: crumb.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: crumb.x, y: crumb.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: crumb.x, y: crumb.y, button: 'left', clickCount: 1 });
    await wait(`![...document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')})].some(e=>e.getAttribute('data-noise-bar')==='Spaces only')`, 200);
    await wait(`window.deepAll('[data-here]',document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))})).length>0`, 200);
    const landed = await js<{ line: number; header: number }>(`(()=>{const g=document.querySelector(${JSON.stringify(row('src/noise/mixed.ts'))});const l=window.deepAll('[data-line]',g).filter(e=>e.textContent.includes('export function compute(')&&e.getBoundingClientRect().height>0).sort((x,y)=>x.getBoundingClientRect().top-y.getBoundingClientRect().top)[0];const h=g.querySelector('.diff-gap[data-hunk-header][data-stuck]');return {line:Math.round(l.getBoundingClientRect().top),header:h?Math.round(h.getBoundingClientRect().bottom):-1}})()`);
    console.log('Jump into a quiet hunk:', JSON.stringify(landed));
    assert.ok(landed.header < 0 || Math.abs(landed.line - landed.header) <= 4, `The jump lands on the signature's first row (its old line, then its new one), under the pinned header: ${JSON.stringify(landed)}`);

    // ── Parity: an Explanation topic of src/noise/mixed.ts shows the same bars ──
    // The jump opened the signature's hunk in Changes; the topic keeps its own openings, so reload for a fair compare.
    await openChanges('noise-filter');
    await openFile('src/noise/mixed.ts');
    await wait(`document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')}).length===3`, 500);
    const changesBars = await hunks('src/noise/mixed.ts');
    // The file's own Hidden list, under its last hunk: what it hides, by switch, with a Show for each piece.
    const fileLedger = (scope: string) =>
      js<{ total: number; entries: string[] } | null>(`(()=>{const l=document.querySelector(${JSON.stringify(scope)}+' [data-noise-ledger=file]');if(!l)return null;
        return {total:Number(l.querySelector('[data-ledger-total]').dataset.ledgerTotal),entries:[...l.querySelectorAll('[data-ledger-entry]')].map(e=>e.dataset.ledgerEntry)}})()`);
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-ledger=file]')})`, 500);
    const changesLedger = await fileLedger(row('src/noise/mixed.ts'));
    console.log('File Hidden list:', JSON.stringify(changesLedger));
    assert.ok(changesLedger && changesLedger.total > 0 && changesLedger.entries.includes('quotes') && changesLedger.entries.includes('comments'), 'The file lists its hidden pieces');
    // Show, from the PR's Hidden list, goes to the quote-style hunk and opens it.
    // Opened, found and clicked in one go: a popover the page closes meanwhile (focus moving on a slow runner) opens again.
    await wait(`(()=>{if(!document.querySelector('.quiet-popover'))document.querySelector('[data-noise-ledger-chip]').click();const b=document.querySelector('.quiet-popover [data-ledger-category=quotes] [data-ledger-path="src/noise/mixed.ts"] [data-ledger-show]');b?.click();return !!b})()`, 500);
    await wait(`![...document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')})].some(e=>e.getAttribute('data-noise-bar')==='Quote style only')`, 500);
    await js(`document.querySelector('.quiet-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`!document.querySelector('.quiet-popover')`);
    // Opened, it is off the list: the list opened again no longer names it.
    await wait(`(()=>{if(!document.querySelector('.quiet-popover'))document.querySelector('[data-noise-ledger-chip]').click();return !!document.querySelector('.quiet-popover [data-reading-load]')})()`);
    await wait(`!document.querySelector('.quiet-popover [data-ledger-category=quotes] [data-ledger-path="src/noise/mixed.ts"]')`, 300);
    await js(`document.querySelector('.quiet-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await wait(`!document.querySelector('.quiet-popover')`);
    // Show, from the file's own list, opens the comment-only hunk.
    await js(`document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-ledger=file] > summary')}).click()`);
    await wait(`!!document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-ledger=file][open] [data-ledger-entry=comments] [data-ledger-show]')})`);
    if (shots) await scrollTo(row('src/noise/mixed.ts') + ' [data-noise-ledger=file]', 240);
    await capture('file-hidden-list', box(row('src/noise/mixed.ts') + ' [data-noise-ledger=file]', 0));
    await js(`document.querySelector(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-ledger=file] [data-ledger-entry=comments] [data-ledger-show]')}).click()`);
    await wait(`![...document.querySelectorAll(${JSON.stringify(row('src/noise/mixed.ts') + ' [data-noise-bar]')})].some(e=>e.getAttribute('data-noise-bar')==='Comments only')`, 500);
    // Imports on, for the second topic: imports.ts's two import hunks without its code hunk.
    await setToggle('imports', true);
    await closeMenu();
    await openFile(imports);
    await wait(`document.querySelector(${JSON.stringify(row(imports) + ' [data-noise-bar]')})?.getAttribute('data-noise-bar')==='Imports only'`, 500);
    const changesImports = (await hunks(imports)).slice(0, 2);
    await clickControl(win.webContents, 'queue');
    await wait("!!document.querySelector('.queue-row-main')");
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const topic = '[data-explanation-section="1"] .review-file-group';
    await wait(`document.querySelectorAll(${JSON.stringify(topic + ' [data-noise-bar]')}).length===3`, 500);
    const topicBars = await js<{ counts?: string; bar?: string }[]>(`[...document.querySelectorAll(${JSON.stringify(topic + ' .changes-diff > .diff-hunk')})].map(h=>({counts:h.querySelector('.diff-gap-counts > [aria-hidden]')?.textContent,bar:h.querySelector('[data-noise-bar]')?.getAttribute('data-noise-bar')??undefined}))`);
    console.log('Topic hunks:', JSON.stringify(topicBars));
    assert.deepEqual(
      topicBars.map((h) => [h.counts, h.bar]),
      changesBars.map((h) => [h.counts, h.bar]),
      'The topic shows the same hunks, counts and bars as Changes'
    );
    await wait(`!!document.querySelector(${JSON.stringify(topic + ' [data-noise-ledger=file]')})`, 500);
    const topicLedger = await fileLedger(topic);
    console.log('Topic Hidden list:', JSON.stringify(topicLedger));
    assert.deepEqual(topicLedger, changesLedger, 'The topic’s Hidden list is the same as Changes’');
    await js(`(()=>{const s=document.querySelector('.explanation-document');const h=document.querySelector(${JSON.stringify(topic + ' [data-noise-bar]')});s.scrollTop+=h.getBoundingClientRect().top-s.getBoundingClientRect().top-120})()`);
    await settle(false);
    await capture('explanation-bar', `(()=>{const b=document.querySelector(${JSON.stringify(topic)}).getBoundingClientRect();const s=document.querySelector('.explanation-document').getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(s.top),width:Math.round(b.width),height:Math.round(Math.min(420,s.height))}})()`);
    // A topic's few hunks read the file's old text: the same import is quiet, and the new package shows.
    await js(`window.selectOption('[aria-label="Explanation section"]', '2')`);
    const importsTopic = '[data-explanation-section="2"] .review-file-group';
    await wait(`document.querySelector(${JSON.stringify(importsTopic + ' [data-noise-bar]')})?.getAttribute('data-noise-bar')==='Imports only'`, 500);
    const topicImports = await js<{ counts?: string; bar?: string }[]>(`[...document.querySelectorAll(${JSON.stringify(importsTopic + ' .changes-diff > .diff-hunk')})].map(h=>({counts:h.querySelector('.diff-gap-counts > [aria-hidden]')?.textContent,bar:h.querySelector('[data-noise-bar]')?.getAttribute('data-noise-bar')??undefined}))`);
    console.log('Imports topic hunks:', JSON.stringify(topicImports));
    assert.deepEqual(
      topicImports.map((h) => [h.counts, h.bar]),
      changesImports.map((h) => [h.counts, h.bar]),
      'The imports topic shows the same hunks, counts and bars as Changes'
    );
    assert.deepEqual(topicImports.map((h) => h.bar), ['Imports only', undefined], 'The widening is quiet; the new package shows');
    // The third topic: the lockfile's summary and chips, and the sorted imports' bar, as in Changes.
    await js(`window.selectOption('[aria-label="Explanation section"]', '3')`);
    const third = '[data-explanation-section="3"]';
    await wait(`!!document.querySelector(${JSON.stringify(third + ' [data-dependency-summary]')})`, 500);
    const topicSummary = await summary(third);
    console.log('Topic dependency summary:', JSON.stringify(topicSummary));
    assert.deepEqual(topicSummary, flagged, 'The topic shows the same dependency summary and chips as Changes');
    await wait(`[...document.querySelectorAll(${JSON.stringify(third + ' [data-noise-bar]')})].some(e=>e.getAttribute('data-noise-bar')==='Sorted imports only')`, 500);

    // ── Performance on the large PR: comparisons wait below breadcrumbs ──
    await js(`sessionStorage.setItem('fixture-diff-appearance', JSON.stringify({contextLines:3,indicators:'classic',inline:'word-alt',backgrounds:true,wrap:false,lineNumbers:true,hideWhitespace:true,hideFormatting:true,hideComments:true}))`);
    await openChanges('syntax-large');
    await js(`window.longTasks=[];new PerformanceObserver(l=>window.longTasks.push(...l.getEntries().map(e=>Math.round(e.duration)))).observe({type:'longtask'});void 0`);
    await wait(`window.deepAll('.diff-gap-scope:not([data-provisional])').length>0`, 750);
    // Let prefetch and comparisons run until 40 files are compared (30 s at most), then read the numbers.
    await wait(`import('/lib/syntax-scope-client.ts').then(m=>m.noiseClassifyTimings.length>=40)`, 750).catch(() => undefined);
    const perf = await js<{
      noise: { classify: number; wait?: number; characters: number; priority?: string }[];
      parses: { parse: number; wait?: number; priority?: string }[];
      longTasks: number[];
    }>(`import('/lib/syntax-scope-client.ts').then(m=>({noise:m.noiseClassifyTimings.filter(t=>!t.cached).map(t=>({classify:Math.round(t.classify),wait:t.wait&&Math.round(t.wait),characters:t.characters,priority:t.priority})),
      parses:m.syntaxTimings.filter(t=>!t.cached).map(t=>({parse:Math.round(t.parse),wait:t.wait&&Math.round(t.wait),priority:t.priority})),longTasks:window.longTasks}))`);
    const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
    const pct = (values: number[], p: number) => sorted(values)[Math.min(values.length - 1, Math.floor((values.length - 1) * p))] ?? 0;
    const classify = perf.noise.map((t) => t.classify);
    console.log(
      'NOISE PERF',
      JSON.stringify({
        compared: perf.noise.length,
        classifyMs: { p50: pct(classify, 0.5), p90: pct(classify, 0.9), max: Math.max(0, ...classify) },
        largestFile: Math.max(0, ...perf.noise.map((t) => t.characters)),
        parseMs: { p50: pct(perf.parses.map((t) => t.parse), 0.5), max: Math.max(0, ...perf.parses.map((t) => t.parse)) },
        longTasks: perf.longTasks,
      })
    );
    assert.ok(perf.noise.length > 0, 'The large PR’s files were compared');
    assert.equal(errors.filter((e) => !/favicon/.test(e)).length, 0, errors.join('\n'));
    console.log('Noise filter checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
