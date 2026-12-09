import { aimDiffLine, loadWorkbenchPage, waitDiffLayout, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { assertPerf, perfBudget } from './perf-budget';

/**
 * Enclosing definitions in Changes (#393), on the synthetic files in tests/fixtures/syntax-scope.ts.
 *
 * - Each hunk's bar is a breadcrumb of the file and the definitions around the hunk, in TypeScript and Rust; deleted
 *   lines use the old file's tree. The whole chain shows while it fits, and folds from the outside when not; the whole
 *   chain is the tooltip and the accessible label. A crumb reveals its definition.
 * - "Show whole function" reveals the definition; past 150 lines it shows the signature only.
 * - Short definitions open whole by default, and the line at the top of the view stays where it is when they do.
 * - A file without a grammar is unchanged.
 * - Parsing runs in the worker: a 3,000-line file's parse leaves no long task on the main thread.
 * - Contents nothing prepared (`?syntax-lazy`, 165 files): a file that comes into view loads its after side once, and
 *   both sides when its hunk only deletes; at most two reads run at once; files that flash past are not read. Then
 *   prefetch reads every other file once, in diff order, pausing while the reader scrolls, so a file never scrolled
 *   to has its breadcrumb when it shows. Revisits read nothing again.
 * - Turning a language off in Settings removes its breadcrumbs, and nothing in it is parsed.
 * - Pinned hunk headers (#395), in the PR's Changes and in the stack's: scrolled into the middle of a long hunk, its
 *   header sits right under the file header with its breadcrumb, and hides its expand controls; the next hunk's header
 *   replaces it; a line scrolled to lands below both headers; a file with no grammar pins its hunks' line ranges. At a
 *   narrow width the file header wraps taller and the hunk header still sits right under it.
 * - Pinned crumbs (#417) are buttons: a click, Enter or Space scrolls the definition's first line right under the pinned
 *   headers, or, hidden in a gap, its gap's bar into the pinned place, revealing nothing; deleted lines use the old
 *   file's definitions; a sliced hunk's far slice lands as exactly. Tab reaches them, focus stays on them, and the
 *   header keeps its height.
 * - Public API changed (#397, `?public-api`): Summary counts the file from its patch ("Diff only"), Changes' header
 *   compares both versions, and an explanation's header shows the changes it saved.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    useContentSize: true,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const errors: string[] = [];
  // Hosted macOS and Windows runners report prefers-reduced-motion: reduce. Every check runs under an emulated
  // preference: no-preference, except the reduced-motion checks, which ask for reduce.
  const motion = async (value: 'reduce' | 'no-preference' | 'system') => {
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: value === 'system' ? [] : [{ name: 'prefers-reduced-motion', value }],
    });
  };

  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' && !message.includes('ResizeObserver')) errors.push(message);
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 400) + ': ' + String(error));
    }) as Promise<T>;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wait = async (expression: string, tries = 250) => {
    for (let i = 0; i < tries; i++) {
      if (await js(expression)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(40);
    }
    throw Error(`Timed out: ${expression}\n${errors.join('\n')}`);
  };
  // Clicks the visible button with this text or label, once it shows.
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button')].find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()===${JSON.stringify(label)}||e.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(`!!${find}`);
    await js(`(()=>{const e=${find};e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`);
  };
  // A PR overview tab the reader chose shows.
  const tabShown = (label: string) =>
    wait(`[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].some(t=>t.textContent.trim()===${JSON.stringify(label)}&&t.getAttribute('aria-selected')==='true')`);
  // GNOSIS_SYNTAX_SCOPE_SHOT=1 prints PNGs of the scope file as base64 lines, since Docker keeps no files.
  const shot = async (name: string, selector: string) => {
    if (!process.env.GNOSIS_SYNTAX_SCOPE_SHOT) return;
    await settle();
    await js('document.fonts.ready');
    const r = await js<{ x: number; y: number; width: number; height: number }>(
      `(()=>{const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.max(0,Math.round(b.left)),y:Math.max(0,Math.round(b.top)),width:Math.round(Math.min(b.width,innerWidth-b.left)),height:Math.round(Math.min(b.height,innerHeight-Math.max(0,b.top)))}})()`
    );
    for (const dark of [true, false]) {
      await js(`document.documentElement.classList.toggle('dark',${dark})`);
      await settle();
      console.log(
        `SHOT ${name}-${dark ? 'dark' : 'light'} ${(await win.webContents.capturePage(r)).toPNG().toString('base64')}`
      );
    }
  };
  const PATHS = ['src/scope.ts', 'src/store.rs', 'src/notes.rb', 'src/large.ts'];
  // Each hunk header of a file in the stream, relative to its file header's bottom edge, and whether it is pinned.
  const installSticky = () =>
    js(`window.stream=()=>document.querySelector('.commit-diff-stream');
      // Rows of a stack's files carry their PR in the key: the selected row ending in the path.
      window.stickyRow=p=>{const rows=[...document.querySelectorAll('.commit-stream-row')].filter(r=>r.dataset.file===p||r.dataset.file?.endsWith(p));return rows.find(r=>r.dataset.active==='true')??rows[0]};
      window.headerLabel=h=>h.querySelector('.diff-gap-symbol')?[...h.querySelectorAll('.diff-gap-scope:not([data-provisional]) .diff-gap-symbol .diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '):h.querySelector('.diff-gap-range > [aria-hidden]')?.textContent.trim();
      window.headers=p=>{const row=window.stickyRow(p);const file=row.querySelector('.changes-file-header').getBoundingClientRect();
        return [...row.querySelectorAll('.diff-hunk')].map(section=>{const h=section.querySelector(':scope > [data-hunk-header]');if(!h)return null;const r=h.getBoundingClientRect();
          // The bar itself, under its air: the top border that slides under the file header when it pins.
          const air=parseFloat(getComputedStyle(h).borderTopWidth)||0;
          const hit=document.elementFromPoint(r.left+12,r.top+air+(r.height-air)/2);
          return {offset:Math.round(r.top+air-file.bottom),fileTop:Math.round(file.top-window.stream().getBoundingClientRect().top),height:Math.round(r.height-air),stuck:h.hasAttribute('data-stuck'),label:window.headerLabel(h),
            onTop:!!hit&&h.contains(hit),controls:[...h.querySelectorAll(':is(.diff-gap-gutter,.diff-gap-act,.diff-gap-controls) > button')].map(b=>getComputedStyle(b).opacity)}})};
      window.toMiddle=(p,i)=>{const s=window.stream();const section=window.stickyRow(p).querySelectorAll('.diff-hunk')[i];const r=section.getBoundingClientRect();
        s.scrollTop+=r.top-s.getBoundingClientRect().top+r.height/2};
      void 0;`);
  // Settled signals (lib/test-settled.ts): the stream is still with its rows drawn at their measured heights, and each
  // diff has read its pinned headers for where the view is now.
  const settle = async () => {
    await waitSettled(win.webContents, 'diff-stream');
    await waitSettled(win.webContents, 'pinned-headers');
  };
  // A file chosen in the tree is scrolled to and then held in place a while (components/CommitDiffStream.tsx,
  // lib/jump-retry.ts). Once the jump has put the file where it was asked, a wheel event ends the hold, as the reader's
  // own scrolling does, so a scroll of the check's own is not put back.
  const released = async () => {
    await waitSettled(win.webContents, 'diff-stream-hold');
    await js(`document.querySelector('.commit-diff-stream')?.dispatchEvent(new WheelEvent('wheel',{bubbles:true}));void 0`);
  };
  // The window has its new size, the page has heard of it, and the stream has laid out at it.
  const resized = async (width: number, height: number) => {
    // lib/resize-activity.ts listens from when it loads: load it before the resize, so its event is seen.
    await js(`import('/lib/resize-activity.ts').then(()=>true)`);
    const before = win.getContentSize();
    win.setContentSize(width, height);
    // A CI desktop can clamp the window to its screen, and X11 may do so later: the size to wait for is the one Electron
    // reports now, polled. The page has it, has had a resize event at it (unless the size did not change), and that
    // resize has settled.
    for (let i = 0; ; i++) {
      const [w, h] = win.getContentSize();
      const moved = w !== before[0] || h !== before[1];
      const done = await js<boolean>(`import('/lib/resize-activity.ts').then(m=>{const r=m.lastResize();return innerWidth===${w}&&innerHeight===${h}&&(${!moved}||(!!r&&r.width===${w}&&r.height===${h}))&&!m.isResizing()})`);
      if (done) break;
      if (i >= 400) throw Error(`The page did not settle at ${w}×${h}: ${await js<string>('JSON.stringify([innerWidth,innerHeight])')}`);
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await new Promise((r) => setTimeout(r, 40));
    }
    await settle();
  };
  // Nothing is left to read or parse for structure: every file near the still view has asked for its read, no view read
  // waits or runs, and no parse is pending. What a file shows now is what it will show.
  const structureIdle = async () => {
    await settle();
    await waitSettled(win.webContents, 'structure-reads', 30_000);
    await wait(`Promise.all([import('/lib/use-syntax-contents.ts'),import('/lib/syntax-scope-client.ts')]).then(([c,d])=>{const s=c.syntaxContents.stats();return !s.viewQueued&&!s.running&&d.definitionStats().parsing===0})`, 750);
  };
  // Queue preparation has started (it has jobs queued, or has done some), and now has nothing running: every job is
  // done, or waiting to retry.
  const preparedIdle = async () => {
    await wait(`import('/lib/inspection-cache.ts').then(m=>{const p=m.inspectionData.preparation();return p.queued+p.completed>0})`, 750);
    await wait(`import('/lib/inspection-cache.ts').then(m=>{const a=m.inspectionData.activity();return !a||a.status==='paused'})`, 750);
  };
  type Header = { offset: number; fileTop: number; height: number; stuck: boolean; label?: string; onTop: boolean; controls: string[] };
  const headers = (path: string) => js<(Header | null)[]>(`window.headers(${JSON.stringify(path)})`);
  /** Scrolls into the middle of each long hunk of `path` in turn and checks its header is pinned right under the file
   * header, with `labels[i]`, and that every other header is not. */
  const checkPinned = async (surface: string, path: string, labels: string[]) => {
    for (const [index, label] of labels.entries()) {
      await js(`window.toMiddle(${JSON.stringify(path)},${index})`);
      await settle();
      const all = await headers(path);
      const header = all[index];
      // On a miss, print the header's markup so the next failure says why.
      const markup = header?.label === label ? '' : await js<string>(`window.stickyRow(${JSON.stringify(path)}).querySelectorAll('.diff-hunk')[${index}].querySelector(':scope > [data-hunk-header]')?.outerHTML.slice(0,1500)??'none'`);
      assert.equal(header?.label, label, `${surface}: hunk ${index + 1} of ${path} keeps its header: ${JSON.stringify(all)}${markup && `\n${markup}`}`);
      assert.ok(header.stuck, `${surface}: the header is marked pinned: ${JSON.stringify(header)}`);
      assert.ok(Math.abs(header.offset + 1) <= 1, `${surface}: it sits right under the file header: ${JSON.stringify(header)}`);
      assert.ok(Math.abs(header.fileTop) <= 1, `${surface}: the file header is at the top: ${JSON.stringify(header)}`);
      assert.ok(header.onTop, `${surface}: nothing covers the pinned header`);
      assert.ok(header.controls.every((v) => v === '0'), `${surface}: a pinned header hides its expand controls: ${header.controls.join(',')}`);
      for (const [other, value] of all.entries())
        if (value && other !== index) assert.ok(!value.stuck, `${surface}: only the hunk on screen pins its header (${other}: ${JSON.stringify(value)})`);
    }
  };
  /**
   * Hunk header review: with GNOSIS_HUNK_HEADER_SHOTS=1, renders hunk headers at 1280 and 760 px in light and dark as
   * `HHSHOT <name> <base64 PNG>` lines, with what each breadcrumb folded as `HHINFO`, and skips the checks.
   */
  const hunkHeaderShots = async () => {
    const capture = async (name: string, rect: string) => {
      for (const dark of [false, true]) {
        await js(`document.documentElement.classList.toggle('dark',${dark})`);
        await settle();
        await js('document.fonts.ready');
        const r = await js<{ x: number; y: number; width: number; height: number }>(rect);
        console.log(`HHSHOT ${name}-${dark ? 'dark' : 'light'} ${(await win.webContents.capturePage(r)).toPNG().toString('base64')}`);
      }
    };
    const around = (selector: string, above = 70, below = 70) =>
      `(()=>{const s=document.querySelector('.commit-diff-stream').getBoundingClientRect();const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        const y=Math.max(Math.round(s.top),Math.round(b.top-${above}));return {x:Math.round(s.left),y,width:Math.round(s.width),height:Math.round(Math.min(b.bottom+${below},s.bottom)-y)}})()`;
    const streamTop = (height: number) =>
      `(()=>{const b=document.querySelector('.commit-diff-stream').getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(b.top),width:Math.round(b.width),height:${height}}})()`;
    const select = async (name: string) => {
      await js(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)}).click()`);
      await released();
    };
    const toTop = (selector: string, offset: number) =>
      js(`(()=>{const s=document.querySelector('.commit-diff-stream');const b=document.querySelector(${JSON.stringify(selector)});s.scrollTop+=b.getBoundingClientRect().top-s.getBoundingClientRect().top-${offset}})()`);
    const folded = (selector: string) =>
      js(`(()=>{const s=document.querySelector(${JSON.stringify(selector)}+' .diff-gap-symbol');return {chain:[...s.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent).join(' › '),folded:[...s.querySelectorAll(':scope > [data-collapsed]')].map(g=>g.textContent.replace('›','').trim()),right:s.closest('.diff-gap').querySelector('.diff-gap-controls').textContent+' | '+s.closest('.diff-gap').querySelector('.diff-gap-end')?.textContent}})()`);
    win.setContentSize(1280, 800);
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0`);
    await installSticky();
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await click('Open PR');
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='Navmesh.cs')");
    const navmesh = '.commit-stream-row[data-file="src/Navmesh.cs"] [data-hunk-header]';
    const store = '.commit-stream-row[data-file="src/store.rs"] .diff-gap[data-gap]:has(.diff-gap-gutter button):has([data-show-definition])';
    for (const [width, label] of [[1280, '1280'], [760, '760']] as const) {
      await resized(width, 800);
      // A long C# chain: whole where it fits, folded from the outside where it does not.
      await select('Navmesh.cs');
      await toTop(navmesh, 120);
      await settle();
      console.log(`HHINFO navmesh ${label}: ${JSON.stringify(await folded(navmesh))}`);
      await capture(`chain-${label}`, around(navmesh));
      // The right side, and Show whole function after the breadcrumb.
      await select('store.rs');
      await wait(`!!document.querySelector(${JSON.stringify(store)})`);
      await toTop(store, 120);
      await settle();
      console.log(`HHINFO store ${label}: ${JSON.stringify(await folded(store))}`);
      await capture(`controls-${label}`, around(store));
      // Pinned mid-hunk.
      await select('sticky.ts');
      await js(`window.toMiddle('src/sticky.ts',1)`);
      await settle();
      await capture(`pinned-${label}`, streamTop(230));
    }
    await js(`document.documentElement.classList.toggle('dark',false)`);
  };
  /**
   * File header review: with GNOSIS_FILE_HEADER_SHOTS=1, renders the sticky file header's cases in light and dark as
   * `FHSHOT <name> <base64 PNG>` lines, and its colours as `FHMETRIC <json>`, and skips the checks.
   */
  const fileHeaderShots = async () => {
    const capture = async (name: string, rect: string) => {
      for (const dark of [false, true]) {
        await js(`document.documentElement.classList.toggle('dark',${dark})`);
        await settle();
        await js('document.fonts.ready');
        const r = await js<{ x: number; y: number; width: number; height: number }>(rect);
        console.log(`FHSHOT ${name}-${dark ? 'dark' : 'light'} ${(await win.webContents.capturePage(r)).toPNG().toString('base64')}`);
      }
    };
    const streamTop = (height: number) =>
      `(()=>{const b=document.querySelector('.commit-diff-stream').getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(b.top),width:Math.round(b.width),height:${height}}})()`;
    const around = (selector: string, above = 80, below = 80) =>
      `(()=>{const s=document.querySelector('.commit-diff-stream').getBoundingClientRect();const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        const y=Math.max(Math.round(s.top),Math.round(b.top-${above}));return {x:Math.round(s.left),y,width:Math.round(s.width),height:Math.round(Math.min(b.bottom+${below},s.bottom)-y)}})()`;
    const toTop = (selector: string, offset = 140) =>
      js(`(()=>{const s=document.querySelector('.commit-diff-stream');const b=document.querySelector(${JSON.stringify(selector)});s.scrollTop+=b.getBoundingClientRect().top-s.getBoundingClientRect().top-${offset}})()`);
    const select = async (name: string) => {
      await js(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)}).click()`);
      await released();
    };
    const open = async (query: string) => {
      win.setContentSize(1280, 800);
      await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?${query}`);
      await waitForWorkbenchQueue(win.webContents);
      await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0`);
      await installSticky();
    };
    // Colours and target sizes, read as sRGB through a canvas.
    const measure = (label: string) =>
      js<Record<string, unknown>>(`(()=>{const c=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
        const rgb=v=>{if(!v)return null;c.clearRect(0,0,1,1);c.fillStyle='#000';c.fillStyle=v;c.fillRect(0,0,1,1);const d=c.getImageData(0,0,1,1).data;return '#'+[d[0],d[1],d[2]].map(n=>n.toString(16).padStart(2,'0')).join('')};
        const q=s=>document.querySelector(s);const color=s=>q(s)?rgb(getComputedStyle(q(s)).color):null;const bg=s=>q(s)?rgb(getComputedStyle(q(s)).backgroundColor):null;
        const hit=(s,pseudo)=>{const e=q(s);if(!e)return null;const r=e.getBoundingClientRect();const a=getComputedStyle(e,'::after');
          const inset=a.content&&a.content!=='none'?parseFloat(a.top)||0:0;return {w:Math.round(r.width),h:Math.round(r.height),hitH:Math.round(r.height-2*inset),hitW:Math.round(r.width-2*(parseFloat(a.left)||0))}};
        const box=q('.changes-file-actions input[type=checkbox]');
        return {label:${JSON.stringify(label)},file:bg('.changes-file-header'),hunk:bg('.diff-gap[data-hunk-header]'),added:color('.diff-gap-added'),deleted:color('.diff-gap-deleted'),
          outline:box?rgb(getComputedStyle(q('[data-viewed-next]')).borderTopColor):null,checkbox:box?rgb(getComputedStyle(box).borderTopColor):null,
          chevron:hit('.diff-gap-gutter .diff-context-button'),crumb:hit('button.diff-gap-crumb'),viewed:hit('.changes-file-actions label'),
          viewedTop:box?Math.round(q('.changes-file-actions label').getBoundingClientRect().top-q('[data-viewed-next]').getBoundingClientRect().top):null,
          viewedMid:box?Math.round((q('.changes-file-actions label').getBoundingClientRect().top+q('.changes-file-actions label').getBoundingClientRect().bottom)/2-(q('[data-viewed-next]').getBoundingClientRect().top+q('[data-viewed-next]').getBoundingClientRect().bottom)/2):null}})()`);
    const metric = async (label: string) => console.log(`FHMETRIC ${JSON.stringify(await measure(label))}`);

    // ── Pinned mid-hunk, before and after the reader crosses into the second function ──
    await open('pr-summary&syntax-scope&syntax-span');
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await click('Open PR');
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='span.ts')");
    await select('span.ts');
    for (const [name, line] of [['pinned-alpha', 30], ['pinned-beta', 100]] as const) {
      await js(`(()=>{const section=window.stickyRow('src/span.ts').querySelector('.diff-hunk');
        window.deepAll('[data-line]',section).find(e=>e.dataset.line==='${line}'&&e.dataset.lineType!=='change-deletion'&&e.getBoundingClientRect().height>0).scrollIntoView({block:'start',behavior:'instant'})})()`);
      await settle();
      await capture(name, streamTop(200));
    }
    // ── A hunk header with what it changes, and a top-level hunk ──
    await select('store.rs');
    await toTop('.commit-stream-row[data-file="src/store.rs"] .diff-gap[data-hunk-header]:has(.diff-gap-counts)', 120);
    await settle();
    await capture('counts', around('.commit-stream-row[data-file="src/store.rs"] .diff-gap[data-hunk-header]:has(.diff-gap-counts)', 60, 60));
    await metric('store.rs');
    await select('imports.ts');
    await toTop('.commit-stream-row[data-file="src/imports.ts"] .diff-gap[data-hunk-header]', 120);
    await settle();
    await capture('top-level', around('.commit-stream-row[data-file="src/imports.ts"] .diff-gap[data-hunk-header]', 60, 60));
    // ── A file boundary in a single PR: the trailing bar, the space, the next file ──
    const trailing = '.commit-stream-row .diff-gap[data-trailing]';
    await js(`document.querySelector(${JSON.stringify(trailing)}).closest('.commit-stream-row').setAttribute('data-shot-boundary','')`);
    await toTop(`.commit-stream-row[data-shot-boundary] .diff-gap[data-trailing]`, 260);
    await settle();
    await capture('file-boundary', around(`.commit-stream-row[data-shot-boundary] .diff-gap[data-trailing]`, 100, 160));
    // ── Keyboard focus on the Viewed checkbox ──
    await select('worker.ts');
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const r=window.stickyRow('src/worker.ts');s.scrollTop+=r.getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await settle();
    // A key press makes the focus below a keyboard one (:focus-visible); the focus waits until the page has had it.
    await js(`window.__shiftUp=false;addEventListener('keyup',e=>{if(e.key==='Shift')window.__shiftUp=true},{capture:true,once:true});void 0`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
    await wait('window.__shiftUp');
    await js(`window.stickyRow('src/worker.ts').querySelector('.changes-file-actions input[type=checkbox]').focus({preventScroll:true})`);
    await capture('focus-viewed', streamTop(120));
    await metric('worker.ts');
    await js('document.activeElement.blur()');
    // ── Narrow, pinned, with the Ask icon ──
    await resized(760, 800);
    await select('sticky.ts');
    await js(`window.toMiddle('src/sticky.ts',1)`);
    await settle();
    await capture('narrow-pinned', streamTop(220));
    // ── A stack's combined view: each file names the PRs that changed it, with their commits ──
    await open('pr-summary&syntax-scope');
    // The fixture has no combined comparison: this one is store.rs from the root PR, and worker.ts from every PR.
    await js(`(()=>{const source=window.electronAPI.getPrChanges;
      window.electronAPI.getStackChanges=async(subject)=>{const snapshots=await Promise.all(subject.members.map(m=>source(m.url)));const root=snapshots[0],tip=snapshots.at(-1);
        const files=root.files.filter(f=>f.path==='src/store.rs'||f.path==='src/worker.ts');
        const sources={'src/store.rs':[subject.members[0].url],'src/worker.ts':subject.members.map(m=>m.url)};
        return {version:1,url:tip.url,metadata:{...tip.metadata,baseSha:root.metadata.baseSha,baseBranch:root.metadata.baseBranch},comparisonBase:root.metadata.baseSha,fetchedAt:Date.now(),files,
          stackComparison:{key:'b'.repeat(64),subjectId:subject.id,members:snapshots.map(s=>({metadata:s.metadata,comparisonBase:s.comparisonBase})),fileSources:sources}}};})()`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('bounded command queue')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open stack')");
    await click('Open stack');
    await wait("!!document.querySelector('.pr-overview-tabs')");
    await click('Changes');
    await wait("!!document.querySelector('.commit-diff-stream .changes-file-header')", 500);
    await wait("!!document.querySelector('.stack-changes-switch')", 500);
    await js("[...document.querySelectorAll('.stack-changes-switch button')].find(b=>b.textContent.trim()==='Combined').click()");
    await wait("!!document.querySelector('.stack-comparison-context')", 500);
    await released();
    await settle();
    console.log('HHINFO combined:', JSON.stringify(await js(`({switch:document.querySelector('.stack-changes-switch')?.textContent,pressed:document.querySelector('.stack-changes-switch [aria-pressed=true]')?.textContent,
      rows:[...document.querySelectorAll('.commit-stream-row')].slice(0,3).map(r=>({file:r.dataset.file,context:r.querySelector('.changes-file-context')?.textContent??null}))})`)));
    await wait("!!document.querySelector('.changes-file-context .changes-source-pr')", 500);
    await released();
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const r=document.querySelector('.commit-stream-row[data-file*="worker.ts"]')??document.querySelector('.commit-stream-row');s.scrollTop+=r.getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await settle();
    await capture('combined-chips', around('.commit-stream-row[data-file*="worker.ts"] .changes-file-context', 40, 90));
    await js(`document.documentElement.classList.toggle('dark',false)`);
  };
  /**
   * Structure load on a large PR (`?syntax-large`, tests/fixtures/syntax-large.ts): 168 files in six languages, some
   * 2,400 lines, some deleting lines, none prepared. Reads take `latency` ms (±50%), as GitHub's would. From the click
   * on Changes, it times the first file's breadcrumbs; once they show, while prefetch still reads and parses,
   * it jumps to a file mid-PR and times its breadcrumbs from the click on it; and it counts the files whose after side
   * is parsed 2, 5 and 10 s after the click. Each file's steps come from lib/structure-trace.ts.
   */
  const structureLoad = async (latency: number, workers?: 1 | 2) => {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-large`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      window.blockPrepare=true;window.latency=${latency};
      const large=p=>p.startsWith('src/large/');
      // timing-ok: latency (simulated read latency that no check waits on)
      const slow=async read=>{await new Promise(r=>setTimeout(r,window.latency*(0.5+Math.random())));return read()};
      for(const name of ['getPrChangeFile','getPrChangeFileAfter']){const read=window.electronAPI[name];window.electronAPI[name]=async(r,...rest)=>{
        if(!large(r.path))return read(r,...rest);
        if(rest[0]&&window.blockPrepare)throw Error('This file is too large to preview. Open it on GitHub.');
        return slow(()=>read(r,...rest))}}
      window.treeClick=async name=>{const item=()=>window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===name);
        const first=window.deepAll('[role=treeitem]')[0];let box=first?.parentElement;while(box&&box.scrollHeight<=box.clientHeight)box=box.parentElement;
        // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
        if(box)box.scrollTop=0;for(let i=0;i<80&&!item()&&box;i++){box.scrollTop+=200;await new Promise(r=>requestAnimationFrame(r))}
        const target=item();if(!target)throw Error('Missing tree item '+name);window.clickAt=performance.now();target.click()};
      // Each large file's first frame with parsed breadcrumbs, and whether it ever showed Loading structure….
      window.appear={};window.loadingShown={};
      // timing-ok: measure (the first frame each file shows its breadcrumbs in)
      const watch=()=>{for(const row of document.querySelectorAll('.commit-stream-row[data-file^="src/large/"]')){const p=row.dataset.file;
        if(!window.loadingShown[p]&&row.querySelector('[data-structure=loading]'))window.loadingShown[p]=performance.now();
        if(window.appear[p]===undefined&&row.querySelector('.diff-gap-scope:not([data-provisional]) .diff-gap-symbol'))window.appear[p]=performance.now()}
        requestAnimationFrame(watch)};requestAnimationFrame(watch);
      void 0;`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await click('Open PR');
    // Queue preparation tries the large files and is refused (blockPrepare); its reads are over before they are forgotten.
    await preparedIdle();
    // About the 90th of 168 files in diff order (api, core, server, Services, tools, web): mid-PR, and C#.
    const MID = 'src/large/Services/f048.cs';
    // Reads refused while the queue prepared (the predicted next PR's warm-up among them) are forgotten, so every
    // large file starts unread and unrefused.
    await js(`(async()=>{(await import('/lib/inspection-cache.ts')).inspectionFiles.clear();(await import('/lib/use-syntax-contents.ts')).syntaxContents.forget();
      (await import('/lib/structure-trace.ts')).clearStructureTraces();
      ${workers ? `(await import('/lib/syntax-scope-client.ts')).setSyntaxWorkerSplit?.(${workers === 2})` : ''}})()`);
    const t0 = await js<number>(`(()=>{window.blockPrepare=false;const t=performance.now();
      const e=[...document.querySelectorAll('button')].find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()==='Changes'||e.getAttribute('aria-label')==='Changes'));
      e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click();return t})()`);
    // The first large file in the stream is the one the reader sees first.
    await wait(`document.querySelector('.commit-stream-row[data-file^="src/large/"]')`, 500);
    const FIRST = await js<string>(`document.querySelector('.commit-stream-row[data-file^="src/large/"]').dataset.file`);
    const debug = async (path: string) =>
      console.log(
        'STRUCTURE DEBUG',
        path,
        JSON.stringify(
          await js(`(async()=>{const t=(await import('/lib/structure-trace.ts')).structureTraces();const c=(await import('/lib/use-syntax-contents.ts')).syntaxContents.stats();
            const p=${JSON.stringify(path)};const row=document.querySelector('.commit-stream-row[data-file="'+p+'"]');
            return {now:performance.now(),trace:Object.entries(t).filter(([k])=>k.includes(p)),reads:c.log.filter(e=>e.key.includes(p)),running:c.running,queued:c.queued,
              row:!!row,note:row?.querySelector('[data-structure]')?.textContent,provisional:row?.querySelectorAll('.diff-gap-scope[data-provisional]').length,scopes:row?.querySelectorAll('.diff-gap-scope').length}})()`)
        )
      );
    try {
      await wait(`window.appear[${JSON.stringify(FIRST)}]!==undefined`, 500);
    } catch (error) {
      await debug(FIRST);
      throw error;
    }
    // The jump comes as soon as the first file has its breadcrumbs, while prefetch still reads and parses the rest.
    await js(`window.treeClick('f048.cs')`);
    // From the click on the file in the tree; finding it in the virtualized tree takes the test a few frames before.
    const tJump = await js<number>('window.clickAt');
    try {
      await wait(`window.appear[${JSON.stringify(MID)}]!==undefined`, 500);
    } catch (error) {
      await debug(MID);
      throw error;
    }
    // Prefetch done: nothing queued, read or parsed any more, however long a slow runner takes. The counts at 2, 5 and
    // 10 s are read from the traces' own times, and the spread over frames from every file that resolved.
    // Idle is also true for a moment between a read ending and its parse being asked for: idle again once every file near
    // the view has asked for what it needs (`structure-reads`) is done.
    const prefetchIdle = `Promise.all([import('/lib/use-syntax-contents.ts'),import('/lib/syntax-scope-client.ts')]).then(([c,d])=>{const s=c.syntaxContents.stats();return !s.queued&&!s.running&&d.definitionStats().parsing===0})`;
    try {
      await wait(prefetchIdle, 1500);
      await waitSettled(win.webContents, 'diff-stream', 30_000);
      await waitSettled(win.webContents, 'structure-reads', 30_000);
      await wait(prefetchIdle, 1500);
    } catch (error) {
      await debug(MID);
      throw error;
    }
    type Trace = Record<string, number | string | undefined>;
    const data = await js<{ traces: Record<string, Trace>; appear: Record<string, number | undefined>; loading: Record<string, number> }>(
      `(async()=>({traces:(await import('/lib/structure-trace.ts')).structureTraces(),appear:window.appear,loading:window.loadingShown}))()`
    );
    const byPath = new Map<string, Trace>();
    for (const [key, trace] of Object.entries(data.traces)) {
      const path = (JSON.parse(key) as string[])[1];
      if (path.startsWith('src/large/')) byPath.set(path, trace);
    }
    const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
    const phases = (path: string, start: number) => {
      const t = byPath.get(path) ?? {};
      const readStart = num(t.readStart), readEnd = num(t.readEnd), posted = num(t.parsePosted), done = num(t.parseDone);
      const worker = (num(t.workerWait) ?? 0) + (num(t.load) ?? 0) + (num(t.parse) ?? 0) + (num(t.query) ?? 0);
      const at = (value: number | undefined) => (value === undefined ? undefined : Math.max(start, value));
      const span = (from: number | undefined, to: number | undefined) => (from === undefined || to === undefined ? undefined : Math.round(Math.max(0, to - from)));
      return {
        total: span(start, data.appear[path]),
        beforeRead: span(start, at(readStart)),
        read: span(at(readStart), at(readEnd)),
        toWorker: span(at(readEnd), at(posted)),
        workerQueue: done !== undefined && done > start ? Math.round(num(t.workerWait) ?? 0) : 0,
        passedBy: done !== undefined && done > start ? (num(t.passedBy) ?? 0) : 0,
        parse: done !== undefined && done > start ? Math.round(worker - (num(t.workerWait) ?? 0)) : 0,
        message: done !== undefined && done > start && posted !== undefined ? Math.round(Math.max(0, done - Math.max(start, posted) - worker)) : 0,
        before: span(at(done), at(num(t.beforeDone))),
        react: span(at(Math.max(done ?? 0, num(t.beforeDone) ?? 0)), data.appear[path]),
        tier: t.tier,
        steps: Object.fromEntries(Object.entries(t).map(([name, value]) => [name, typeof value === 'number' && name !== 'workerWait' && name !== 'load' && name !== 'parse' && name !== 'query' ? Math.round(value - start) : value])),
      };
    };
    const resolved = (ms: number) =>
      [...byPath.values()].filter((t) => {
        const done = num(t.parseDone);
        return done !== undefined && done - t0 <= ms;
      }).length;
    const doneTimes = [...byPath.values()].map((t) => num(t.parseDone)).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    return {
      first: phases(FIRST, t0),
      mid: phases(MID, tJump),
      resolved: { '2s': resolved(2000), '5s': resolved(5000), '10s': resolved(10_000) },
      lastParse: doneTimes.length ? Math.round(doneTimes[doneTimes.length - 1] - t0) : undefined,
      parsed: doneTimes.length,
      // Distinct frames (16 ms) in which files resolved: one frame for all of them would be "all at once".
      frames: new Set(doneTimes.map((v) => Math.floor(v / 16))).size,
      // Files whose "Loading structure…" showed for under 150 ms before their breadcrumbs came: it waits 150 ms to show,
      // and fades in, so these are faint.
      loadingFlashes: Object.keys(data.loading).filter((p) => data.appear[p] !== undefined && data.appear[p] - data.loading[p] < 150).length,
      firstPath: FIRST,
      // The renderer's memory, with its workers, once the PR has loaded.
      memoryMB: Math.round(
        (app.getAppMetrics().find((metric) => metric.pid === win.webContents.getOSProcessId())?.memory.workingSetSize ?? 0) / 1024
      ),
    };
  };
  const percentile = (values: number[], p: number) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  };
  try {
    // GNOSIS_STRUCTURE_BENCH=<runs> times the large PR that many times at GitHub-like and cached read latencies, prints
    // the numbers, and skips the checks.
    if (process.env.GNOSIS_STRUCTURE_BENCH) {
      const runs = Number(process.env.GNOSIS_STRUCTURE_BENCH) || 5;
      // GNOSIS_STRUCTURE_WORKERS=1,2 compares one parse worker with two.
      const pools = (process.env.GNOSIS_STRUCTURE_WORKERS ?? '').split(',').filter(Boolean).map(Number) as (1 | 2)[];
      for (const [latency, workers] of [200, 5].flatMap((latency) => (pools.length ? pools : [undefined]).map((workers) => [latency, workers] as const))) {
        const results: Awaited<ReturnType<typeof structureLoad>>[] = [];
        for (let i = 0; i < runs; i++) {
          const result = await structureLoad(latency, workers);
          console.log(`BENCH run latency=${latency} workers=${workers ?? 'default'} ${JSON.stringify(result)}`);
          results.push(result);
        }
        const stat = (pick: (r: (typeof results)[number]) => number | undefined) => {
          const values = results.map(pick).filter((v): v is number => v !== undefined);
          return { p50: percentile(values, 50), p95: percentile(values, 95) };
        };
        console.log(
          `BENCH summary latency=${latency} workers=${workers ?? 'default'} ${JSON.stringify({
            first: stat((r) => r.first.total),
            mid: stat((r) => r.mid.total),
            resolved2s: stat((r) => r.resolved['2s']),
            resolved5s: stat((r) => r.resolved['5s']),
            resolved10s: stat((r) => r.resolved['10s']),
            lastParse: stat((r) => r.lastParse),
            firstWorkerQueue: stat((r) => r.first.workerQueue),
            midWorkerQueue: stat((r) => r.mid.workerQueue),
            memoryMB: stat((r) => r.memoryMB),
          })}`
        );
      }
      return;
    }
    if (!process.env.GNOSIS_HUNK_HEADER_SHOTS && !process.env.GNOSIS_FILE_HEADER_SHOTS) {
      // ═══ A large PR: structure shows nearest the reader first, file by file ═══
      // Once, with reads from main's cache: every file is read within a second and parses pile up in the worker, which
      // is where scheduling matters. GNOSIS_STRUCTURE_BENCH also times GitHub-like reads.
      {
        const latency = 5;
        const large = await structureLoad(latency);
        console.log(`Large PR, reads of ${latency} ms: ${JSON.stringify(large)}`);
        assert.ok(
          large.first.total !== undefined && large.lastParse !== undefined && large.first.total < large.lastParse,
          `The first file's breadcrumbs show before prefetch has parsed every file (${large.first.total} ms, last parse ${large.lastParse} ms)`
        );
        // Scheduling, asserted on the worker's order: it counts the jobs of a lower tier (prefetched files, comparisons,
        // moved-symbol prints) that started while the file waited. Time in the queue also counts the parse that was
        // running and other files on screen, and grows on a slow runner, so it is only reported.
        assert.equal(large.first.passedBy, 0, `The first file's parse does not wait behind prefetched ones (${large.first.passedBy} lower-tier jobs went first)`);
        assert.equal(large.mid.passedBy, 0, `Nor does the file jumped to (${large.mid.passedBy} lower-tier jobs went first)`);
        assertPerf(`syntax scope: the first file's parse in the worker queue, reads of ${latency} ms`, large.first.workerQueue, perfBudget(400));
        assertPerf(`syntax scope: the jumped-to file's parse in the worker queue, reads of ${latency} ms`, large.mid.workerQueue, perfBudget(400));
      }
    }
    if (process.env.GNOSIS_HUNK_HEADER_SHOTS) {
      await hunkHeaderShots();
      return;
    }
    if (process.env.GNOSIS_FILE_HEADER_SHOTS) {
      await fileHeaderShots();
      return;
    }
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope`);
    await waitForWorkbenchQueue(win.webContents);
    // What the system asks for, without the emulation: hosted macOS and Windows runners report reduce.
    await motion('system');
    console.log('The system reports prefers-reduced-motion: reduce:', await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`));
    await motion('no-preference');
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      window.__longTasks=[];
      window.__longTaskObserver=new PerformanceObserver(l=>{for(const e of l.getEntries())window.__longTasks.push({start:e.startTime,duration:e.duration})});window.__longTaskObserver.observe({type:'longtask'});
      window.row=p=>document.querySelector('.commit-stream-row[data-file="'+p+'"]');
      window.lineTexts=p=>window.deepAll('[data-line]',window.row(p)).map(e=>e.textContent);
      // Breadcrumbs from parsed definitions; provisional ones, from the patch's hunk headers, are listed apart.
      window.symbols=p=>[...(window.row(p)?.querySelectorAll('.diff-gap-scope:not([data-provisional]) .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));
      window.provisional=p=>[...(window.row(p)?.querySelectorAll('.diff-gap-scope[data-provisional] .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));
      window.structureNote=p=>[...(window.row(p)?.querySelectorAll('[data-structure]')??[])].map(e=>e.dataset.structure+': '+e.textContent.trim());
      window.firstLineInView=top=>{
        const view=document.querySelector('.commit-diff-stream').getBoundingClientRect();
        for(const host of document.querySelectorAll('.commit-stream-row .changes-diff .diff-hunk > diffs-container')){
          const b=host.getBoundingClientRect();if(b.bottom<top||b.top>view.bottom||!b.height)continue;
          const line=[...(host.shadowRoot?.querySelectorAll('[data-line]')??[])].find(e=>{const r=e.getBoundingClientRect();return r.height>0&&r.top>=top});
          if(line)return line;
        }
      };
      // Reads the reader's view makes: none of these files may be read for their scopes.
      window.reads=[];window.afterReads=[];window.afterKeys=[];window.prepared=new Set();
      {const read=window.electronAPI.getPrChangeFile;window.electronAPI.getPrChangeFile=async(r,...rest)=>{if(!rest[0])window.reads.push(r.path);const value=await read(r,...rest);window.prepared.add(r.path);return value};}
      {const read=window.electronAPI.getPrChangeFileAfter;window.electronAPI.getPrChangeFileAfter=async(r,...rest)=>{window.afterReads.push(r.path);window.afterKeys.push(r.url+" "+r.path);return read(r,...rest)};}
      // Parse requests are held until released, so the suite can see the diff before and after its scopes arrive.
      window.held=[];window.holding=true;
      {const post=Worker.prototype.postMessage;Worker.prototype.postMessage=function(message,...rest){
        if(window.holding&&message&&message.type==='definitions'){window.held.push(()=>post.call(this,message,...rest));return}
        return post.call(this,message,...rest)};}
      window.release=()=>{window.holding=false;for(const send of window.held.splice(0))send()};
      void 0;`);
    // Contents and definitions the predicted next PR warmed while the page loaded leave, so the checks below see
    // scopes arrive.
    await js(
      "(async()=>{(await import('/lib/inspection-cache.ts')).inspectionFiles.clear();(await import('/lib/syntax-scope-client.ts')).clearDefinitions()})()"
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()"
    );
    await click('Open PR');
    // Queue preparation reads both sides of each file in the background; scopes use only what it read.
    await wait(`${JSON.stringify(PATHS)}.every(p=>window.prepared.has(p))`, 500);
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='scope.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='scope.ts').click()");
    const scope = "window.row('src/scope.ts')";
    await wait(`(${scope}?.querySelectorAll('.diff-gap[data-gap]').length??0)>=4`);
    await wait('window.held.length>0');
    // Before scopes arrive, the diff is today's: three lines of context and no symbols. These hunk headers carry no
    // text, so each hunk's provisional location is blank, beside a quiet "Loading structure…".
    assert.deepEqual(await js('window.symbols("src/scope.ts")'), []);
    await wait(`window.provisional('src/scope.ts').length>=4`);
    assert.deepEqual(await js('window.provisional("src/scope.ts")'), Array(4).fill(''));
    assert.ok(
      (await js<string[]>('window.structureNote("src/scope.ts")')).every((note) => note === 'loading: Loading structure…'),
      'Loading structure… while the parse is pending'
    );
    const signature = 'export function resolvePaths(root: string, names: string[]): string[] {';
    assert.ok(
      !(await js<string[]>('window.lineTexts("src/scope.ts")')).includes(signature),
      'resolvePaths starts outside the patch context'
    );

    // ── Scroll: scopes arrive and resolvePaths opens whole while the reader is further down the file ──
    // The tree's jump holds the file in place a while; scroll after it lets go.
    await released();
    // The scroll below is measured from the second gap's bar, so the first two hunks must have laid out their lines
    // first: lines that come after the scroll push the bar down by their height. On Windows the first hunk then filled
    // the place read below, its fourth line (resolvePaths' result.push) the first in view (#447).
    // Laid out: both hunks have lines with a height, and the diffs near the view have taken their real heights
    // (lib/diff-heights.ts), so no line still to come pushes the bar down.
    await wait(`(()=>{const row=${scope};const hunks=[...(row?.querySelectorAll('.diff-hunk > diffs-container')??[])].slice(0,2);
      return hunks.length===2&&!!row.querySelector('.diff-gap[data-gap="1"]')&&hunks.every(h=>[...(h.shadowRoot?.querySelectorAll('[data-line]')??[])].some(l=>l.getBoundingClientRect().height>0))})()`);
    await waitDiffLayout(win.webContents);
    await settle();
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const bar=${scope}.querySelector('.diff-gap[data-gap="1"]');
      s.scrollTop+=bar.getBoundingClientRect().top-s.getBoundingClientRect().top-10})()`);
    await settle();
    await js(`(()=>{const top=document.querySelector('.commit-diff-stream').getBoundingClientRect().top;
      window.anchor=window.firstLineInView(top+60);window.anchorTop=window.anchor.getBoundingClientRect().top;
      window.focused=document.activeElement})()`);
    const anchorText = await js<string>('window.anchor.textContent');
    const barAt = await js<number>(
      `Math.round(${scope}.querySelector('.diff-gap[data-gap="1"]').getBoundingClientRect().top-document.querySelector('.commit-diff-stream').getBoundingClientRect().top)`
    );
    assert.match(anchorText, /total/, `The line in view is in the method below resolvePaths: ${anchorText} (the second gap's bar is ${barAt}px below the top, scrolled to 10px)`);
    await js('window.__longTasks=[];window.t0=performance.now();window.release()');
    await wait(`window.symbols('src/scope.ts').length>=4`);
    assert.deepEqual(await js('window.provisional("src/scope.ts")'), [], 'Parsed definitions replace the provisional crumbs');
    assert.deepEqual(await js('window.structureNote("src/scope.ts")'), [], 'Nothing is loading');
    await wait(`window.lineTexts('src/scope.ts').includes(${JSON.stringify(signature)})`);
    await settle();
    const shift = await js<number>(
      'window.anchor.isConnected?Math.round(window.anchor.getBoundingClientRect().top-window.anchorTop):NaN'
    );
    assert.equal(shift, 0, `The line in view (${anchorText}) stays put when resolvePaths opens above it`);
    assert.ok(await js<boolean>('document.activeElement===window.focused'), 'Focus stays where it was');

    // ── Each hunk's bar is a breadcrumb of the file and the definitions around the hunk ──
    const scopeCrumbs = [
      'function resolvePaths()',
      'class StoreBridge › flush()',
      'function migrate()',
      'describe "resolvePaths" › it "joins names"',
    ];
    assert.deepEqual(await js('window.symbols("src/scope.ts")'), scopeCrumbs);
    assert.deepEqual(
      await js(`[...${scope}.querySelectorAll('.diff-gap-symbol')].map(e=>e.getAttribute('aria-label'))[1]`),
      'In scope.ts, class StoreBridge, function flush',
      'The accessible label reads the whole chain'
    );
    assert.equal(
      await js(`${scope}.querySelectorAll('.diff-gap-symbol')[1].querySelector('[data-innermost]').textContent`),
      'flush()',
      'The innermost crumb is marked for the text colour'
    );
    // Short definitions are whole: resolvePaths and the test.
    const lines = await js<string[]>('window.lineTexts("src/scope.ts")');
    assert.ok(lines.includes(signature) && lines.includes('}'), 'resolvePaths is whole');
    assert.ok(!lines.includes('// Scope fixture for #393.'), 'Lines above resolvePaths stay hidden');
    assert.ok(lines.includes("  it('joins names', () => {"), 'The it test is whole');
    const actions = () =>
      js<string[]>(`[...${scope}.querySelectorAll('[data-show-definition]')].map(b=>b.textContent.trim())`);
    assert.deepEqual(await actions(), ['Show whole function', 'Show function signature']);
    await js(`${scope}.scrollIntoView({block:'start'})`);
    await shot('scope-headers', '.commit-stream-row[data-file="src/scope.ts"]');

    // ── Show whole function ──
    assert.ok(!(await js<string[]>('window.lineTexts("src/scope.ts")')).includes('  flush(): number {'));
    await js(
      `[...${scope}.querySelectorAll('[data-show-definition]')].find(b=>b.textContent.includes('whole function')).click()`
    );
    await wait(`window.lineTexts('src/scope.ts').includes('  flush(): number {')`);
    const flush = await js<string[]>('window.lineTexts("src/scope.ts")');
    for (const text of ['    let total = 0;', '    total += 0;', '    total += 59;', '    return total;'])
      assert.ok(flush.includes(text), `flush shows ${text}`);
    assert.ok(!flush.includes('export const between0 = 0;'), 'Lines past the method stay hidden');
    // ── Past the cap: the signature only ──
    await js(
      `[...${scope}.querySelectorAll('[data-show-definition]')].find(b=>b.textContent.includes('signature')).click()`
    );
    await wait(`window.lineTexts('src/scope.ts').includes('export function migrate(version: number): number {')`);
    const migrate = await js<string[]>('window.lineTexts("src/scope.ts")');
    assert.ok(
      !migrate.includes('  version = version + 0;'),
      'The body between the signature and the hunk stays hidden'
    );
    assert.ok(migrate.includes('  version = version + 117;'), 'The hunk keeps its context');
    assert.deepEqual(await actions(), [], 'Nothing is left to show');
    assert.deepEqual(
      await js('window.symbols("src/scope.ts")'),
      scopeCrumbs,
      'The pinned signature has no header of its own'
    );
    await js(`${scope}.querySelector('[data-scope-kind]')?.scrollIntoView({block:'center'})`);
    await shot('scope-revealed', '.commit-stream-row[data-file="src/scope.ts"]');

    // ── Rust ──
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='store.rs').click()");
    await wait(`window.symbols('src/store.rs').length>=5`);
    assert.deepEqual(await js('window.symbols("src/store.rs")'), [
      'impl StoreBridge',
      'impl StoreBridge › fn save',
      'trait Bridge',
      'fn cleanup',
      'mod tests › fn saves_items',
    ]);
    const store = "window.row('src/store.rs')";
    assert.deepEqual(
      await js(`[...${store}.querySelectorAll('[data-show-definition]')].map(b=>b.textContent.trim())`),
      ['Show whole impl block', 'Show whole function']
    );
    // Clicking a crumb reveals its definition: the impl block around save(), whole, which holds all of save().
    assert.ok(!(await js<string[]>('window.lineTexts("src/store.rs")')).includes('        let step_20 = value + 20;'));
    await js(
      `[...${store}.querySelectorAll('.diff-gap-symbol')[1].querySelectorAll('button[data-crumb]')].find(b=>b.textContent==='impl StoreBridge').click()`
    );
    await wait(
      `window.lineTexts('src/store.rs').includes('    pub fn save(&mut self, key: &str, value: u32) -> bool {')`
    );
    for (const text of ['        let step_0 = value + 0;', '        let step_20 = value + 20;'])
      assert.ok((await js<string[]>('window.lineTexts("src/store.rs")')).includes(text), `The impl shows ${text}`);
    assert.ok(
      !(await js<string[]>(`[...${store}.querySelectorAll('[data-show-definition]')].map(b=>b.textContent.trim())`)).includes('Show whole function'),
      'Nothing of save() is left to show'
    );
    await js(`${store}.scrollIntoView({block:'start'})`);
    await shot('store-headers', '.commit-stream-row[data-file="src/store.rs"]');

    // ── A file without a grammar is unchanged ──
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='notes.rb').click()");
    const notes = "window.row('src/notes.rb')";
    await wait(
      `(${notes}?.querySelectorAll('.diff-gap[data-gap]').length??0)>=2&&window.lineTexts('src/notes.rb').length>0`
    );
    // Nothing is read or parsed for it: once structure is idle, no breadcrumb is still on its way.
    await structureIdle();
    assert.equal(await js<number>(`${notes}.querySelectorAll('.diff-gap-scope,[data-show-definition]').length`), 0);
    assert.deepEqual(
      await js(`[...${notes}.querySelectorAll('.diff-gap[data-gap]')].map(e=>e.getAttribute('aria-label'))`),
      ['19 lines hidden', '18 lines hidden'],
      'The bars are as before'
    );
    assert.ok(
      !(await js<string[]>('window.lineTexts("src/notes.rb")')).includes('NOTE_0 = 0'),
      'Only the patch lines show'
    );

    // ── The 3,000-line file parses in the worker ──
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='large.ts').click()");
    await wait(`window.symbols('src/large.ts').includes('function generated500()')`);
    // Imports at the file's first lines sit outside every definition and have no gap bar above them: the hunk still
    // shows where it is, as the file alone; the hunk inside total() shows its function.
    await wait(`window.symbols('src/imports.ts').length>=2`);
    assert.deepEqual(await js('window.symbols("src/imports.ts")'), ['top level', 'function total()'], 'Top-level changes say so');
    // C# (Unity): the hunk inside Update() names its namespace, class and method.
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='Navmesh.cs').click()");
    await wait(`window.symbols('src/Navmesh.cs').length>=1`);
    console.log('C# breadcrumb:', await js('window.symbols("src/Navmesh.cs")'));
    assert.match((await js<string[]>('window.symbols("src/Navmesh.cs")')).at(-1) ?? '', /class Navmesh › Update\(\)$/);
    const timings = await js<
      { key: string; language: string; parse: number; query: number; load?: number; characters: number }[]
    >("(async()=>(await import('/lib/syntax-scope-client.ts')).syntaxTimings.map(t=>({...t})))()");
    console.log(
      'Worker parse timings:',
      JSON.stringify(
        timings.map((t) => ({
          file: (JSON.parse(t.key.replace(/:(after|before)$/, '')) as string[])[1],
          side: /:(after|before)$/.exec(t.key)?.[1],
          language: t.language,
          characters: t.characters,
          parse: Math.round(t.parse * 10) / 10,
          query: Math.round(t.query * 10) / 10,
          load: t.load && Math.round(t.load),
        }))
      )
    );
    // A fresh parse of the large file, timed from the page, with nothing else running.
    await structureIdle();
    const fresh = await js<{ elapsed: number; posting: number; definitions: number; worker: boolean; parserOnPage: string[]; tasks: number[] }>(`(async()=>{
      const client=await import('/lib/syntax-scope-client.ts');
      const text=(await window.electronAPI.getPrChangeFile({url:'x',path:'src/large.ts',baseSha:'a',headSha:'b'},true)).after.content;
      window.__longTasks=[];const t0=performance.now();
      const pending=client.readDefinitions({key:'fresh-large',url:'test:fresh',language:'typescript',text});
      const posting=performance.now()-t0;
      const definitions=await pending;const elapsed=performance.now()-t0;
      // The task that delivered the parse has ended once a later task runs: its long task, if any, is in the observer's
      // buffer, which takeRecords empties without waiting for the observer's callback.
      await new Promise(r=>setTimeout(r));
      for(const e of window.__longTaskObserver.takeRecords())window.__longTasks.push({start:e.startTime,duration:e.duration});
      client.forgetDefinitions(new Set(['test:fresh']));
      const timing=client.syntaxTimings.find(t=>t.key==='fresh-large');
      const parserOnPage=performance.getEntriesByType('resource').filter(e=>/tree-sitter/i.test(e.name)).map(e=>e.name);
      return {elapsed,posting,definitions:definitions.length,worker:!!timing&&timing.parse>0,parserOnPage,tasks:window.__longTasks.filter(t=>t.start>=t0-5).map(t=>Math.round(t.duration))}})()`);
    console.log(
      'Fresh 3,000-line parse from the page:',
      JSON.stringify({ ...fresh, elapsed: Math.round(fresh.elapsed), posting: Math.round(fresh.posting * 10) / 10 })
    );
    assert.equal(fresh.definitions, 1000);
    // Off the main thread: the worker answered with its own timing, and the page never loaded the parser.
    assert.ok(fresh.worker, 'The parse ran in the syntax worker');
    assert.deepEqual(fresh.parserOnPage, [], 'The page itself loads no tree-sitter code');
    assertPerf('syntax scope: long tasks on the main thread while a 3,000-line file parses', fresh.tasks.length, 0, { unit: 'long tasks', detail: JSON.stringify(fresh.tasks) });

    // ── Pinned hunk headers (#395) ──
    await installSticky();
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='sticky.ts').click()");
    await wait(`window.symbols('src/sticky.ts').length>=2`);
    const stickyCrumbs = ['function first()', 'function second()'];
    assert.deepEqual(await js('window.symbols("src/sticky.ts")'), stickyCrumbs);
    // The tree's jump holds the file in place a while.
    await released();
    await checkPinned('Changes', 'src/sticky.ts', stickyCrumbs);
    await shot('sticky-mid-hunk', '.commit-diff-stream');
    // The breadcrumb starts at the code's text column, after the line numbers and the +/− signs.
    const columns = await js<{ crumb: number; code: number }>(`(()=>{const section=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1];
      const line=window.deepAll('[data-line]',section).find(e=>e.getBoundingClientRect().width>0);
      return {crumb:section.querySelector('[data-hunk-header] .diff-gap-symbol').getBoundingClientRect().left,code:line.getBoundingClientRect().left+parseFloat(getComputedStyle(line).paddingLeft)}})()`);
    assert.ok(Math.abs(columns.crumb - columns.code) <= 1, `The breadcrumb lines up with the code: ${JSON.stringify(columns)}`);
    // Its air slides under the file header before the bar pins: 4 px into it, the bar is still in the flow, so it is
    // not marked pinned and its controls still take a click.
    await js(`(()=>{const s=window.stream();const second=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1];
      const file=window.stickyRow('src/sticky.ts').querySelector('.changes-file-header').getBoundingClientRect();
      s.scrollTop+=second.getBoundingClientRect().top-file.bottom+4})()`);
    await settle();
    {
      const state = await js<{ stuck: boolean; hit: boolean; events: string }>(`(()=>{const h=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1].querySelector(':scope > [data-hunk-header]');
        const b=h.querySelector(':is(.diff-gap-gutter,.diff-gap-act,.diff-gap-controls) > button');if(!b)throw Error('No control on the bar');const r=b.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        return {stuck:h.hasAttribute('data-stuck'),hit:!!hit&&b.contains(hit),events:getComputedStyle(b).pointerEvents}})()`);
      assert.ok(!state.stuck && state.hit && state.events !== 'none', `A bar whose air is under the file header is not pinned yet: ${JSON.stringify(state)}`);
    }
    // Hand-off: the second header pushes the first one away as it arrives, and is never under it.
    // The second hunk's bar, under its air, starts 12 px below the file header.
    await js(`(()=>{const s=window.stream();const second=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1];
      const file=window.stickyRow('src/sticky.ts').querySelector('.changes-file-header').getBoundingClientRect();
      const air=parseFloat(getComputedStyle(second.querySelector(':scope > [data-hunk-header]')).borderTopWidth)||0;
      s.scrollTop+=second.getBoundingClientRect().top+air-file.bottom-12})()`);
    await settle();
    {
      const [first, second] = (await headers('src/sticky.ts')) as Header[];
      assert.ok(first.offset + first.height <= second.offset + 1, `The next header pushes the pinned one away: ${JSON.stringify({ first, second })}`);
      assert.ok(first.offset < -1, `The first header is on its way out: ${JSON.stringify(first)}`);
      assert.ok(!second.stuck && Math.abs(second.offset - 12) <= 1, `The second header is not pinned yet: ${JSON.stringify(second)}`);
    }
    // A line scrolled to the top of the view lands below the file header and the pinned header of its hunk.
    await js(`(()=>{const section=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1];
      window.landedLine=window.deepAll('[data-line]',section).find(e=>e.dataset.line==='210'&&e.getBoundingClientRect().height>0)??window.deepAll('[data-line]',section).find(e=>e.dataset.line==='210');
      window.landedLine.scrollIntoView({block:'start',behavior:'instant'})})()`);
    await settle();
    const landed = await js<{ line: number; header: number; stuck: boolean }>(`(()=>{const section=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1];
      const h=section.querySelector('[data-hunk-header]');
      return {line:window.landedLine.getBoundingClientRect().top,header:h.getBoundingClientRect().bottom,stuck:h.hasAttribute('data-stuck')}})()`);
    assert.ok(landed.stuck && landed.line >= landed.header - 1, `The line scrolled to shows below the headers: ${JSON.stringify(landed)}`);
    // Focus inside a pinned bar brings its controls back, so a keyboard reader can use them.
    const focused = await js<(string | boolean)[]>(`(()=>{const h=window.stickyRow('src/sticky.ts').querySelectorAll('.diff-hunk')[1].querySelector('[data-hunk-header]');
      h.querySelector('.diff-gap-controls > button').focus({preventScroll:true});
      return [document.activeElement.closest('[data-hunk-header]')===h,...[...h.querySelectorAll(':is(.diff-gap-gutter,.diff-gap-act,.diff-gap-controls) > button')].map(b=>getComputedStyle(b).opacity)]})()`);
    assert.deepEqual(focused.slice(0, 1), [true], 'A pinned bar\'s controls stay in the tab order');
    assert.ok(focused.length > 1 && focused.slice(1).every((v) => v === '1'), `Focus shows a pinned bar's controls: ${focused.join(',')}`);
    await js('document.activeElement.blur()');
    // Scrolling costs no layout of its own: CSS sticky pins the headers, and pinning flips one attribute per header.
    await js(`(()=>{const s=window.stream();const row=window.stickyRow('src/sticky.ts');s.scrollTop+=row.getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await settle();
    await js(`(async()=>{const s=window.stream();const row=window.stickyRow('src/sticky.ts');
      window.__flips=0;window.__flipWatch=new MutationObserver(l=>window.__flips+=l.length);window.__flipWatch.observe(row,{subtree:true,attributeFilter:['data-stuck']});
      window.__longTasks=[];const deltas=[];let last=performance.now();
      // timing-ok: measure (frames a performance measurement counts)
      for(let i=0;i<150;i++){s.scrollTop+=40;await new Promise(r=>requestAnimationFrame(r));const now=performance.now();deltas.push(now-last);last=now}
      deltas.sort((a,b)=>a-b);window.__scrollRun={frames:deltas.length,p50:Math.round(deltas[deltas.length>>1]*10)/10,max:Math.round(deltas.at(-1)*10)/10}})()`);
    // The pins and lets-go the scroll's last frames make count too.
    await settle();
    const scrolling = await js<{ frames: number; p50: number; max: number; flips: number; longTasks: number[] }>(
      `(()=>{window.__flips+=window.__flipWatch.takeRecords().length;window.__flipWatch.disconnect();return {...window.__scrollRun,flips:window.__flips,longTasks:window.__longTasks.map(t=>Math.round(t.duration))}})()`
    );
    console.log('Scrolling sticky.ts 40 px a frame:', JSON.stringify(scrolling));
    assert.ok(scrolling.flips <= 8, `Pinning flips an attribute only as a header pins or lets go: ${scrolling.flips}`);
    // ── A file with no grammar pins its hunks' line ranges ──
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='sticky.rb').click()");
    await wait(`window.stickyRow('src/sticky.rb')?.querySelectorAll('[data-hunk-header]').length===2&&window.lineTexts('src/sticky.rb').length>0`);
    assert.equal(await js<number>(`window.stickyRow('src/sticky.rb').querySelectorAll('.diff-gap-scope').length`), 0, 'No breadcrumb without a grammar');
    await released();
    await checkPinned('Changes, no grammar', 'src/sticky.rb', ['L1–84', 'L99–181']);
    await shot('sticky-no-grammar', '.commit-diff-stream');
    // ── Narrow: the file header wraps taller, and the hunk header follows it ──
    const wide = win.getContentSize();
    await resized(760, 800);
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='sticky.ts')?.click()");
    await released();
    await checkPinned('Changes, narrow', 'src/sticky.ts', stickyCrumbs);
    await shot('sticky-narrow', '.commit-diff-stream');
    await resized(wide[0], wide[1]);

    // ── No reads for scopes ──
    assert.deepEqual(
      await js(`window.reads.filter(p=>${JSON.stringify(PATHS)}.includes(p))`),
      [],
      'The view read no file for its scopes'
    );
    // Prefetch may read the files of the PR's other members, which preparation did not reach: each once at most.
    const afterKeys = await js<string[]>('window.afterKeys');
    console.log(`After sides read for scopes in the prepared PR: ${afterKeys.length}`);
    assert.deepEqual(
      afterKeys.filter((key, index) => afterKeys.indexOf(key) !== index),
      [],
      'No file revision is read twice'
    );
    assert.deepEqual(errors, [], 'No console errors');

    // ═══ Contents nothing prepared: loading on view, prefetch, and the read bound ═══
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&syntax-lazy`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      window.row=p=>document.querySelector('.commit-stream-row[data-file="'+p+'"]');
      window.lineTexts=p=>window.deepAll('[data-line]',window.row(p)).map(e=>e.textContent);
      // Breadcrumbs from parsed definitions; provisional ones, from the patch's hunk headers, are listed apart.
      window.symbols=p=>[...(window.row(p)?.querySelectorAll('.diff-gap-scope:not([data-provisional]) .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));
      window.provisional=p=>[...(window.row(p)?.querySelectorAll('.diff-gap-scope[data-provisional] .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));
      window.structureNote=p=>[...(window.row(p)?.querySelectorAll('[data-structure]')??[])].map(e=>e.dataset.structure+': '+e.textContent.trim());
      // Every contents read of the lazy files, and how many run at once. Reads take 120 ms, as a slow network would.
      window.lazyReads=[];window.inflight=0;window.maxInflight=0;window.blocked=0;window.blockPrepare=true;
      const lazy=p=>p.startsWith('src/lazy/');
      // holdReads=path keeps that file's reads waiting until releaseReads(); failNext[path] fails that many reads of a file as a
      // timeout would. A failed read leaves lazyReads for failedReads, so the read counts stay those that succeeded.
      window.holdReads=false;window.heldReads=[];window.failNext={};window.failedReads=[];window.readModes=[];
      window.releaseReads=()=>{window.holdReads=false;for(const go of window.heldReads.splice(0))go()};
      const slow=async(read,entry,mode)=>{window.readModes.push({path:entry.path,mode});
        window.inflight++;window.maxInflight=Math.max(window.maxInflight,window.inflight);
        // timing-ok: latency (simulated read latency that no check waits on)
        try{if(window.holdReads===entry.path)await new Promise(r=>window.heldReads.push(r));await new Promise(r=>setTimeout(r,120));
          if((window.failNext[entry.path]??0)>0){window.failNext[entry.path]--;window.lazyReads.splice(window.lazyReads.indexOf(entry),1);
            window.failedReads.push({...entry,at:performance.now()});throw Error('Request timed out')}
          return await read()}finally{window.inflight--}};
      {const read=window.electronAPI.getPrChangeFile;window.electronAPI.getPrChangeFile=async(r,...rest)=>{
        if(!lazy(r.path))return read(r,...rest);
        // Queue preparation reads nothing of these files: their contents stay unloaded until Changes asks.
        if(rest[0]&&window.blockPrepare){window.blocked++;throw Error('This file is too large to preview. Open it on GitHub.')}
        const entry={path:r.path,url:r.url,key:r.url+' '+r.path,side:'both',at:performance.now()};window.lazyReads.push(entry);return slow(()=>read(r,...rest),entry,rest[0])}}
      {const read=window.electronAPI.getPrChangeFileAfter;window.electronAPI.getPrChangeFileAfter=async(r,...rest)=>{
        if(!lazy(r.path))return read(r,...rest);
        const entry={path:r.path,url:r.url,key:r.url+' '+r.path,side:'after',at:performance.now()};window.lazyReads.push(entry);return slow(()=>read(r,...rest),entry,rest[0])}}
      window.readsOf=p=>window.lazyReads.filter(r=>r.path===p).length;
      // The file tree is virtualized: scroll it until the file shows, then select it.
      window.treeClick=async name=>{const item=()=>window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===name);
        const first=window.deepAll('[role=treeitem]')[0];let box=first?.parentElement;while(box&&box.scrollHeight<=box.clientHeight)box=box.parentElement;
        // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
        if(box)box.scrollTop=0;for(let i=0;i<60&&!item()&&box;i++){box.scrollTop+=200;await new Promise(r=>requestAnimationFrame(r))}
        const target=item();if(!target)throw Error('Missing tree item '+name);target.click()};
      void 0;`);
    const contents = "(await import('/lib/use-syntax-contents.ts')).syntaxContents";
    // Prefetch waits, as it does while the window is hidden, so the first checks see view reads alone.
    await js(`(async()=>{(await import('/lib/inspection-cache.ts')).inspectionFiles.clear();const c=${contents};c.setHidden(true);c.stopPrefetch();window.logStart=c.stats().log.length})()`);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()"
    );
    await click('Open PR');
    // Queue preparation is refused these files: it has stopped trying before reads may succeed.
    await preparedIdle();
    await js('window.blockPrepare=false');
    // h003.rs's read waits until released, then times out twice before it succeeds.
    await js("window.holdReads='src/lazy/h003.rs';window.failNext['src/lazy/h003.rs']=2");
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='h003.rs')");
    console.log(
      'Reads at open:',
      JSON.stringify(await js(`(async()=>${contents}.stats().log.slice(window.logStart).map(e=>({file:JSON.parse(e.key)[1],tier:e.tier})))()`))
    );
    await js("window.treeClick('h003.rs')");

    // ── Before its contents load, the hunk shows its header's text from the patch, and the structure is loading ──
    const h03 = "window.row('src/lazy/h003.rs')";
    await wait(`window.provisional('src/lazy/h003.rs').length>=1`);
    assert.deepEqual(
      await js('window.provisional("src/lazy/h003.rs")'),
      ['pub fn handler_3(&self) -> u32'],
      'The provisional crumb is the hunk header text, without its brace'
    );
    assert.deepEqual(await js('window.symbols("src/lazy/h003.rs")'), []);
    await wait(`window.heldReads.length>0`);
    // The note waits a moment, so a file whose structure lands sooner never flickers it.
    await wait(`window.structureNote('src/lazy/h003.rs').length>0`);
    assert.deepEqual(await js('window.structureNote("src/lazy/h003.rs")'), ['loading: Loading structure…']);
    assert.equal(
      await js("window.readModes.find(r=>r.path==='src/lazy/h003.rs').mode"),
      'view',
      'The view read goes at foreground (view) priority, not in the background'
    );
    await js(`document.querySelector('.commit-diff-stream').scrollTop+=${h03}.querySelector('.diff-gap-scope').closest('.diff-gap').getBoundingClientRect().top-document.querySelector('.commit-diff-stream').getBoundingClientRect().top-40`);
    await shot('provisional-loading', '.commit-stream-row[data-file="src/lazy/h003.rs"] .diff-gap:has(.diff-gap-scope)');
    await js('window.releaseReads()');

    // ── Two timeouts later, the read succeeds and parsed definitions replace the provisional crumb ──
    // Then it loads its after side once and shows its breadcrumb and Show whole function.
    await wait(`window.symbols('src/lazy/h003.rs').length>=1`, 500);
    assert.equal(await js<number>("window.failedReads.filter(r=>r.path==='src/lazy/h003.rs').length"), 2, 'Two reads timed out');
    assert.deepEqual(await js('window.provisional("src/lazy/h003.rs")'), [], 'The provisional crumb is gone');
    assert.deepEqual(await js('window.structureNote("src/lazy/h003.rs")'), [], 'Nothing is loading');
    const record = await js<{ tier: string; attempts: number; outcome: string; queuedMs: number; runMs: number }>(
      `(async()=>${contents}.stats().log.find(e=>JSON.parse(e.key)[1]==='src/lazy/h003.rs'))()`
    );
    console.log('h003.rs read:', JSON.stringify(record));
    assert.deepEqual(
      { tier: record.tier, attempts: record.attempts, outcome: record.outcome },
      { tier: 'view', attempts: 3, outcome: 'done' },
      'Diagnostics record the tries'
    );
    assert.equal(await js<number>("window.readsOf('src/lazy/h003.rs')"), 1, 'One read of h003.rs');
    assert.deepEqual(await js("window.lazyReads.filter(r=>r.path==='src/lazy/h003.rs').map(r=>r.side)"), ['after']);
    assert.deepEqual(
      await js('window.symbols("src/lazy/h003.rs")'),
      ['mod api › impl Client3 › fn handler_3'],
      'The whole chain, which fits'
    );
    // The chain shows whole while it fits; a bar too narrow for it folds crumbs from the outside, keeping the innermost.
    // Widths are set, not taken from the window: a CI desktop can clamp the 1280 px window to its screen (the Windows
    // runner's is 1024 px wide), and there the bar is too narrow for the whole chain beside its controls, so it folds,
    // as it should. The chain and the bar's controls take about 850 px; 1,400 px leaves room for wider fonts.
    const WIDE = '1400px';
    const folds = async (width: string) => {
      await js(`window.row('src/lazy/h003.rs').querySelector('.changes-diff').style.width=${JSON.stringify(width)}`);
      // The breadcrumbs are fitted to the width just set (components/ChangesDiff.tsx).
      await waitSettled(win.webContents, 'crumbs-fit');
      return js<{ folded: string[]; more: boolean; innermost: string; fits: boolean; bar: number }>(`(()=>{const s=window.row('src/lazy/h003.rs').querySelector('.diff-gap-symbol');
        return {folded:[...s.querySelectorAll(':scope > [data-collapsed]')].map(g=>g.textContent.replace('›','').trim()),more:getComputedStyle(s.querySelector('.diff-gap-more')).display!=='none',
          innermost:s.querySelector('[data-innermost]').textContent,fits:s.scrollWidth<=s.clientWidth+1,bar:Math.round(s.closest('.diff-gap').getBoundingClientRect().width)}})()`);
    };
    const roomy = await folds(WIDE);
    assert.deepEqual(
      { folded: roomy.folded, more: roomy.more, innermost: roomy.innermost, fits: roomy.fits },
      { folded: [], more: false, innermost: 'fn handler_3', fits: true },
      `Nothing folds while the chain fits: ${JSON.stringify(roomy)}`
    );
    // Hunk headers set their words at the 12px caption size, so the chain needs a narrower bar to fold.
    const narrow = await folds('400px');
    console.log('Breadcrumb at 400px:', JSON.stringify(narrow));
    assert.equal(narrow.folded[0], 'mod api', 'The outermost crumb folds first');
    assert.ok(narrow.more && narrow.fits && narrow.innermost === 'fn handler_3', `It folds into "…" and the innermost stays whole: ${JSON.stringify(narrow)}`);
    assert.deepEqual((await folds(WIDE)).folded, [], 'Widened again, the whole chain comes back');
    await folds('');
    const trail = `${h03}.querySelector('.diff-gap-symbol')`;
    assert.equal(
      await js(`${trail}.getAttribute('title')`),
      'In h003.rs, module api, impl Client3, function handler_3',
      'The whole chain is the tooltip'
    );
    assert.equal(await js(`${trail}.getAttribute('aria-label')`), 'In h003.rs, module api, impl Client3, function handler_3');
    assert.deepEqual(
      await js(`[...${h03}.querySelectorAll('[data-show-definition]')].map(b=>b.textContent.trim())`),
      ['Show whole function'],
      'The 60-line handler is too long to open by default'
    );
    await js(`document.querySelector('.commit-diff-stream').scrollTop+=${h03}.querySelector('.diff-gap-scope').closest('.diff-gap').getBoundingClientRect().top-document.querySelector('.commit-diff-stream').getBoundingClientRect().top-40`);
    await shot('rust-breadcrumb', '.commit-stream-row[data-file="src/lazy/h003.rs"] .diff-gap:has(.diff-gap-scope)');
    // Its crumb reveals the impl block, whole.
    assert.ok(!(await js<string[]>("window.lineTexts('src/lazy/h003.rs')")).includes('    impl Client3 {'));
    await js(`[...${trail}.querySelectorAll('button[data-crumb]')].find(b=>b.textContent==='impl Client3').click()`);
    await wait("window.lineTexts('src/lazy/h003.rs').includes('    impl Client3 {')");
    assert.ok((await js<string[]>("window.lineTexts('src/lazy/h003.rs')")).includes('            total += 0;'));

    // ── A read whose every try times out (after 1 s, 4 s and 15 s) offers Try again, which loads it ──
    await js("window.failNext['src/lazy/h030.rs']=4");
    await js("window.treeClick('h030.rs')");
    await wait(`window.structureNote('src/lazy/h030.rs').some(n=>n.startsWith('failed:'))`, 800);
    assert.deepEqual(await js('window.structureNote("src/lazy/h030.rs")'), ['failed: Couldn’t load structure.Try again']);
    assert.equal(await js<number>("window.failedReads.filter(r=>r.path==='src/lazy/h030.rs').length"), 4);
    assert.deepEqual(await js('window.provisional("src/lazy/h030.rs")'), ['pub fn handler_30(&self) -> u32'], 'The provisional crumb stays');
    await js(`document.querySelector('.commit-diff-stream').scrollTop+=window.row('src/lazy/h030.rs').querySelector('.diff-gap-scope').closest('.diff-gap').getBoundingClientRect().top-document.querySelector('.commit-diff-stream').getBoundingClientRect().top-200`);
    await shot('structure-failed', '.commit-stream-row[data-file="src/lazy/h030.rs"] .diff-gap:has(.diff-gap-scope)');
    await js(`[...window.row('src/lazy/h030.rs').querySelectorAll('[data-structure=failed] button')].find(b=>b.textContent==='Try again').click()`);
    await wait(`window.symbols('src/lazy/h030.rs').length>=1`, 200);
    assert.deepEqual(await js('window.symbols("src/lazy/h030.rs")'), ['mod api › impl Client30 › fn handler_30']);
    assert.deepEqual(await js('window.structureNote("src/lazy/h030.rs")'), []);
    // A file far from the view is not read while prefetch waits.
    for (const far of ['src/lazy/h020.rs', 'src/lazy/h023.rs', 'src/lazy/panel.ts'])
      assert.equal(await js<number>(`window.readsOf(${JSON.stringify(far)})`), 0, `${far} is not read yet`);

    // ── Fast scrolling through the PR: at most two reads at once, and files that only flash past are not read ──
    // Every read the scroll asked for has been asked: the stream is still and drawn, each file near the view has asked
    // for its read (or has its contents), and the reads have run.
    const readsAsked = async () => {
      await waitSettled(win.webContents, 'diff-stream', 30_000);
      await waitSettled(win.webContents, 'structure-reads', 30_000);
      // Prefetch waits while the window is hidden (as here): only the view's reads count.
      await wait(`(async()=>{const s=${contents}.stats();return !s.viewQueued&&!s.running})()`, 500);
    };
    await js(`window.scrollEvents=[];document.addEventListener('scroll',()=>window.scrollEvents.push(performance.now()),{capture:true,passive:true});void 0`);
    /**
     * Scrolls from the top to the end of the stream, 500 px every animation frame, as a fast wheel or trackpad scroll
     * does, and returns how many reads it made. With `rate`, the page's CPU is slowed that many times meanwhile.
     */
    const fastScroll = async (label: string, rate = 1) => {
      const before = await js<number>('window.lazyReads.length');
      const cpu = async (value: number) => {
        if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
        await win.webContents.debugger.sendCommand('Emulation.setCPUThrottlingRate', { rate: value });
      };
      if (rate !== 1) await cpu(rate);
      let run: { start: number; end: number; frames: number; longest: number; median: number };
      try {
        run = await js(`(async()=>{const s=document.querySelector('.commit-diff-stream');const start=performance.now();const gaps=[];let last=start;s.scrollTop=0;
          // timing-ok: measure (the gaps between the frames of a scroll)
          let i=0;for(;i<200&&s.scrollTop+s.clientHeight<s.scrollHeight;i++){s.scrollTop+=500;await new Promise(r=>requestAnimationFrame(()=>r()));const t=performance.now();gaps.push(t-last);last=t}
          gaps.sort((a,b)=>a-b);return {start,end:performance.now(),frames:i,longest:Math.round(gaps.at(-1)??0),median:Math.round(gaps[gaps.length>>1]??0)}})()`);
      } finally {
        if (rate !== 1) await cpu(1);
      }
      await readsAsked();
      const reads = (await js<number>('window.lazyReads.length')) - before;
      // Each read asked for during the scroll, and how long before it the last scroll event came.
      const during = await js<{ path: string; since: number }[]>(`window.lazyReads.slice(${before}).filter(r=>r.at<=${run.end}).map(r=>({path:r.path.replace('src/lazy/',''),since:Math.round(r.at-(window.scrollEvents.filter(t=>t<=r.at).at(-1)??-Infinity))}))`);
      console.log(`${label}: ${reads} reads, at most ${await js<number>('window.maxInflight')} at once; ${run.frames} frames, median ${run.median} ms, longest ${run.longest} ms; reads during the scroll: ${JSON.stringify(during)}`);
      return reads;
    };
    const fast = await fastScroll('Fast scroll');
    assert.ok((await js<number>('window.maxInflight')) <= 2, 'At most two reads run at once');
    assert.ok(fast <= 6, `Files that flash past are not read (${fast} reads)`);
    assert.equal(await js<number>("window.readsOf('src/lazy/h012.rs')"), 0, 'A file scrolled past quickly is not read');
    // The same at 1/6 CPU (#430). Frames then come further apart than the settle time, and a frame's own work can take
    // longer than it, so a file that comes near mid-scroll must not pass for one that came near while the view was still.
    const slow = await fastScroll('Fast scroll at 1/6 CPU', 6);
    assert.ok((await js<number>('window.maxInflight')) <= 2, 'At most two reads run at once at 1/6 CPU');
    assert.ok(slow <= 6, `Files that flash past are not read at 1/6 CPU (${slow} reads)`);
    assert.equal(await js<number>("window.readsOf('src/lazy/h012.rs')"), 0, 'A file scrolled past quickly at 1/6 CPU is not read');
    const scrolled = await js<number>('window.lazyReads.length');

    // ── Prefetch: every supported file in diff order, two at a time, pausing while the reader scrolls ──
    await js(`(async()=>{const s=document.querySelector('.commit-diff-stream');s.scrollTop=0})()`);
    await settle();
    await js(`(async()=>{${contents}.setHidden(false)})()`);
    await wait(`window.lazyReads.length>=${scrolled + 2}`);
    // Wheel turns every 100 ms for 1.2 s: prefetch starts nothing new until the reader stops, then starts again once the
    // last wheel's pause (INPUT_PAUSE_MS, lib/use-syntax-contents.ts) has passed. The queue runs on a test clock for
    // this (syntaxClock): each step moves it on and runs the timers it reaches, so no real time passes between wheels
    // and a busy runner cannot stretch a pause or cut one short.
    await js(`(async()=>{const m=await import('/lib/use-syntax-contents.ts');const clock=m.syntaxClock;
      const timers=[];let t=Date.now();window.syntaxClockReal={now:clock.now,setTimer:clock.setTimer};
      clock.now=()=>t;clock.setTimer=(run,ms)=>{timers.push({at:t+Math.max(0,ms),run})};
      window.syntaxClockTest={pauseMs:m.INPUT_PAUSE_MS,
        advance:ms=>{const to=t+ms;for(;;){timers.sort((a,b)=>a.at-b.at);if(!timers.length||timers[0].at>to)break;const next=timers.shift();t=next.at;next.run()}t=to},
        restore:()=>{Object.assign(clock,window.syntaxClockReal);for(const timer of timers.splice(0))clock.setTimer(timer.run,timer.at-t)}}})()`);
    const prefetched = `${contents}.stats().log.filter(e=>e.tier==='prefetch').length`;
    const wheel = "document.querySelector('.commit-diff-stream').dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1}))";
    let pause: { during: number; afterPause: number };
    try {
      await js(`(async()=>{${wheel};window.syntaxClockTest.advance(20);window.prefetchedBefore=${prefetched}})()`);
      for (let i = 0; i < 12; i++) await js(`(async()=>{${wheel};window.syntaxClockTest.advance(100)})()`);
      // The reads that were running when the wheels began have ended and asked the queue for more: it held them back.
      await wait(`(async()=>${contents}.stats().running===0)()`, 500);
      const during = await js<number>(`(async()=>${prefetched}-window.prefetchedBefore)()`);
      // 1 ms before the last wheel's pause ends nothing has started; at its end the queue starts reading again.
      await js(`(async()=>{window.syntaxClockTest.advance(window.syntaxClockTest.pauseMs-100-1);window.prefetchedAtEdge=${prefetched}})()`);
      const edge = await js<number>(`(async()=>${prefetched}-window.prefetchedBefore)()`);
      await js(`(async()=>{window.syntaxClockTest.advance(1)})()`);
      await wait(`(async()=>${prefetched}>window.prefetchedAtEdge)()`, 500);
      pause = { during: during + edge, afterPause: await js<number>(`(async()=>${prefetched}-window.prefetchedAtEdge)()`) };
    } finally {
      await js('window.syntaxClockTest?.restore()');
    }
    console.log('Prefetch while the reader scrolls:', JSON.stringify(pause));
    assert.equal(pause.during, 0, 'Prefetch waits while the reader scrolls');
    assert.ok(pause.afterPause > 0, 'Prefetch starts again once the last pause has passed');
    const LAZY_FILES = 165;
    await wait(`(async()=>{const s=${contents}.stats();return !s.queued&&!s.running})()`, 500);
    // Still idle once the view and every read it asks for have settled: no batch, such as the next PR's warm-up, starts
    // after the first one ends.
    await structureIdle();
    await wait(`(async()=>{const s=${contents}.stats();return !s.queued&&!s.running})()`, 500);
    const order = await js<[string, string][]>(
      `(async()=>${contents}.stats().log.slice(window.logStart).filter(e=>e.tier==='prefetch').map(e=>JSON.parse(e.key)).filter(k=>/^src\\/lazy\\/h\\d+\\.rs$/.test(k[1])).map(k=>[k[0],k[1]]))()`
    );
    const members = [...new Set(order.map(([url]) => url))];
    for (const member of members) {
      const files = order.filter(([url]) => url === member).map(([, file]) => file);
      assert.deepEqual(files, [...files].sort(), `Prefetch reads ${member}'s files in diff order`);
    }
    assert.ok(order.length >= 15, `Prefetch read the files the reader did not reach (${order.length})`);
    assert.ok((await js<number>('window.maxInflight')) <= 2, 'Prefetch runs two at a time');
    const counts = await js<Record<string, number>>(
      'Object.fromEntries([...new Set(window.lazyReads.map(r=>r.key))].map(k=>[k,window.lazyReads.filter(r=>r.key===k).length]))'
    );
    // The open PR's files, and the first few of the predicted next PR, warmed after them.
    const byPr = await js<Record<string, number>>('window.lazyReads.reduce((m,r)=>(m[r.url]=(m[r.url]??0)+1,m),{})');
    const open = await js<string>("window.lazyReads.find(r=>r.path==='src/lazy/h003.rs').url");
    console.log(`Reads by PR: ${JSON.stringify(byPr)}; prefetch read ${order.length} handler files in diff order`);
    assert.equal(byPr[open], LAZY_FILES, 'Every supported lazy file of the open PR is read');
    for (const [url, n] of Object.entries(byPr))
      if (url !== open) assert.ok(n <= 4, `The predicted next PR warms its first four files at most (${url}: ${n})`);
    const prs = Object.keys(byPr).length;
    assert.deepEqual(
      Object.entries(counts).filter(([, n]) => n !== 1),
      [],
      'Each file is read once: view reads, prefetch and gap reveals share it'
    );
    assert.deepEqual(
      await js("[...new Set(window.lazyReads.filter(r=>r.path==='src/lazy/cleanup.rs').map(r=>r.side))]"),
      ['both'],
      'A file whose hunk only deletes loads both sides'
    );

    // ── A file the reader never reached has its breadcrumb as soon as it shows, with no read ──
    const reads = await js<number>('window.lazyReads.length');
    await js("window.treeClick('h020.rs')");
    await wait(`window.symbols('src/lazy/h020.rs').length>=1`, 50);
    assert.deepEqual(await js('window.symbols("src/lazy/h020.rs")'), ['mod api › impl Client20 › fn handler_20']);
    await js("window.treeClick('cleanup.rs')");
    await wait(`window.symbols('src/lazy/cleanup.rs').length>=1`, 50);
    assert.deepEqual(await js('window.symbols("src/lazy/cleanup.rs")'), ['fn cleanup']);
    await js("window.treeClick('panel.ts')");
    await wait(`window.symbols('src/lazy/panel.ts').length>=1`, 50);
    assert.deepEqual(await js('window.symbols("src/lazy/panel.ts")'), ['class Panel › open()']);
    await js(`document.querySelector('.commit-diff-stream').scrollTop+=window.row('src/lazy/panel.ts').querySelector('.diff-gap-scope').closest('.diff-gap').getBoundingClientRect().top-document.querySelector('.commit-diff-stream').getBoundingClientRect().top-40`);
    await shot('ts-breadcrumb', '.commit-stream-row[data-file="src/lazy/panel.ts"] .diff-gap:has(.diff-gap-scope)');
    // Revisits: back to the overview and into Changes again, and through every file. Nothing is read again.
    await click('Conversation');
    await tabShown('Conversation');
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').length>0");
    for (const name of ['h005.rs', 'h011.rs', 'h017.rs', 'h022.rs']) {
      await js(`window.treeClick(${JSON.stringify(name)})`);
      await wait(`window.symbols('src/lazy/${name}').length>=1`, 50);
    }
    assert.equal(await js<number>('window.lazyReads.length'), reads, 'Revisits read nothing again');
    const total = await js<number>('window.lazyReads.length');
    console.log(
      `Read cost: ${total} contents reads in all: ${byPr[open]} for the open PR's ${LAZY_FILES} supported files, each once, and ${total - byPr[open]} warming the predicted next PR (${prs} PRs)`
    );

    // ── Settings › Appearance › Code intelligence: turning Rust off removes its breadcrumbs, and TypeScript keeps its ──
    await js(`(async()=>{const prefs=await window.electronAPI.loadPreferences();
      const next={...prefs,codeIntelligence:{enabled:true,disabled:['rust']}};
      await window.electronAPI.savePreferences(next);window.dispatchEvent(new CustomEvent('gnosis-preferences-changed',{detail:next}))})()`);
    await wait(`window.symbols('src/lazy/h022.rs').length===0`, 100);
    assert.equal(await js<number>(`window.row('src/lazy/h022.rs').querySelectorAll('[data-show-definition]').length`), 0);
    await js("window.treeClick('panel.ts')");
    await wait(`window.symbols('src/lazy/panel.ts').length>=1`, 50);
    // Timings keep the last 50 parses: mark the newest, and look for Rust parses after it.
    await js("(async()=>{window.parseMark=(await import('/lib/syntax-scope-client.ts')).syntaxTimings.at(-1)})()");
    await js("window.treeClick('store.rs')");
    // store.rs shows, and nothing is left to read or parse: no breadcrumb of it is still on its way.
    await wait(`(window.row('src/store.rs')?.querySelectorAll('.diff-gap[data-gap]').length??0)>0&&window.lineTexts('src/store.rs').length>0`);
    await released();
    await structureIdle();
    assert.deepEqual(await js('window.symbols("src/store.rs")'), [], 'A Rust file shows no structure');
    assert.deepEqual(
      await js<string[]>(
        "(async()=>{const t=(await import('/lib/syntax-scope-client.ts')).syntaxTimings;return t.slice(t.indexOf(window.parseMark)+1).filter(e=>e.language==='rust').map(e=>e.key)})()"
      ),
      [],
      'Nothing in Rust is parsed while Rust is off'
    );
    // ═══ A pinned header follows the reader (#395): the definitions around the top line in view, and that line ═══
    // `src/span.ts` is one long hunk across alpha() and beta(); beta()'s new lines are one past its old ones.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&syntax-span`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      window.__longTasks=[];new PerformanceObserver(l=>{for(const e of l.getEntries())window.__longTasks.push({start:e.startTime,duration:e.duration})}).observe({type:'longtask'});void 0`);
    await installSticky();
    await js(`window.symbols=p=>[...(window.stickyRow(p)?.querySelectorAll('.diff-gap-scope:not([data-provisional]) .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));void 0`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await click('Open PR');
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='span.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='span.ts').click()");
    await wait(`window.symbols('src/span.ts').length>=1`);
    await released();
    assert.deepEqual(await js('window.symbols("src/span.ts")'), ['top level'], 'Unpinned, the header names the hunk: it spans two functions');
    type Live = { stuck: boolean; live?: string; crumb: string; line: string; own: string; height: number; shown: string };
    const readerAt = async (line: number) => {
      await js(`(()=>{const section=window.stickyRow('src/span.ts').querySelector('.diff-hunk');
        window.deepAll('[data-line]',section).find(e=>e.dataset.line==='${line}'&&e.dataset.lineType!=='change-deletion'&&e.getBoundingClientRect().height>0).scrollIntoView({block:'start',behavior:'instant'})})()`);
      await settle();
      return js<Live>(`(()=>{const section=window.stickyRow('src/span.ts').querySelector('.diff-hunk');
        const h=section.querySelector('[data-hunk-header]');
        return {stuck:h.hasAttribute('data-stuck'),live:h.dataset.live,crumb:h.querySelector('.diff-gap-live').textContent.trim(),line:h.querySelector('.diff-gap-live-line').textContent,
          own:window.headerLabel(h),height:Math.round(h.getBoundingClientRect().height),shown:getComputedStyle(h.querySelector('.diff-gap-live')).visibility}})()`);
    };
    const inAlpha = await readerAt(30);
    console.log('Reader in alpha():', JSON.stringify(inAlpha));
    assert.ok(inAlpha.stuck && inAlpha.live === 'scope' && inAlpha.shown === 'visible', `The pinned header follows the reader: ${JSON.stringify(inAlpha)}`);
    assert.equal(inAlpha.crumb, 'function alpha()', 'Pinned inside alpha(), the header names alpha()');
    assert.match(inAlpha.line, /^(old )?L(29|30|31)$/, 'and the line at the top of the view');
    const inBeta = await readerAt(100);
    console.log('Reader in beta():', JSON.stringify(inBeta));
    assert.equal(inBeta.crumb, 'function beta()', 'Scrolled into beta(), the pinned header names beta()');
    assert.match(inBeta.line, /^L(99|100|101)$|^old L(98|99|100)$/, 'in its own side’s numbers');
    assert.equal(inBeta.height, inAlpha.height, 'The swap never changes the header’s height');
    assert.equal(inBeta.own, 'top level', 'The header still describes its hunk for screen readers');
    assert.equal(
      await js<string | null>("window.stickyRow('src/span.ts').querySelector('[data-hunk-header] .diff-gap-live').closest('[aria-live]')?.getAttribute('aria-live') ?? null"),
      null,
      'Nothing is announced as the reader scrolls'
    );
    // Following costs one hit test a frame at most, only while a header is pinned.
    await js(`(()=>{const s=window.stream();const section=window.stickyRow('src/span.ts').querySelector('.diff-hunk');
      s.scrollTop+=section.getBoundingClientRect().top-s.getBoundingClientRect().top+200})()`);
    await settle();
    await js(`(async()=>{const s=window.stream();const section=window.stickyRow('src/span.ts').querySelector('.diff-hunk');
      const h=section.querySelector('[data-hunk-header]');window.__places=0;window.__placeWatch=new MutationObserver(l=>window.__places+=l.length);window.__placeWatch.observe(h,{attributeFilter:['data-live-key']});
      window.__longTasks=[];const deltas=[];let last=performance.now();
      // timing-ok: measure (frames a performance measurement counts)
      for(let i=0;i<120;i++){s.scrollTop+=20;await new Promise(r=>requestAnimationFrame(r));const now=performance.now();deltas.push(now-last);last=now}
      deltas.sort((a,b)=>a-b);window.__scrollRun={frames:deltas.length,p50:Math.round(deltas[deltas.length>>1]*10)/10,max:Math.round(deltas.at(-1)*10)/10}})()`);
    // The place the header names after the last frame counts too.
    await settle();
    const following = await js<{ frames: number; p50: number; max: number; longTasks: number[]; places: number }>(
      `(()=>{window.__places+=window.__placeWatch.takeRecords().length;window.__placeWatch.disconnect();return {...window.__scrollRun,longTasks:window.__longTasks.map(t=>Math.round(t.duration)),places:window.__places}})()`
    );
    console.log('Scrolling span.ts 20 px a frame, following the reader:', JSON.stringify(following));
    assertPerf('syntax scope: long tasks while the header follows the reader', following.longTasks.length, 0, { unit: 'long tasks', detail: JSON.stringify(following.longTasks) });
    assert.ok(following.places > 10, `The header follows line by line: ${following.places}`);
    await shot('follow-alpha', '.commit-diff-stream');

    // ═══ A pinned crumb goes to its definition (#417): it reveals the lines down to the reader, and scrolls there ═══
    // `src/runner.ts`: run() inside class ProductionRunner, whose first line is hidden in the gap above run()'s hunk.
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='runner.ts').click()");
    await wait(`window.symbols('src/runner.ts').length>=1`);
    await released();
    // The diff's own width, not the window's: Windows CI desktops are 1024 px wide.
    await js(`window.stickyRow('src/runner.ts').querySelector('.changes-diff').style.width='680px';void 0`);
    await js(`window.jumpState=p=>{const row=window.stickyRow(p);const file=row.querySelector('.changes-file-header').getBoundingClientRect();
        const h=row.querySelector('[data-hunk-header][data-stuck]');const r=h?.getBoundingClientRect();const active=document.activeElement;
        return {file:Math.round(file.bottom),stuck:!!h,live:h?.dataset.live??null,top:r?Math.round(r.top):null,bottom:r?Math.round(r.bottom):null,height:r?Math.round(r.height):null,
          lines:window.deepAll('[data-line]',row).length,hidden:[...row.querySelectorAll('.diff-gap[data-gap]')].map(g=>g.getAttribute('aria-label')).join('|'),
          crumbs:h?[...h.querySelectorAll('.diff-gap-live button[data-jump]')].map(b=>({label:b.getAttribute('aria-label'),side:b.dataset.side,shown:getComputedStyle(b).visibility,
            hit:Math.round(parseFloat(getComputedStyle(b,'::after').height)),tab:b.tabIndex})):[],
          hidden_slot:h?.querySelector('.diff-gap-live')?.getAttribute('aria-hidden')??null,slotLabel:h?.querySelector('.diff-gap-live')?.getAttribute('aria-label')??null,
          active:active?.matches?.('.diff-gap-live button[data-jump]')?active.getAttribute('aria-label'):null,
          ring:active?.matches?.(':focus-visible')?getComputedStyle(active).outlineStyle:null}};
      window.lineTop=(p,text,deleted)=>{const l=window.deepAll('[data-line]',window.stickyRow(p)).find(e=>e.textContent.includes(text)&&(e.dataset.lineType==='change-deletion')===!!deleted&&e.getBoundingClientRect().height>0);return l?Math.round(l.getBoundingClientRect().top):null};
      window.sectionTop=(p,i)=>Math.round(window.stickyRow(p).querySelectorAll('.diff-hunk')[i].getBoundingClientRect().top);
      // One aim of the line with \`text\` at right under the pinned file and hunk headers, where the pinned header names it
      // (pinAt below). A wheel event ends any hold on the view, as the reader's own scrolling does.
      window.pinStep=(p,text,deleted)=>{const s=window.stream();const l=window.deepAll('[data-line]',window.stickyRow(p)).find(e=>e.textContent.includes(text)&&(e.dataset.lineType==='change-deletion')===!!deleted&&e.getBoundingClientRect().height>0);
        if(!l)throw Error('No line '+text+' in '+p);const row=window.stickyRow(p);const under=row.querySelector('.changes-file-header').getBoundingClientRect().bottom-1+row.querySelector('[data-hunk-header]').offsetHeight;const off=l.getBoundingClientRect().top-under;
        if(Math.abs(off)>1){s.dispatchEvent(new WheelEvent('wheel'));s.scrollTop+=off}
        return {off,line:Math.round(l.getBoundingClientRect().top-s.getBoundingClientRect().top),scrollTop:Math.round(s.scrollTop),max:s.scrollHeight-s.clientHeight}};
      // Where a jump landed (#417): the line or gap bar marked "here" (lib/diff-here.ts), its band's animation and colour,
      // whether its gutter cell is marked too, the gutter number's ink (a gap bar's ring), and its box.
      window.hereMarks=root=>window.deepAll('[data-here]',root).filter(e=>!e.matches('[data-column-number],[data-gutter-buffer]')&&e.getAttribute('data-here-part')!=='body').map(e=>{const bar=e.matches('.diff-gap');const c=getComputedStyle(e,bar?'::before':'::after');const r=e.getBoundingClientRect();
        const i=e.getAttribute('data-line-index');const col=e.closest('[data-deletions],[data-additions]')??e.closest('[data-code]');const g=i!==null&&col?col.querySelector('[data-column-number][data-line-index="'+i+'"]'):null;
        return {kind:e.matches('[data-line]')?'line':bar?'bar':'other',text:e.textContent.trim().slice(0,40),anim:c.animationName.replace(/-[ab]$/,''),band:c.backgroundColor,gutter:g?g.getAttribute('data-here')!==null:null,
          edge:g?getComputedStyle(g).color:bar?c.boxShadow:null,top:Math.round(r.top),height:Math.round(r.height)}});
      window.jumped=p=>window.hereMarks(window.stickyRow(p));
      // Distinct shown lines whose text has \`text\`, by their number.
      window.shownCount=(p,text)=>new Set(window.deepAll('[data-line]',window.stickyRow(p)).filter(e=>e.textContent.includes(text)&&e.getBoundingClientRect().height>0).map(e=>e.textContent)).size;
      // The stream's scrollTop each frame, for 90 frames, into window.__samples. timing-ok: measure
      window.sampleScroll=()=>{const s=window.stream();const v=[Math.round(s.scrollTop)];window.__samples=v;let n=0;const t=()=>{v.push(Math.round(s.scrollTop));if(++n<90)requestAnimationFrame(t)};requestAnimationFrame(t);void 0};
      window.crumbCenter=(p,label)=>{const b=[...window.stickyRow(p).querySelectorAll('[data-stuck] .diff-gap-live button[data-jump]')].find(b=>b.getAttribute('aria-label')===label);
        if(!b)throw Error('No pinned crumb '+label);const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}};
      if(window.__inputs===undefined){window.__inputs=0;for(const type of ['mouseup','keyup'])addEventListener(type,()=>window.__inputs++,true)}void 0`);
    // Inputs sent, and (window.__inputs) handled: a check made after input waits until the page has handled it, as input
    // and scripts reach the page on separate channels, and input can come later on a busy runner.
    let sent = await js<number>('window.__inputs');
    const handled = () => wait(`window.__inputs>=${sent}`);
    type Jump = {
      file: number;
      stuck: boolean;
      live: string | null;
      top: number | null;
      bottom: number | null;
      height: number | null;
      lines: number;
      hidden: string;
      crumbs: { label: string; side: string; shown: string; hit: number; tab: number }[];
      hidden_slot: string | null;
      slotLabel: string | null;
      active: string | null;
      ring: string | null;
    };
    type Flash = { kind: string; text: string; anim: string; band: string; gutter: boolean | null; edge: string | null; top: number; height: number };
    const jumpState = (path: string) => js<Jump>(`window.jumpState(${JSON.stringify(path)})`);
    // Scrolls the line with `text` to right under the pinned headers, each aim once the diffs near the view have taken
    // their real heights (aimDiffLine). Files above mount and take their heights as they come near, so an aim can land
    // short while the layout still moves; once it has settled, a line that still moves fails as a layout shift.
    const pinAt = async (path: string, text: string, deleted = false) => {
      type Step = { off: number; line: number; scrollTop: number; max: number };
      // A long hunk mounts its rows over a few tasks after the file shows (ROWS_PER_TASK, components/ChangesDiff.tsx):
      // the line is aimed at once it is drawn.
      await wait(`window.deepAll('[data-line]',window.stickyRow(${JSON.stringify(path)})).some(e=>e.textContent.includes(${JSON.stringify(text)})&&(e.dataset.lineType==='change-deletion')===${deleted}&&e.getBoundingClientRect().height>0)`);
      let step: Step | undefined;
      await aimDiffLine(
        win.webContents,
        `${path}: "${text}"`,
        async () => {
          step = await js<Step>(`window.pinStep(${JSON.stringify(path)},${JSON.stringify(text)},${deleted})`);
          return { off: step.off, atEnd: step.scrollTop <= 0 || step.scrollTop >= step.max - 1, detail: step };
        },
        settle
      );
      return step as Step;
    };
    // A jump ends with its flash, once it has landed (lib/tree-symbol-sync.ts).
    const afterJump = async () => {
      await handled();
      await waitSettled(win.webContents, 'changes-jump');
      await wait(`window.deepAll('[data-here]',window.stream()).length>0`, 60);
      await settle();
    };
    const clickCrumb = async (path: string, label: string) => {
      const point = await js<{ x: number; y: number }>(`window.crumbCenter(${JSON.stringify(path)},${JSON.stringify(label)})`);
      sent++;
      win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await afterJump();
    };
    const press = async (keyCode: string, char?: string, modifiers: ('shift')[] = []) => {
      sent++;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (char) win.webContents.sendInputEvent({ type: 'char', keyCode: char, modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await handled();
      await settle();
    };
    const CLASS = 'Go to class ProductionRunner';
    const RUN = 'Go to function run';
    console.log('Pinning inside run():', JSON.stringify(await pinAt('src/runner.ts', 'value += 50 * 2;')));
    await wait(`window.jumpState('src/runner.ts').crumbs.length===2`);
    const pinned = await jumpState('src/runner.ts');
    console.log('Pinned inside run():', JSON.stringify(pinned));
    assert.ok(pinned.stuck && pinned.live === 'scope', `The header is pinned and follows the reader: ${JSON.stringify(pinned)}`);
    assert.deepEqual(pinned.crumbs.map((c) => c.label), [CLASS, RUN], 'Each pinned crumb is a button named for where it goes');
    assert.ok(pinned.crumbs.every((c) => c.shown === 'visible' && c.tab === 0), 'The pinned crumbs show and are in the tab order');
    assert.ok(pinned.crumbs.every((c) => c.hit >= 24), `Each pinned crumb's target is at least 24 px tall: ${JSON.stringify(pinned.crumbs)}`);
    assert.equal(pinned.hidden_slot, null, 'The pinned crumbs are not hidden from screen readers');
    assert.match(pinned.slotLabel ?? '', /^In runner\.ts, class ProductionRunner, function run$/, 'The pinned location has the hunk breadcrumb’s label');
    await shot('crumb-jump-before', '.commit-diff-stream');
    // The class's first line is hidden in the gap above run()'s hunk: the click shows every line from it down to the
    // hunk, and nothing above it, then scrolls it right under the pinned header, and it flashes.
    assert.equal(pinned.hidden, '20 lines hidden|3 lines hidden', 'The class line starts hidden');
    await clickCrumb('src/runner.ts', CLASS);
    const toClass = await jumpState('src/runner.ts');
    const classTop = await js<number>(`window.lineTop('src/runner.ts','export class ProductionRunner {')`);
    console.log('After the class crumb:', JSON.stringify({ ...toClass, crumbs: undefined }), 'line at', classTop);
    assert.ok(toClass.bottom !== null && Math.abs(classTop - toClass.bottom) <= 2, `The class's first line sits right under the pinned header: ${classTop} vs ${toClass.bottom}`);
    assert.equal(toClass.hidden, '1 line hidden|3 lines hidden', 'Every line from the class line down shows; the line above it stays hidden');
    assert.equal(await js<number>(`window.shownCount('src/runner.ts','readonly slot')`), 18, 'All the lines between the class line and the hunk show');
    assert.equal(await js<number>(`window.shownCount('src/runner.ts','Pinned crumb fixture')`), 0, 'Nothing above the class line shows');
    assert.ok(toClass.lines > pinned.lines, 'The lines were revealed');
    assert.equal(toClass.height, pinned.height, 'Pinning never changes the header’s height');
    const classFlash = await js<Flash[]>(`window.jumped('src/runner.ts')`);
    console.log('Flash after the class crumb:', JSON.stringify(classFlash));
    assert.deepEqual(classFlash.map((f) => [f.kind, f.anim, f.text, f.gutter]), [['line', 'gnosis-here-band', 'export class ProductionRunner {', true]], 'The class line is marked here, with its gutter cell');
    await shot('crumb-jump-after-class', '.commit-diff-stream');
    // From the keyboard: Enter on the innermost crumb goes to run()'s first line, under the pinned headers; focus stays.
    await pinAt('src/runner.ts', 'value += 60 * 2;');
    await js('document.activeElement?.blur()');
    await wait(`window.jumpState('src/runner.ts').crumbs.length===2`);
    // Tab reaches the pinned crumbs: into the outer one, then on to the innermost.
    await js(`[...window.stickyRow('src/runner.ts').querySelectorAll('[data-stuck] .diff-gap-live button[data-jump]')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(CLASS)}).focus()`);
    await press('Tab');
    const crumbFocus = await jumpState('src/runner.ts');
    assert.equal(crumbFocus.active, RUN, 'Tab moves to the innermost pinned crumb');
    assert.ok(crumbFocus.stuck && crumbFocus.live === 'scope' && crumbFocus.crumbs.every((c) => c.shown === 'visible'), `Focus keeps the pinned crumbs: ${JSON.stringify(crumbFocus)}`);
    assert.ok(crumbFocus.ring && crumbFocus.ring !== 'none', `The focus ring shows: ${crumbFocus.ring}`);
    await press('Enter', '\r');
    await afterJump();
    const toRun = await jumpState('src/runner.ts');
    const runTop = await js<number>(`window.lineTop('src/runner.ts','run(input: number): number {')`);
    console.log('After Enter on run():', JSON.stringify({ ...toRun, crumbs: undefined }), 'line at', runTop);
    assert.ok(toRun.stuck && toRun.bottom !== null && Math.abs(runTop - toRun.bottom) <= 2, `run()'s first line sits right under the pinned header: ${runTop} vs ${toRun.bottom}`);
    assert.equal(toRun.active, RUN, 'Focus stays on the pinned crumb');
    assert.equal(toRun.lines, toClass.lines, 'Nothing more was revealed: run()’s first line showed');
    assert.equal(toRun.height, pinned.height, 'The header keeps its height');
    // The line it landed on flashes, as a review check's line does, and only that line; nothing moves.
    const runFlash = await js<Flash[]>(`window.jumped('src/runner.ts')`);
    console.log('Flash after Enter on run():', JSON.stringify(runFlash));
    assert.equal(runFlash.length, 1, `Only the line jumped to flashes; the bar's flash ended: ${JSON.stringify(runFlash)}`);
    assert.deepEqual([runFlash[0].kind, runFlash[0].anim, runFlash[0].gutter], ['line', 'gnosis-here-band', true], 'The line is marked here');
    // The gutter's number takes the lifted ring blue (--code-ring-strong, lib/diff-here.ts), read from the token so the
    // check follows it; no bar on its edge (DESIGN.md, No side-stripe indicators).
    const hereInk = await js<string>(
      "(()=>{const e=document.createElement('span');e.style.color='var(--code-ring-strong)';document.body.append(e);const c=getComputedStyle(e).color;e.remove();return c})()"
    );
    assert.notEqual(hereInk, 'rgb(0, 0, 0)', `--code-ring-strong resolves: ${hereInk}`);
    assert.equal(runFlash[0].edge, hereInk, `The gutter's number is marked: ${runFlash[0].edge}`);
    assert.match(runFlash[0].text, /run\(input: number\): number \{/, 'It is the definition’s first line');
    assert.equal(runFlash[0].top, runTop, 'The flash moves nothing');
    // HERE_MS (lib/diff-here.ts) from the landing; a busy runner runs the timer late.
    await wait(`window.jumped('src/runner.ts').length===0`, 150);
    assert.deepEqual(await js(`window.jumped('src/runner.ts')`), [], 'The band goes after 2 s');
    assert.equal(await js<number>(`window.deepAll('[data-here]',window.stickyRow('src/runner.ts')).length`), 0, 'and from the gutter too');
    assert.equal(await js<number>(`window.lineTop('src/runner.ts','run(input: number): number {')`), runTop, 'and nothing moved');
    assert.equal((await jumpState('src/runner.ts')).lines, toClass.lines, 'Nothing was revealed');
    // Reduced motion: the settled band, still, for as long, with no animation.
    await motion('reduce');
    assert.equal(await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`), true, 'Reduced motion is emulated');
    await press('Enter', '\r');
    await afterJump();
    const stillFlash = await js<Flash[]>(`window.jumped('src/runner.ts')`);
    console.log('Flash with reduced motion:', JSON.stringify(stillFlash));
    assert.deepEqual(stillFlash.map((f) => [f.kind, f.anim]), [['line', 'none']], 'Reduced motion: a still band, no animation');
    await wait(`window.jumped('src/runner.ts').length===0`, 150);
    assert.deepEqual(await js(`window.jumped('src/runner.ts')`), [], 'The still band goes too');
    await motion('no-preference');
    await shot('crumb-jump-keyboard', '.commit-diff-stream');
    // Mid-flash, light and dark: Enter again on the same crumb flashes the line again.
    if (process.env.GNOSIS_SYNTAX_SCOPE_SHOT)
      for (const dark of [false, true]) {
        await js(`document.documentElement.classList.toggle('dark',${dark})`);
        await settle();
        await press('Enter', '\r');
        // Captured while the line is marked: the mark lasts HERE_MS (2 s) from the landing.
        await wait(`window.jumped('src/runner.ts').length>0`, 50);
        const r = await js<{ x: number; y: number; width: number; height: number }>(
          `(()=>{const b=document.querySelector('.commit-diff-stream').getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(b.top),width:Math.round(b.width),height:220}})()`
        );
        console.log(`SHOT crumb-jump-flash-${dark ? 'dark' : 'light'} ${(await win.webContents.capturePage(r)).toPNG().toString('base64')}`);
      }
    await js(`document.documentElement.classList.toggle('dark',false)`);
    // Shift+Tab reaches the class crumb; Space goes there.
    await press('Tab', undefined, ['shift']);
    assert.equal((await jumpState('src/runner.ts')).active, CLASS, 'Shift+Tab moves to the outer pinned crumb');
    await press('Space', ' ');
    await afterJump();
    const bySpace = await js<number>(`window.lineTop('src/runner.ts','export class ProductionRunner {')`);
    const spaced = await jumpState('src/runner.ts');
    assert.ok(spaced.bottom !== null && Math.abs(bySpace - spaced.bottom) <= 2, `Space goes to the class line too: ${bySpace} vs ${spaced.bottom}`);
    assert.equal(spaced.lines, toClass.lines, 'Nothing more was revealed');
    await js('document.activeElement?.blur()');
    // A hunk that only deletes (`src/pruner.ts`): a deleted line is named by the old file's definitions, and its
    // crumbs go to their first lines by their old numbers: prune()'s shows, Pruner's is revealed from the gap above.
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='pruner.ts').click()");
    await wait(`window.symbols('src/pruner.ts').length>=1`);
    await released();
    await js(`window.stickyRow('src/pruner.ts').querySelector('.changes-diff').style.width='680px';void 0`);
    await pinAt('src/pruner.ts', 'n += 50;', true);
    await wait(`window.jumpState('src/pruner.ts').crumbs.length===2`);
    const inOld = await jumpState('src/pruner.ts');
    console.log('Pinned on a deleted line in prune():', JSON.stringify(inOld.crumbs));
    assert.deepEqual(
      inOld.crumbs.map((c) => [c.label, c.side]),
      [['Go to class Pruner', 'before'], ['Go to function prune', 'before']],
      'Deleted lines use the old side’s definitions'
    );
    await clickCrumb('src/pruner.ts', 'Go to function prune');
    const toPrune = await jumpState('src/pruner.ts');
    const pruneTop = await js<number>(`window.lineTop('src/pruner.ts','prune(): number {')`);
    assert.ok(toPrune.bottom !== null && Math.abs(pruneTop - toPrune.bottom) <= 2, `prune()'s first line sits right under the pinned header: ${pruneTop} vs ${toPrune.bottom}`);
    assert.equal(toPrune.lines, inOld.lines, 'Nothing was revealed');
    await pinAt('src/pruner.ts', 'n += 70;', true);
    await clickCrumb('src/pruner.ts', 'Go to class Pruner');
    const toPruner = await jumpState('src/pruner.ts');
    const prunerTop = await js<number>(`window.lineTop('src/pruner.ts','export class Pruner {')`);
    assert.ok(toPruner.bottom !== null && Math.abs(prunerTop - toPruner.bottom) <= 2, `Pruner's first line sits right under the pinned header: ${prunerTop} vs ${toPruner.bottom}`);
    assert.equal(await js<number>(`window.shownCount('src/pruner.ts','readonly mark')`), 18, 'All the lines between the class line and the hunk show');
    assert.equal(await js<number>(`window.shownCount('src/pruner.ts','Pinned crumb fixture')`), 0, 'Nothing above the class line shows');
    assert.match(toPruner.hidden, /^1 line hidden\|/, `Only the line above the class stays hidden: ${toPruner.hidden}`);
    assert.deepEqual((await js<Flash[]>(`window.jumped('src/pruner.ts')`)).map((f) => f.text), ['export class Pruner {'], 'The class line flashes');
    // A sliced hunk (#353): the target's slice is far above, outside the viewport, and lands as exactly.
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='sticky.ts').click()");
    await wait(`window.symbols('src/sticky.ts').length>=2`);
    await released();
    await pinAt('src/sticky.ts', 'value -= 190 * 2;');
    await wait(`window.jumpState('src/sticky.ts').crumbs.length>0`);
    const inSecond = await jumpState('src/sticky.ts');
    assert.ok(inSecond.crumbs.some((c) => c.label === 'Go to function second'), `Pinned in second(): ${JSON.stringify(inSecond.crumbs)}`);
    await clickCrumb('src/sticky.ts', 'Go to function second');
    const toSecond = await jumpState('src/sticky.ts');
    const secondTop = await js<number>(`window.lineTop('src/sticky.ts','export function second(')`);
    assert.ok(toSecond.bottom !== null && Math.abs(secondTop - toSecond.bottom) <= 2, `second()'s first line sits right under the pinned header: ${secondTop} vs ${toSecond.bottom}`);
    assert.equal(toSecond.hidden, inSecond.hidden, 'Nothing was revealed');
    assert.equal(toSecond.height, inSecond.height, 'The header keeps its height');
    // A large reveal (`src/far.ts`): 230 hidden lines between the class line and work(). The jump reveals them, then
    // eases there over several frames, with no long task, and lands on the class line.
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='far.ts').click()");
    await wait(`window.symbols('src/far.ts').length>=1`);
    await released();
    await js(`window.stickyRow('src/far.ts').querySelector('.changes-diff').style.width='680px';void 0`);
    await pinAt('src/far.ts', 'total += 40 * 2;');
    await wait(`window.jumpState('src/far.ts').crumbs.length===2`);
    const inWork = await jumpState('src/far.ts');
    assert.match(inWork.hidden, /^231 lines hidden/, `The class line starts 231 lines into the hidden gap: ${inWork.hidden}`);
    await js('window.__longTasks=[];window.sampleScroll()');
    const revealStart = Date.now();
    await clickCrumb('src/far.ts', 'Go to class FarRunner');
    const revealMs = Date.now() - revealStart;
    // The flash lasts HERE_MS from landing: keep what it marked as soon as it shows, not after the 90 sampled frames,
    // which take longer than that on a slow runner.
    await wait(`(window.__farFlash=window.jumped('src/far.ts').map(f=>f.text)).length>0`);
    await wait('window.__samples.length>=90');
    const toFar = await jumpState('src/far.ts');
    const farTop = await js<number>(`window.lineTop('src/far.ts','export class FarRunner {')`);
    const samples = await js<number[]>('window.__samples');
    const steps = samples.filter((v, i) => i > 0 && v !== samples[i - 1]).length;
    const longTasks = await js<{ duration: number }[]>('window.__longTasks');
    console.log('Large reveal:', JSON.stringify({ revealMs, steps, longTasks: longTasks.map((t) => Math.round(t.duration)), hidden: toFar.hidden, lines: [inWork.lines, toFar.lines] }));
    assert.ok(toFar.bottom !== null && Math.abs(farTop - toFar.bottom) <= 2, `The class line sits right under the pinned header after the reveal: ${farTop} vs ${toFar.bottom}`);
    assert.equal(await js<number>(`window.shownCount('src/far.ts','readonly far')`), 230, 'All 230 lines between the class line and the hunk show');
    assert.equal(await js<number>(`window.shownCount('src/far.ts','Pinned crumb fixture')`), 0, 'Nothing above the class line shows');
    // The easing's frame count (`steps`) depends on the machine, so it is only logged above.
    assertPerf('syntax scope: longest task revealing 230 lines and easing there', Math.max(0, ...longTasks.map((t) => Math.round(t.duration))), perfBudget(50), { detail: JSON.stringify(longTasks.map((t) => Math.round(t.duration))) });
    assert.deepEqual(await js<string[]>('window.__farFlash'), ['export class FarRunner {'], 'The class line flashes');
    // The reader's wheel stops the scroll part way.
    await pinAt('src/far.ts', 'total += 50 * 2;');
    await wait(`window.jumpState('src/far.ts').crumbs.length===2`);
    const beforeCancel = await js<number>('Math.round(window.stream().scrollTop)');
    const cancelAt = await js<{ x: number; y: number }>(`window.crumbCenter('src/far.ts','Go to class FarRunner')`);
    // A wheel event at the jump's first scroll: the scroll has started and cannot have landed. Counting frames instead
    // let a slow macOS runner (frames of ~80 ms) cover most of the distance before the wheel arrived.
    await js(`(()=>{const s=window.stream();s.addEventListener('scroll',()=>{window.__wheelAt=Math.round(s.scrollTop);s.dispatchEvent(new WheelEvent('wheel'))},{once:true})})()`);
    sent++;
    win.webContents.sendInputEvent({ type: 'mouseDown', x: cancelAt.x, y: cancelAt.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: cancelAt.x, y: cancelAt.y, button: 'left', clickCount: 1 });
    // Stopped, or landed if the stop failed.
    await handled();
    await waitSettled(win.webContents, 'changes-jump');
    const cancelled = await js<number>('Math.round(window.stream().scrollTop)');
    const stillFar = await js<number | null>(`window.lineTop('src/far.ts','export class FarRunner {')`);
    console.log('Cancelled jump:', JSON.stringify({ beforeCancel, wheelAt: await js<number>('window.__wheelAt'), cancelled, classLine: stillFar }));
    assert.ok(stillFar === null || Math.abs(stillFar - (inWork.bottom ?? 0)) > 50, 'Wheel input stops the scroll before it lands');
    assert.deepEqual(await js(`window.jumped('src/far.ts')`), [], 'A stopped jump does not flash');
    // Reduced motion: the jump lands in one frame.
    await motion('reduce');
    await pinAt('src/far.ts', 'total += 40 * 2;');
    await wait(`window.jumpState('src/far.ts').crumbs.length===2`);
    // Recording starts, with the place before the jump, and settles a frame before the click: a reduced-motion jump
    // lands within the click itself (as tests/breadcrumb-nav-browser.ts).
    await js('window.sampleScroll()');
    await wait('window.__samples.length>=2');
    await clickCrumb('src/far.ts', 'Go to class FarRunner');
    await wait('window.__samples.length>=90');
    const instant = await js<number[]>('window.__samples');
    const moves = instant.filter((v, i) => i > 0 && v !== instant[i - 1]);
    console.log('Reduced-motion jump scrollTops:', JSON.stringify(moves));
    assert.ok(moves.length >= 1 && Math.abs(moves[0] - instant.at(-1)!) <= 2, `Reduced motion: the first move lands: ${JSON.stringify(moves)}`);
    await motion('no-preference');

    // ═══ Pinned hunk headers in the stack's Changes (#395) ═══
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      // As in Changes: provisional scopes (shown before the parse lands) don't count.
      window.symbols=p=>[...(window.stickyRow(p)?.querySelectorAll('.diff-gap-scope:not([data-provisional]) .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));
      void 0;`);
    await installSticky();
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('bounded command queue')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open stack')");
    await click('Open stack');
    await wait("!!document.querySelector('.pr-overview-tabs')");
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='sticky.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='sticky.ts').click()");
    await wait(`window.symbols('src/sticky.ts').length>=2`);
    assert.deepEqual(await js('window.symbols("src/sticky.ts")'), stickyCrumbs, 'Stack changes: the parsed scopes of sticky.ts');
    await released();
    await checkPinned('Stack changes', 'src/sticky.ts', stickyCrumbs);
    await shot('stack-sticky-mid-hunk', '.commit-diff-stream');
    // A very long path keeps the file header on one row: the path shortens from the left, the actions stay beside it.
    const longPath = await js<{ before: number; after: number; actionsTop: number; titleTop: number; name: boolean }>(`(()=>{
      // Set the header's own width: CI desktops (Windows: 1024px) can clamp the window below what this check needs.
      const head=[...document.querySelectorAll('.changes-file-header')].find(e=>e.getClientRects().length);
      if(!head) throw Error('Missing a file header');
      head.style.width='1100px'; head.style.maxWidth='none';
      const before=head.getBoundingClientRect().height;
      const dir=head.querySelector('.changes-file-dir'), name=head.querySelector('.changes-file-name');
      if(dir) dir.textContent='project/workers/SimulationWorkers.Domains/AI/Agents/Activities/Conditions/Agent/Deeply/Nested/Folder/';
      name.textContent='CanLearnSchematicBinaryConsiderationCondition.cs';
      const after=head.getBoundingClientRect().height;
      const actions=head.querySelector('.changes-file-actions').getBoundingClientRect(), title=head.querySelector('.changes-file-title').getBoundingClientRect();
      const n=name.getBoundingClientRect();
      return {before,after,actionsTop:Math.round(actions.top),titleTop:Math.round(title.top),name:n.width>=40&&n.right<=title.right+1};
    })()`);
    assert.ok(Math.abs(longPath.after - longPath.before) <= 1, `A long path keeps the file header one row tall: ${JSON.stringify(longPath)}`);
    assert.ok(Math.abs(longPath.actionsTop - longPath.titleTop) <= 12, `The actions stay beside a long path: ${JSON.stringify(longPath)}`);
    assert.ok(longPath.name, `The file name stays visible inside the title: ${JSON.stringify(longPath)}`);

    // ── Public API changed (#397), on tests/fixtures/public-api.ts ──
    // Summary counts the file from its patch and says so; Changes compares both versions of it; an explanation's
    // header shows what the explanation saved, through the same header.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&public-api`);
    await waitForWorkbenchQueue(win.webContents);
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await click('Open PR');
    const apiRow = '[data-file-categories] [data-public-api-row]';
    await wait(`document.querySelector(${JSON.stringify(apiRow)} + ' .file-category-count')?.textContent==='1'`);
    assert.equal(await js(`document.querySelector(${JSON.stringify(apiRow)} + ' .file-category-skip').textContent.trim()`), 'Diff only');
    await js(`document.querySelector(${JSON.stringify(apiRow)} + ' .file-category-toggle').click()`);
    await wait(`document.querySelector(${JSON.stringify(apiRow)} + ' .file-category-path')?.textContent==='src/client.go'`);
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(apiRow)} + ' .file-category-file').title`), /^Changed: Client\.Refund\(\)\nChanged: Connect\(\)\nRead from the diff only/);
    await js(`document.querySelector(${JSON.stringify(apiRow)} + ' .file-category-file').click()`);
    const clientApi = `document.querySelector('.commit-stream-row[data-file="src/client.go"] .changes-file-api')`;
    await wait(`${clientApi}?.dataset.publicApi==='compared'`);
    assert.equal(await js(`${clientApi}.firstChild.textContent.trim()`), 'Public API changed');
    assert.equal(
      await js(`${clientApi}.title`),
      'Changed: Client.Refund()\nChanged: Connect()\nCompared from both versions of the file.',
      'The unexported helper send() is not listed'
    );
    await click('Review queue');
    await wait("!!document.querySelector('.queue-row-main')");
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await click('Open AI explanation');
    const explained = "document.querySelector('.explanation-reader .changes-file-api')";
    await wait(`!!${explained}`, 500);
    assert.equal(await js(`${explained}.dataset.publicApi`), 'compared');
    assert.match(await js<string>(`${explained}.title`), /^Changed: CommandQueue\.enqueue\(\)\nAdded: QueueFull\n/);
    assert.deepEqual(errors, [], 'No console errors');
    console.log(
      'Syntax scope browser checks passed: breadcrumbs, crumb reveals, Show whole function, default open, fallback, worker parsing, loading on view, prefetch, the read bound, the language setting and pinned hunk headers.'
    );
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});
