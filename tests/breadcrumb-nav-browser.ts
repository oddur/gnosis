import { aimDiffLine, loadWorkbenchPage, waitFor, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { assertPerf, perfBudget } from './perf-budget';

/**
 * Breadcrumb navigation, the whole matrix (#417, #394, show scope), on the synthetic files in
 * tests/fixtures/breadcrumb-nav.ts (`?breadcrumb-nav`).
 *
 * - Languages: TypeScript four levels deep, Rust `mod › impl › fn`, C# `namespace › class › property` and `› method`,
 *   Python, Go and Java; a hunk at the top level.
 * - A pinned crumb jumps: it reveals every line from its definition down to the reader and nothing above it, lands the
 *   definition's first line right under the pinned headers and marks it "here"; the hunk's own (unpinned) crumbs
 *   reveal instead.
 * - Gaps: the definition hidden in a gap, in another hunk above, and 240 lines above, revealed into a sliced hunk whose
 *   slices mount late. Sides: a hunk that only deletes, by the old file's numbers; split and unified layouts.
 * - Input and motion: mouse, Tab, Enter and Space, focus kept on the pinned crumb, rapid repeated jumps, a jump stopped
 *   by the wheel or a key, reduced motion.
 * - Reading position: the pinned breadcrumb follows the reader after a jump, folds with "…" when narrow, and the header
 *   never changes height.
 * - Show scope: short definitions show whole with their rail, join, collapse per hunk and by the setting; crumbs jump
 *   inside them.
 * - The outline (#394): what each file changes, jumping from it by mouse and keyboard, and per-symbol Viewed with the
 *   offer to mark the file.
 * - An Explanation topic with the same files: the same core checks in a slide, and the same ticks.
 * - Performance: no long tasks; scroll frames while the pinned header follows the reader.
 *
 * Every check sets the diff's own width, so none depends on the window's: Windows CI desktops are 1024 px wide.
 * With GNOSIS_NAV_SHOTS=1 it prints `NAVSHOT <name> <base64 PNG>` review screenshots instead, light and dark, at 1280 and
 * 760 px.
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
    const find = `[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()===${JSON.stringify(label)}||e.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(`!!${find}`);
    await js(`(()=>{const e=${find};e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`);
  };
  // A PR overview tab the reader chose shows.
  const tabShown = (label: string) =>
    wait(`[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].some(t=>t.textContent.trim()===${JSON.stringify(label)}&&t.getAttribute('aria-selected')==='true')`);
  // Which surface the checks are on: Changes' stream, or an Explanation topic, which has no stream.
  let onTopic = false;
  // Settled signals (lib/test-settled.ts): Changes' stream is still with its rows drawn at their measured heights, and
  // each diff has read its pinned headers for where the view is now.
  const settle = async () => {
    if (!onTopic) await waitSettled(win.webContents, 'diff-stream');
    await waitSettled(win.webContents, 'pinned-headers');
  };
  // A file chosen in the tree is scrolled to and then held in place a while (components/CommitDiffStream.tsx,
  // lib/jump-retry.ts). Once the jump has put the file where it was asked, a wheel event ends the hold, as the reader's
  // own scrolling does, so a scroll of the check's own is not put back.
  const released = async () => {
    await waitSettled(win.webContents, 'diff-stream-hold');
    await js(`document.querySelector('.commit-diff-stream')?.dispatchEvent(new WheelEvent('wheel',{bubbles:true}));void 0`);
  };
  // The window has its new size, the page has heard of it, and the diffs have laid out at it.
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
  // Inputs sent, and (window.__inputs) handled: a check made after input waits until the page has handled it, as input
  // and scripts reach the page on separate channels, and input can come later on a busy runner.
  let sent = 0;
  const handled = () => wait(`window.__inputs>=${sent}`);
  const press = async (keyCode: string, char?: string, modifiers: 'shift'[] = []) => {
    sent++;
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (char) win.webContents.sendInputEvent({ type: 'char', keyCode: char, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await handled();
    await settle();
  };
  const clickPoint = (point: { x: number; y: number }) => {
    sent++;
    win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  };
  // Hosted macOS and Windows runners report prefers-reduced-motion: reduce. Every check runs under an emulated
  // preference: no-preference, except the reduced-motion checks, which ask for reduce.
  const motion = async (value: 'reduce' | 'no-preference' | 'system') => {
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: value === 'system' ? [] : [{ name: 'prefers-reduced-motion', value }],
    });
  };
  const reducedMotion = (on: boolean) => motion(on ? 'reduce' : 'no-preference');
  /** Once, what the system asks for, without the emulation: hosted macOS and Windows runners report reduce. */
  let logged = false;
  const logMotion = async () => {
    if (logged) return;
    logged = true;
    await motion('system');
    console.log('The system reports prefers-reduced-motion: reduce:', await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`));
    await motion('no-preference');
  };
  /** Long tasks over the scaled budget: a jump that reveals and renders a 200-row slice runs one render task by design
   * (#353), about 17 ms here and up to 50 ms on a slow CI runner. */
  const longest = (tasks: number[]) => Math.max(0, ...tasks);

  /** Helpers in the page, for a diff's root (a Changes row or a topic's file group) and the scroller it is in. */
  const install = () =>
    js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      window.__longTasks=[];new PerformanceObserver(l=>{for(const e of l.getEntries())window.__longTasks.push({start:e.startTime,duration:e.duration})}).observe({type:'longtask'});
      window.q=s=>document.querySelector(s);
      if(window.__inputs===undefined){window.__inputs=0;for(const type of ['mouseup','keyup'])addEventListener(type,()=>window.__inputs++,true)}
      window.symbols=root=>[...(window.q(root)?.querySelectorAll('.diff-gap-where > .diff-gap-scope:not([data-provisional]) .diff-gap-symbol')??[])].map(e=>[...e.querySelectorAll('.diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '));
      window.lineRow=(root,text,deleted)=>window.deepAll('[data-line]',window.q(root)).find(e=>e.textContent.includes(text)&&(e.dataset.lineType==='change-deletion')===!!deleted&&e.getBoundingClientRect().height>0);
      window.lineTop=(root,text,deleted)=>{const l=window.lineRow(root,text,deleted);return l?Math.round(l.getBoundingClientRect().top):null};
      window.shownCount=(root,text)=>new Set(window.deepAll('[data-line]',window.q(root)).filter(e=>e.textContent.includes(text)&&e.getBoundingClientRect().height>0).map(e=>e.textContent)).size;
      window.under=root=>{const r=window.q(root);return r.querySelector('.changes-file-header').getBoundingClientRect().bottom-1+r.querySelector('[data-hunk-header]').offsetHeight};
      // Scrolling the line with \`text\` to right under the pinned headers (pin, below): first near the scroller's top, so
      // the file's header pins there, then one aim at right under the pinned headers at a time. A wheel event ends any
      // hold on the view, as the reader's own scrolling does.
      window.pinNear=(root,scroller,text,deleted)=>{const s=window.q(scroller);const l=window.lineRow(root,text,deleted);
        if(l){s.dispatchEvent(new WheelEvent('wheel'));s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-150}};
      window.pinStep=(root,scroller,text,deleted)=>{const s=window.q(scroller);const l=window.lineRow(root,text,deleted);if(!l)throw Error('No line '+text+' in '+root);
        const off=l.getBoundingClientRect().top-window.under(root);if(Math.abs(off)>1){s.dispatchEvent(new WheelEvent('wheel'));s.scrollTop+=off}return off};
      // One scroll, as a jump, a review check or a deep link makes: the line straight to right under where the headers pin,
      // with no stop between (arrive, below). A file never shown is laid out only once it nears the view: its top first
      // just shows at the bottom of the view, so its hunk header is partly in view there, as when a reader's jump starts.
      window.arriveStart=(root,scroller)=>{const s=window.q(scroller);s.scrollTop+=window.q(root).getBoundingClientRect().top-(s.getBoundingClientRect().bottom-120)};
      // Its hunk header only partly in view at the bottom, the hardest start: from there to pinned, it is never wholly in view.
      // window.__aimDetail says what the aim saw: the header's place and height, and the scroller before and after.
      window.arriveEdge=(root,scroller)=>{const s=window.q(scroller);const h=window.q(root).querySelectorAll('[data-hunk-header]');const head=h[h.length-1];
        const r=head.getBoundingClientRect(),v=s.getBoundingClientRect(),from=s.scrollTop;
        const off=r.top-(v.bottom-head.offsetHeight/2);if(Math.abs(off)>1)s.scrollTop+=off;
        window.__aimDetail={head:[Math.round(r.top),Math.round(r.bottom),head.offsetHeight],stuck:head.hasAttribute('data-stuck'),view:[Math.round(v.top),Math.round(v.bottom)],
          scrollTop:[Math.round(from),Math.round(s.scrollTop)],scrollHeight:s.scrollHeight,client:[s.clientWidth,s.clientHeight],headers:h.length};return off};
      window.arriveFrom=root=>{const r=window.q(root);window.__arriveBefore=[...r.querySelectorAll('[data-hunk-header]')].at(-1)?.getBoundingClientRect().top};
      window.arriveUnder=(root,scroller)=>{const s=window.q(scroller);const r=window.q(root);return s.getBoundingClientRect().top+r.querySelector('.changes-file-header').offsetHeight-1+r.querySelector('[data-hunk-header]').offsetHeight};
      window.arriveStep=(root,scroller,text)=>{const s=window.q(scroller);const l=window.lineRow(root,text,false);const off=l.getBoundingClientRect().top-window.arriveUnder(root,scroller);
        if(Math.abs(off)>1)s.scrollTop+=off;return off};
      window.arrived=(root,scroller,text)=>({before:Math.round(window.__arriveBefore??-1),line:Math.round(window.lineRow(root,text,false).getBoundingClientRect().top),under:Math.round(window.arriveUnder(root,scroller))});
      window.jumpState=root=>{const r=window.q(root);const h=r.querySelector('[data-hunk-header][data-stuck]');const b=h?.getBoundingClientRect();const a=document.activeElement;
        const slot=h?.querySelector('.diff-gap-live');
        return {stuck:!!h,live:h?.dataset.live??null,bottom:b?Math.round(b.bottom):null,height:b?Math.round(b.height):null,
          lines:window.deepAll('[data-line]',r).length,hidden:[...r.querySelectorAll('.diff-gap[data-gap]')].map(g=>g.getAttribute('aria-label')).join('|'),
          crumbs:slot?[...slot.querySelectorAll('button[data-jump]')].map(b=>b.getAttribute('aria-label')):[],
          shown:slot?[...slot.querySelectorAll(':scope > .diff-gap-crumb-group:not([data-collapsed]) button[data-jump]')].map(b=>b.getAttribute('aria-label')):[],
          more:slot?.querySelector('.diff-gap-more')?getComputedStyle(slot.querySelector('.diff-gap-more')).display:null,
          slotLabel:slot?.getAttribute('aria-label')??null,
          active:a?.matches?.('.diff-gap-live button[data-jump]')?a.getAttribute('aria-label'):null}};
      // A pinned crumb's centre, or, folded into "…", the centre of "…" and \`folded\`.
      window.crumbCenter=(root,label)=>{const h=window.q(root).querySelector('[data-stuck]');const b=[...(h?.querySelectorAll('.diff-gap-live button[data-jump]')??[])].find(b=>b.getAttribute('aria-label')===label);
        if(!b)throw Error('No pinned crumb '+label+' in '+root);let r=b.getBoundingClientRect();const folded=!r.width;
        if(folded)r=h.querySelector('.diff-gap-live button[data-more]').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),folded}};
      window.foldedCenter=(root,label)=>{const b=[...window.q(root).querySelectorAll('.diff-gap-folded button[data-jump]')].find(b=>b.getAttribute('aria-label')===label);
        if(!b)throw Error('No folded crumb '+label);const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}};
      // The centre of a control in a file's outline, with the file's top at the top of its scroller, so no pinned header
      // covers it (center, below): one aim of the file's top at a time, then the control's centre.
      window.topStep=(root,scroller)=>{const s=window.q(scroller);const off=window.q(root).getBoundingClientRect().top-s.getBoundingClientRect().top;if(Math.abs(off)>1)s.scrollTop+=off;return off};
      window.centerOf=(root,selector)=>{const b=window.q(root).querySelector(selector);if(!b)throw Error('Missing '+selector);const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}};
      // Where the reader was taken (lib/diff-here.ts): marked lines and bars, with their band and gutter.
      window.hereMarks=root=>window.deepAll('[data-here]',window.q(root)).filter(e=>!e.matches('[data-column-number],[data-gutter-buffer]')&&e.getAttribute('data-here-part')!=='body').map(e=>{const bar=e.matches('.diff-gap');const c=getComputedStyle(e,bar?'::before':'::after');
        const i=e.getAttribute('data-line-index');const col=e.closest('[data-deletions],[data-additions]')??e.closest('[data-code]');const g=i!==null&&col?col.querySelector('[data-column-number][data-line-index="'+i+'"]'):null;
        return {kind:e.matches('[data-line]')?'line':bar?'bar':'other',text:e.textContent.trim().slice(0,48),anim:c.animationName.replace(/-[ab]$/,''),band:c.backgroundColor,gutter:g?g.hasAttribute('data-here'):null,top:Math.round(e.getBoundingClientRect().top)}});
      // A section's mark (lib/diff-here.ts): its signature rows, how many rows its body has, which visual rows each column
      // of a split diff marks, its empty-row buffers, and its gap bars.
      window.sectionMarks=root=>{const r=window.q(root);const out={sig:[],body:0,bodyTexts:[],del:[],add:[],buffers:0,bars:r.querySelectorAll('.diff-gap[data-here]').length,parts:[]};
        for(const host of r.querySelectorAll('diffs-container')){const sr=host.shadowRoot;if(!sr)continue;const split=!!sr.querySelector('[data-deletions]');
          for(const e of sr.querySelectorAll('[data-here]')){if(e.matches('[data-content-buffer],[data-gutter-buffer]')){out.buffers++;continue}
            if(!e.matches('[data-line]'))continue;const parts=(e.getAttribute('data-line-index')??'').split(',');const at=Number(split&&parts.length>1?parts[1]:parts[0]);
            if(split)(e.closest('[data-deletions]')?out.del:out.add).push(at);
            out.bottom=Math.max(out.bottom??-Infinity,Math.round(e.getBoundingClientRect().bottom));
            if(e.getAttribute('data-here-part')==='body'){out.body++;out.bodyTexts.push(e.textContent.trim())}else out.sig.push(e.textContent.trim())}}
        out.del=[...new Set(out.del)].sort((a,b)=>a-b);out.add=[...new Set(out.add)].sort((a,b)=>a-b);out.bodyTexts=out.bodyTexts.slice(0,400);return out};
      // The scroller's scrollTop from now (the first sample is taken at once, so a jump that lands before the next frame
      // still shows as a move) and on each of the next 90 frames, into window.__samples. timing-ok: measure
      window.sampleScroll=scroller=>{const s=window.q(scroller);const v=[Math.round(s.scrollTop)];window.__samples=v;let n=0;const t=()=>{v.push(Math.round(s.scrollTop));if(++n<90)requestAnimationFrame(t)};requestAnimationFrame(t);void 0};
      // Show scope's rails: the gutter cells marked, by their line number.
      window.rails=root=>window.deepAll('[data-column-number][data-scope-rail]',window.q(root)).filter(c=>!c.closest('[data-deletions]')).map(c=>c.getAttribute('data-column-number')+':'+c.getAttribute('data-scope-rail'));
      window.headerActions=root=>[...window.q(root).querySelectorAll('.diff-gap-act > button')].map(b=>b.textContent.trim());
      window.outline=root=>{const o=window.q(root)?.querySelector('.diff-outline');if(!o)return null;
        return {summary:o.querySelector('.diff-outline-summary')?.textContent.trim(),pending:o.hasAttribute('data-pending'),expanded:o.hasAttribute('data-expanded'),
          chips:[...o.querySelectorAll('.diff-outline-chip[data-change]')].map(c=>c.dataset.change+':'+c.querySelector('.diff-outline-go').textContent.trim()+(c.dataset.viewed?':viewed':'')),
          rows:[...o.querySelectorAll('.diff-outline-row')].map(r=>r.dataset.change+':'+r.querySelector('.diff-outline-go').textContent.trim()+':'+(r.querySelector('input').checked?'ticked':'open')),
          progress:o.querySelector('.diff-outline-end')?.textContent.trim()??null,height:Math.round(o.querySelector('.diff-outline-bar').getBoundingClientRect().height)}};
      // Every contents read, by path: added and deleted files read nothing, their patch is the file.
      // By PR too: the queue prepares other PRs in the background, and in this fixture every PR lists the same files.
      if(!window.navReads){window.navReads=[];window.navReadUrls=[];for(const name of ['getPrChangeFile','getPrChangeFileAfter']){const read=window.electronAPI[name];
        window.electronAPI[name]=(r,...rest)=>{window.navReads.push(r.path);window.navReadUrls.push(r.url+' '+r.path);return read(r,...rest)}}}
      void 0`);
  const select = async (name: string) => {
    await js(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)}).click()`);
    await released();
  };
  /**
   * Aims `step` (a page function that moves to its target and returns how far off it was) until the target is in place,
   * each time once the diffs near the view have taken their real heights (aimDiffLine). Files above mount and take their
   * heights as they come near (a topic's file groups are content-visibility: auto), so an aim can land short while the
   * layout still moves; once it has settled, a target that still moves fails as a layout shift.
   */
  const aim = (step: string, scroller: string) =>
    aimDiffLine(
      win.webContents,
      step,
      () => js<{ off: number; atEnd: boolean; detail?: unknown }>(`(()=>{window.__aimDetail=undefined;const off=${step};const s=window.q(${JSON.stringify(scroller)});return {off,atEnd:s.scrollTop<=0||s.scrollTop>=s.scrollHeight-s.clientHeight-1,detail:window.__aimDetail}})()`),
      settle
    );
  /** Scrolls the line with `text` to right under the pinned headers, until it holds still. */
  const pinAt = async (root: string, scroller: string, text: string, deleted = false) => {
    const args = `${JSON.stringify(root)},${JSON.stringify(scroller)},${JSON.stringify(text)},${deleted}`;
    // A long hunk mounts its rows over a few tasks after the file shows: the line is aimed at once it is drawn.
    await wait(`!!window.lineRow(${JSON.stringify(root)},${JSON.stringify(text)},${deleted})`);
    await js(`window.pinNear(${args})`);
    await settle();
    await aim(`window.pinStep(${args})`, scroller);
  };
  /** One scroll from a file's top at the bottom of the view straight to `text` under the pinned headers (arriveStart). */
  const arrive = async (root: string, scroller: string, text: string) => {
    const at = `${JSON.stringify(root)},${JSON.stringify(scroller)}`;
    // Changes' stream holds the file it opened for a moment: this scroll is the check's own, once it lets go.
    if (!onTopic) await released();
    await js(`window.arriveStart(${at})`);
    await settle();
    await aim(`window.arriveEdge(${at})`, scroller);
    await js(`window.arriveFrom(${JSON.stringify(root)})`);
    // Files above may change height as they come near: aim once they have.
    await aim(`window.arriveStep(${at},${JSON.stringify(text)})`, scroller);
    return js<{ before: number; line: number; under: number }>(`window.arrived(${at},${JSON.stringify(text)})`);
  };
  /** The centre of `selector` in a file's outline, with the file's top at the top of its scroller. */
  const center = async (root: string, selector: string, scroller: string) => {
    await aim(`window.topStep(${JSON.stringify(root)},${JSON.stringify(scroller)})`, scroller);
    return js<{ x: number; y: number }>(`window.centerOf(${JSON.stringify(root)},${JSON.stringify(selector)})`);
  };
  const STREAM = '.commit-diff-stream';
  const rowOf = (path: string) => `.commit-stream-row[data-file="${path}"]`;
  /**
   * The diff's own width, so no check depends on the window's (Windows CI desktops are 1024 px wide). Never wider than
   * its scroller: a pinned header wider than the view never reads as wholly in view, so it would never read as pinned.
   */
  const setWidth = (root: string, width: string) =>
    js(`(()=>{const d=window.q(${JSON.stringify(root)}).querySelector('.changes-diff');d.style.width=${JSON.stringify(width)};d.style.maxWidth='100%'})()`);

  type Jump = {
    stuck: boolean;
    live: string | null;
    bottom: number | null;
    height: number | null;
    lines: number;
    hidden: string;
    crumbs: string[];
    shown: string[];
    more: string | null;
    slotLabel: string | null;
    active: string | null;
  };
  type Section = { bottom?: number; sig: string[]; body: number; bodyTexts: string[]; del: number[]; add: number[]; buffers: number; bars: number };
  type Here = { kind: string; text: string; anim: string; band: string; gutter: boolean | null; top: number };
  const state = (root: string) => js<Jump>(`window.jumpState(${JSON.stringify(root)})`);
  const here = (root: string) => js<Here[]>(`window.hereMarks(${JSON.stringify(root)})`);
  /** The jump the last input started has landed (lib/tree-symbol-sync.ts), and marked where. */
  const landed = async (root: string) => {
    await handled();
    await waitSettled(win.webContents, 'changes-jump');
    await wait(`window.hereMarks(${JSON.stringify(root)}).length>0`, 80);
    await settle();
  };
  /** Clicks a pinned crumb; one folded into "…" is chosen from the list "…" opens. */
  const clickCrumb = async (root: string, label: string) => {
    const point = await js<{ x: number; y: number; folded: boolean }>(`window.crumbCenter(${JSON.stringify(root)},${JSON.stringify(label)})`);
    clickPoint(point);
    if (!point.folded) return;
    await wait(`!!window.q(${JSON.stringify(root)}).querySelector('.diff-gap-folded')`, 50);
    clickPoint(await js<{ x: number; y: number }>(`window.foldedCenter(${JSON.stringify(root)},${JSON.stringify(label)})`));
  };
  const pin = async (root: string, scroller: string, text: string, deleted = false) => {
    await pinAt(root, scroller, text, deleted);
    try {
      await wait(`window.jumpState(${JSON.stringify(root)}).crumbs.length>0||window.jumpState(${JSON.stringify(root)}).live==='line'`, 100);
    } catch (error) {
      console.log(
        'Pin diagnostics:',
        JSON.stringify(
          await js(`(()=>{const r=window.q(${JSON.stringify(root)});const l=window.lineRow(${JSON.stringify(root)},${JSON.stringify(text)},${deleted});
            return {state:window.jumpState(${JSON.stringify(root)}),under:window.under(${JSON.stringify(root)}),line:l?Math.round(l.getBoundingClientRect().top):null,
              headers:[...r.querySelectorAll('[data-hunk-header]')].map(h=>({stuck:h.hasAttribute('data-stuck'),key:h.getAttribute('data-live-key'),live:h.dataset.live,top:Math.round(h.getBoundingClientRect().top),slot:h.querySelector('.diff-gap-live')?.textContent})),
              width:Math.round(r.querySelector('.changes-diff').getBoundingClientRect().width),scroller:Math.round(window.q(${JSON.stringify(scroller)}).getBoundingClientRect().width),
              scrollerTop:Math.round(window.q(${JSON.stringify(scroller)}).getBoundingClientRect().top),file:JSON.stringify(r.querySelector('.changes-file-header').getBoundingClientRect()),group:Math.round(r.getBoundingClientRect().top),
              diffScroller:r.querySelector('.changes-diff').closest('.commit-diff-stream, [data-diff-scroller]')?.className,stickyTop:getComputedStyle(r.querySelectorAll('[data-hunk-header]')[1]??r).top,
              headerVar:getComputedStyle(r.querySelector('.changes-diff')).getPropertyValue('--diff-file-header-height')}})()`)
        )
      );
      // Whether the topic's other files pin, and whether a fresh observer sees this header pinned.
      console.log(
        'Pin diagnostics, more:',
        JSON.stringify(
          await js(`(async()=>{const r=window.q(${JSON.stringify(root)});const h=r.querySelectorAll('[data-hunk-header]')[1];const s=window.q(${JSON.stringify(scroller)});
            const fileH=r.querySelector('.changes-file-header').getBoundingClientRect().height;
            const seen=await new Promise(res=>{const io=new IntersectionObserver(es=>{io.disconnect();res(es.map(e=>({i:e.isIntersecting,ratio:e.intersectionRatio,top:e.boundingClientRect.top,root:e.rootBounds?.top})))},{root:s,rootMargin:'-'+fileH+'px 0px 0px 0px',threshold:[0,1]});io.observe(h)});
            return {seen,anyStuck:document.querySelectorAll('[data-stuck]').length,headerConnected:r.querySelector('.changes-file-header').isConnected}})()`)
        ),
        errors
      );
      throw error;
    }
    return state(root);
  };
  /**
   * Focuses the pinned crumb `label` of `root`, once its pinned header shows it. A crumb that never shows fails with the
   * header's state: which crumbs it shows, whether a bar is pinned, and the 'pinned-headers' answer.
   */
  const focusCrumb = async (root: string, label: string) => {
    const button = `[...window.q(${JSON.stringify(root)}).querySelectorAll('[data-stuck] .diff-gap-live button[data-jump]')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)})`;
    await waitFor(win.webContents, `!!${button}`, {
      label: `the pinned crumb ${label}`,
      dump: `{state:window.jumpState(${JSON.stringify(root)}),pinned:window.__gnosisSettled?.settled('pinned-headers'),bars:[...window.q(${JSON.stringify(root)}).querySelectorAll('[data-hunk-header]')].map(h=>({stuck:h.hasAttribute('data-stuck'),live:h.dataset.live,key:h.getAttribute('data-live-key'),top:Math.round(h.getBoundingClientRect().top),crumbs:[...h.querySelectorAll('.diff-gap-live button[data-jump]')].map(b=>b.getAttribute('aria-label'))}))}`,
    });
    await js(`${button}.focus()`);
  };
  /**
   * A pinned crumb's jump, checked: the definition's first line (`text`) lands right under the pinned header, marked
   * "here" with its gutter; `above` stays hidden; the header keeps its height. Returns the state after.
   */
  const jump = async (
    surface: string,
    root: string,
    label: string,
    text: string,
    { above, deleted = false, keyboard = false, revealed }: { above?: string; deleted?: boolean; keyboard?: boolean; revealed?: boolean } = {}
  ) => {
    const before = await state(root);
    // Each frame of the jump that changed something: time, the document's scrollTop, the line's top, and the top and
    // text of the first line marked "here". Read only when the landing is wrong (below).
    // The layout notes other than scrolls (a line kept in place, lib/diff-layout.ts) are kept as they come: the log
    // holds 40 notes, and a scroll each frame pushes them out.
    await js(`(()=>{window.__jumpTrace?.stop();const from=Math.round(performance.now());const frames=[],notes=[];let last='',run=true,frame=0;
      const d=()=>document.querySelector(${JSON.stringify(DOC)})??document.querySelector('.commit-diff-stream');
      /* timing-ok: measure (a diagnostic trace sampled each frame; no check waits on it) */ const step=()=>{if(!run)return;const l=window.lineRow(${JSON.stringify(root)},${JSON.stringify(text)},${deleted});
        const m=window.deepAll('[data-here]',window.q(${JSON.stringify(root)})).find(e=>e.matches('[data-line]'));
        const row=[Math.round(d()?.scrollTop??-1),l?Math.round(l.getBoundingClientRect().top):null,m?Math.round(m.getBoundingClientRect().top):null,m?m.textContent.slice(0,30):null];
        const key=JSON.stringify(row);if(key!==last&&frames.length<200){frames.push([Math.round(performance.now())-from,...row]);last=key}
        for(const e of window.__gnosisSettled?.log??[])if(e.kind!=='scroll'&&e.at>=from&&!notes.some(n=>n.at===e.at&&n.kind===e.kind&&n.detail===e.detail))notes.push(e);
        if(++frame<600)requestAnimationFrame(step)};
      window.__jumpTrace={from,frames,notes,stop:()=>{run=false}};requestAnimationFrame(step)})()`);
    if (keyboard) {
      await focusCrumb(root, label);
      await press('Enter', '\r');
    } else await clickCrumb(root, label);
    await landed(root);
    const after = await state(root);
    const top = await js<number | null>(`window.lineTop(${JSON.stringify(root)},${JSON.stringify(text)},${deleted})`);
    const marks = await here(root);
    console.log(`${surface}: ${label}`, JSON.stringify({ top, bottom: after.bottom, lines: [before.lines, after.lines], hidden: [before.hidden, after.hidden], marks: marks.map((m) => m.text) }));
    // Diagnostics for a flake on macOS and Windows (Topic: -1561 vs 291). #681 showed the landing stays wrong once every
    // layout key settles, with the document's scrollTop where it was before the jump. The trace says whether the jump
    // ever scrolled the document (and what scrolled it back), and where the line and the line marked "here" were.
    // #683's trace had a scroll event every frame with scrollTop still 2445: a line kept in place as deep.ts opened a
    // short function whole put it back each frame (lib/diff-layout.ts keepDiffLineInView, now yielding to jumps). The
    // notes say whether a line was kept during the jump.
    const trace = await js<{ from: number; frames: unknown[]; notes: unknown[] }>(
      '(()=>{const t=window.__jumpTrace;t.stop();return {from:t.from,frames:t.frames,notes:t.notes.map(n=>[n.at-t.from,n.kind,n.where,n.scrollTop,n.detail])}})()'
    );
    if (top === null || after.bottom === null || Math.abs(top - after.bottom) > 2) {
      console.log(
        `${surface}: ${label}, trace [ms, scrollTop, line top, here top, here text]:`,
        JSON.stringify({
          ...trace,
          scrolls: await js(`(window.__gnosisSettled?.log??[]).filter(e=>e.at>=${trace.from}&&e.kind==='scroll').map(e=>[e.at-${trace.from},e.where,e.scrollTop])`),
          scroller: await js(`window.lineRow(${JSON.stringify(root)},${JSON.stringify(text)},${deleted})?.closest('.commit-diff-stream,[data-diff-scroller]')?.className.slice(0,60)??null`),
        })
      );
      const layout = `(()=>{const r=window.__gnosisSettled;const keys=['changes-jump','pinned-headers','diff-heights','explanation-scroll','explanation-navigation'];
        const d=document.querySelector(${JSON.stringify(DOC)});const g=window.q(${JSON.stringify(root)});
        return {settled:Object.fromEntries(keys.map(k=>[k,r?.settled(k)??null])),recent:Object.fromEntries(keys.map(k=>[k,r?.states?.get(k)?.recent??null])),
          docTop:d?Math.round(d.scrollTop):null,docHeight:d?Math.round(d.scrollHeight):null,groupTop:g?Math.round(g.getBoundingClientRect().top):null,
          groupHeight:g?Math.round(g.getBoundingClientRect().height):null,line:window.lineTop(${JSON.stringify(root)},${JSON.stringify(text)},${deleted}),
          sections:[...document.querySelectorAll('[data-explanation-section]')].map(s=>[s.dataset.explanationSection,Math.round(s.getBoundingClientRect().top),Math.round(s.getBoundingClientRect().height)])}})()`;
      console.log(`${surface}: ${label}, read:`, JSON.stringify(await js(layout)));
    }
    assert.ok(top !== null && after.bottom !== null && Math.abs(top - after.bottom) <= 2, `${surface}: ${label} lands its first line under the pinned header (${top} vs ${after.bottom})`);
    assert.equal(after.height, before.height, `${surface}: the header keeps its height`);
    assert.ok(marks.length >= 1 && marks[0].kind === 'line' && marks[0].text.startsWith(text.trim().slice(0, 20)) && marks[0].gutter === true, `${surface}: the line is marked here, with its gutter: ${JSON.stringify(marks)}`);
    if (above) assert.equal(await js<number>(`window.shownCount(${JSON.stringify(root)},${JSON.stringify(above)})`), 0, `${surface}: nothing above the definition shows (${above})`);
    if (revealed === true) assert.ok(after.lines > before.lines, `${surface}: the lines down to the reader were revealed`);
    if (revealed === false) assert.equal(after.hidden, before.hidden, `${surface}: nothing was revealed`);
    if (keyboard) assert.equal(after.active, after.crumbs.find((c) => c === label) ?? after.active, `${surface}: focus stays on a pinned crumb`);
    return after;
  };

  const shots = !!process.env.GNOSIS_NAV_SHOTS;
  const open = async () => {
    onTopic = false;
    win.setContentSize(1280, 800);
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&breadcrumb-nav`);
    await waitForWorkbenchQueue(win.webContents);
    await logMotion();
    await install();
    sent = await js<number>('window.__inputs');
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await click('Open PR');
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='deep.ts')");
  };
  const openTopic = async () => {
    // The explanation document pairs prose with code; this width leaves the code column room for a whole breadcrumb.
    await resized(1440, 900);
    await click('Review queue');
    await wait("!!document.querySelector('.queue-row-main')");
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await click('Open AI explanation');
    await wait("!!document.querySelector('.explanation-reader')");
    onTopic = true;
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
  };
  const topicFile = (path: string) => `[data-explanation-section="1"] .review-file-group[data-file-path$="${path}"]`;
  const DOC = '.explanation-document';

  /** Review screenshots: `NAVSHOT <name>-<theme> <base64>` at 1280 and 760 px. */
  const reviewShots = async () => {
    const capture = async (name: string, rect: string, between?: () => Promise<void>) => {
      for (const dark of [false, true]) {
        await js(`document.documentElement.classList.toggle('dark',${dark})`);
        await settle();
        if (between) await between();
        const r = await js<{ x: number; y: number; width: number; height: number }>(rect);
        console.log(`NAVSHOT ${name}-${dark ? 'dark' : 'light'} ${(await win.webContents.capturePage(r)).toPNG().toString('base64')}`);
      }
      await js(`document.documentElement.classList.toggle('dark',false)`);
    };
    /**
     * Holds every jump mark's band at `ms` into its animation (lib/diff-here.ts), so a shot shows that moment of it
     * however long the capture takes to come, instead of sleeping until about then.
     */
    const hereAt = (ms: number) =>
      js(`(()=>{const all=new Set([...document.getAnimations(),...window.deepAll('*').filter(e=>e.shadowRoot).flatMap(e=>e.shadowRoot.getAnimations())]);
        for(const a of all)if(String(a.animationName).startsWith('gnosis-here')){a.pause();a.currentTime=${ms}}})()`);
    const area = (scroller: string, top: number, height: number) =>
      `(()=>{const b=window.q(${JSON.stringify(scroller)}).getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(b.top+${top}),width:Math.round(b.width),height:Math.round(Math.min(${height},b.height-${top}))}})()`;
    const toTop = (root: string, selector: string, scroller: string, offset: number) =>
      js(`(()=>{const s=window.q(${JSON.stringify(scroller)});const e=window.q(${JSON.stringify(root)}).querySelector(${JSON.stringify(selector)});s.scrollTop+=e.getBoundingClientRect().top-s.getBoundingClientRect().top-${offset}})()`);
    for (const width of [1280, 760]) {
      await open();
      await resized(width, 800);
      const deep = rowOf('src/nav/deep.ts');
      await select('deep.ts');
      await wait(`window.symbols(${JSON.stringify(deep)}).length>=2`);
      // The jump highlight, mid-bloom and settled.
      for (const [name, delay] of [['here-bloom', 120], ['here-settled', 900]] as const)
        await capture(`${name}-${width}`, area(STREAM, 0, 260), async () => {
          await pinAt(deep, STREAM, 'next += 30 * 2;');
          await wait(`window.jumpState(${JSON.stringify(deep)}).crumbs.length===4`);
          await clickCrumb(deep, 'Go to class Scheduler');
          await wait(`window.hereMarks(${JSON.stringify(deep)}).length>0`, 80);
          await hereAt(delay);
        });
      // The same in split view: both columns in sync.
      const layoutKey = `window.q('${STREAM}').dispatchEvent(new KeyboardEvent('keydown',{key:'d',bubbles:true,cancelable:true,composed:true}))`;
      await js(layoutKey);
      await wait("document.querySelector('.pr-changes')?.dataset.diffLayout==='split'");
      await settle();
      for (const [name, delay] of [['here-split-bloom', 120], ['here-split-settled', 900]] as const)
        await capture(`${name}-${width}`, area(STREAM, 0, 300), async () => {
          await pinAt(deep, STREAM, 'next += 30 * 2;');
          await wait(`window.jumpState(${JSON.stringify(deep)}).crumbs.length===4`);
          await clickCrumb(deep, 'Go to function step');
          await wait(`window.hereMarks(${JSON.stringify(deep)}).length>0`, 80);
          await hereAt(delay);
        });
      await js(layoutKey);
      await wait("document.querySelector('.pr-changes')?.dataset.diffLayout==='unified'");
      await settle();
      // Show scope: a short class shown whole with its rail, and a function too long to.
      const scoped = rowOf('src/nav/scoped.ts');
      await select('scoped.ts');
      await wait(`window.rails(${JSON.stringify(scoped)}).length>0`);
      await toTop(scoped, '.diff-hunk', STREAM, 120);
      await capture(`scope-rail-${width}`, area(STREAM, 0, 480));
      await toTop(scoped, '.diff-hunk:nth-of-type(3)', STREAM, 60);
      await capture(`scope-joined-not-qualified-${width}`, area(STREAM, 0, 520));
      // The outline, collapsed and expanded with its marks and ticks, and a jump from it.
      const outline = rowOf('src/nav/outline.ts');
      await select('outline.ts');
      await wait(`window.outline(${JSON.stringify(outline)})?.chips.length===4`);
      await toTop(outline, '.changes-file-header', STREAM, 0);
      await capture(`outline-collapsed-${width}`, area(STREAM, 0, 200));
      await js(`window.q(${JSON.stringify(outline)}).querySelector('.diff-outline-toggle').click()`);
      await js(`[...window.q(${JSON.stringify(outline)}).querySelectorAll('.diff-outline-tick')].slice(0,2).forEach(t=>t.click())`);
      await settle();
      await capture(`outline-expanded-${width}`, area(STREAM, 0, 300));
      await capture(`outline-jump-${width}`, area(STREAM, 0, 300), async () => {
        await toTop(outline, '.changes-file-header', STREAM, 0);
        await settle();
        clickPoint(await center(outline, '.diff-outline-row[data-change=removed] .diff-outline-go', STREAM));
        await wait(`window.hereMarks(${JSON.stringify(outline)}).length>0`, 80);
        await hereAt(500);
      });
      await js(`window.q(${JSON.stringify(outline)}).querySelector('.diff-outline-toggle').click()`);
      // The same in a slide.
      await openTopic();
      await resized(width, 800);
      const slideScoped = topicFile('src/nav/scoped.ts');
      await wait(`!!window.q(${JSON.stringify(slideScoped)})&&window.rails(${JSON.stringify(slideScoped)}).length>0`, 500);
      await toTop(slideScoped, '.changes-file-header', DOC, 10);
      await capture(`slide-scope-outline-${width}`, area(DOC, 0, 520));
      const slideDeep = topicFile('src/nav/deep.ts');
      // The file comes into view first, as a reader scrolls to it (see the topic checks below).
      await toTop(slideDeep, '.changes-file-header', DOC, 20);
      await settle();
      await pinAt(slideDeep, DOC, 'next += 30 * 2;');
      await capture(`slide-jump-${width}`, area(DOC, 0, 280), async () => {
        await pinAt(slideDeep, DOC, 'next += 30 * 2;');
        await wait(`window.jumpState(${JSON.stringify(slideDeep)}).crumbs.length===4`);
        await clickCrumb(slideDeep, 'Go to class Scheduler');
        await wait(`window.hereMarks(${JSON.stringify(slideDeep)}).length>0`, 80);
        await hereAt(400);
      });
    }
  };

  try {
    if (shots) {
      await reviewShots();
      return;
    }
    await open();

    // ═══ Arriving straight in the middle of a file never shown pins its hunk header ═══
    // The header goes from partly in view at the bottom to pinned at the top in one move, never wholly in view between.
    {
      const far = rowOf('src/nav/far_mod.rs');
      await wait(`!!window.lineRow(${JSON.stringify(far)},'total += 40 * 2;',false)`, 500);
      console.log('Changes, arriving:', JSON.stringify(await arrive(far, STREAM, 'total += 40 * 2;')));
      // The crumbs wait for the file's parse, which a slow runner takes seconds over: the check below reports the state.
      await wait(`window.jumpState(${JSON.stringify(far)}).crumbs.length>0`).catch(() => undefined);
      const direct = await state(far);
      assert.ok(direct.stuck && direct.live === 'scope', `Changes: a direct jump into a file never shown pins its header: ${JSON.stringify(direct)}`);
      assert.deepEqual(direct.crumbs, ['Go to module api', 'Go to impl Client', 'Go to function handle'], 'Changes: and it follows the reader');
    }

    // ═══ Languages: each chain, pinned, and its outermost crumb's jump ═══
    const cases = [
      {
        file: 'deep.ts',
        path: 'src/nav/deep.ts',
        pin: 'next += 30 * 2;',
        chain: ['Go to module Engine', 'Go to class Scheduler', 'Go to function run', 'Go to function step'],
        // The class line is hidden in the gap above: the jump reveals every line from it down to the reader.
        outer: { label: 'Go to class Scheduler', text: 'export class Scheduler {', above: 'export namespace Engine', revealed: true },
      },
      {
        file: 'Navmesh.cs',
        path: 'src/nav/Navmesh.cs',
        pin: 's += 15f * 2f;',
        chain: ['Go to module Seed.World', 'Go to class Navmesh', 'Go to property Speed'],
        outer: { label: 'Go to class Navmesh', text: 'public class Navmesh : MonoBehaviour', above: 'namespace Seed.World', revealed: true },
      },
      {
        file: 'Navmesh.cs',
        path: 'src/nav/Navmesh.cs',
        pin: 'd += 20f * 2f;',
        chain: ['Go to module Seed.World', 'Go to class Navmesh', 'Go to function Update'],
        outer: { label: 'Go to function Update', text: 'private void Update()', revealed: false },
      },
      {
        file: 'queue.py',
        path: 'src/nav/queue.py',
        pin: 'total += 25 * 2',
        chain: ['Go to class Queue', 'Go to function drain', 'Go to function visit'],
        outer: { label: 'Go to class Queue', text: 'class Queue:', above: 'LEAD_19 = 19', revealed: true },
      },
      {
        file: 'server.go',
        path: 'src/nav/server.go',
        pin: 'total += 25 * 2',
        chain: ['Go to function Handle'],
        outer: { label: 'Go to function Handle', text: 'func (s *Server) Handle(input int) int {', above: 'var pad18 = 18', revealed: false },
      },
      {
        file: 'Store.java',
        path: 'src/nav/Store.java',
        pin: 'total += 25 * 2;',
        chain: ['Go to class Store', 'Go to class Cache', 'Go to function load'],
        outer: { label: 'Go to class Store', text: 'public class Store {', above: 'package nav;', revealed: true },
      },
    ];
    const heights = new Set<number>();
    for (const c of cases) {
      const root = rowOf(c.path);
      await select(c.file);
      await wait(`window.symbols(${JSON.stringify(root)}).length>=1`);
      await setWidth(root, '680px');
      const pinned = await pin(root, STREAM, c.pin);
      console.log(`${c.file}: pinned`, JSON.stringify({ crumbs: pinned.crumbs, label: pinned.slotLabel, height: pinned.height }));
      assert.ok(pinned.stuck && pinned.live === 'scope', `${c.file}: the header is pinned and follows the reader`);
      assert.deepEqual(pinned.crumbs, c.chain, `${c.file}: the pinned breadcrumb names every level, outermost first`);
      if (pinned.height) heights.add(pinned.height);
      await jump(c.file, root, c.outer.label, c.outer.text, { above: c.outer.above, revealed: c.outer.revealed });
    }
    // Top-level hunks say so.
    for (const [file, path] of [['server.go', 'src/nav/server.go'], ['deep.ts', 'src/nav/deep.ts']]) {
      await select(file);
      await wait(`window.symbols(${JSON.stringify(rowOf(path))}).length>=2`);
      assert.equal((await js<string[]>(`window.symbols(${JSON.stringify(rowOf(path))})`))[0], 'top level', `${file}: the import hunk is at the top level`);
    }

    // ═══ TypeScript, four levels: every level, mouse and keyboard, and the reader followed after each jump ═══
    const deep = rowOf('src/nav/deep.ts');
    await select('deep.ts');
    await setWidth(deep, '680px');
    await pin(deep, STREAM, 'next += 40 * 2;');
    // The namespace's first line is hidden too; going there shows only from it down.
    let after = await jump('deep.ts', deep, 'Go to module Engine', 'export namespace Engine {', { above: 'export const lead19 = 19;' });
    {
      const section = await js<Section>(`window.sectionMarks(${JSON.stringify(deep)})`);
      console.log('Section mark, unified:', JSON.stringify({ ...section, bodyTexts: section.bodyTexts.length }));
      assert.deepEqual(section.sig, ['export namespace Engine {'], 'Unified: the signature blooms');
      for (const text of ['export class Scheduler {', 'readonly slot10 = 10;', 'next += 5;'])
        assert.ok(section.bodyTexts.includes(text), `Unified: the rest of the namespace is marked: ${text}`);
      // The mark runs past the bottom of the view; rows further down, out of view while it lasts, are left unmarked.
      const viewBottom = await js<number>(`Math.round(window.q('${STREAM}').getBoundingClientRect().bottom)`);
      assert.ok((section.bottom ?? 0) > viewBottom, `Unified: the mark fills the view: ${section.bottom} > ${viewBottom}`);
      assert.ok(!section.bodyTexts.includes('export const lead19 = 19;'), 'Unified: nothing outside it is');
    }
    assert.deepEqual(after.crumbs, ['Go to module Engine'], 'Landed on the namespace line, the pinned breadcrumb names where the reader is');
    await pin(deep, STREAM, 'next += 40 * 2;');
    // run() shows whole by show scope; its first line is on screen: nothing is revealed.
    after = await jump('deep.ts', deep, 'Go to function run', 'run(input: number): number {', { revealed: false });
    assert.deepEqual(after.crumbs, ['Go to module Engine', 'Go to class Scheduler', 'Go to function run'], 'The breadcrumb follows the reader to run()');
    // Keyboard: Tab between the pinned crumbs that show ("…" first when some fold), Enter and Space go, and focus stays
    // on the breadcrumb. Which crumbs show depends on the bar's width, so the walk follows what shows.
    const walk = await pin(deep, STREAM, 'next += 50 * 2;');
    console.log('Pinned crumbs that show:', JSON.stringify(walk.shown));
    const order = [...walk.shown];
    assert.equal(order.at(-1), 'Go to function step', 'The innermost crumb shows');
    await focusCrumb(deep, order[0]);
    assert.equal((await state(deep)).active, order[0], 'A pinned crumb takes focus');
    for (const next of order.slice(1)) {
      await press('Tab');
      assert.equal((await state(deep)).active, next, `Tab moves on to ${next}`);
    }
    await press('Enter', '\r');
    await landed(deep);
    let keyed = await state(deep);
    assert.equal(keyed.active, 'Go to function step', 'Enter: focus stays on the pinned crumb');
    assert.ok(Math.abs(((await js<number | null>(`window.lineTop(${JSON.stringify(deep)},'function step(value: number): number {',false)`)) ?? 0) - (keyed.bottom ?? 0)) <= 2, 'Enter goes to step()');
    // Landed on step()'s first line, the breadcrumb names step() and what is around it: Shift+Tab reaches run().
    const back = (await state(deep)).shown;
    const previous = back.at(-2);
    assert.ok(previous, `A crumb shows before the innermost: ${JSON.stringify(back)}`);
    await press('Tab', undefined, ['shift']);
    assert.equal((await state(deep)).active, previous, 'Shift+Tab moves back');
    await press('Space', ' ');
    await landed(deep);
    keyed = await state(deep);
    const target = previous === 'Go to function run' ? 'run(input: number): number {' : previous === 'Go to class Scheduler' ? 'export class Scheduler {' : 'export namespace Engine {';
    assert.ok(Math.abs(((await js<number | null>(`window.lineTop(${JSON.stringify(deep)},${JSON.stringify(target)},false)`)) ?? 0) - (keyed.bottom ?? 0)) <= 2, `Space goes to ${previous}`);
    assert.equal(keyed.active, previous, 'Space: focus stays');
    if (keyed.height) heights.add(keyed.height);
    // Rapid repeated jumps: Enter five times, each as soon as the page has begun the last one's jump (its number,
    // lib/tree-symbol-sync.ts), while that jump still runs. The last one lands; one place is marked; nothing breaks.
    await pin(deep, STREAM, 'next += 50 * 2;');
    await focusCrumb(deep, 'Go to function step');
    await js('window.__longTasks=[]');
    const latestJump = "(async()=>(await import('/lib/tree-symbol-sync.ts')).latestJump())()";
    for (let i = 0; i < 5; i++) {
      const before = await js<number>(latestJump);
      sent++;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      await handled();
      await wait(`(async()=>(await import('/lib/tree-symbol-sync.ts')).latestJump()>${before})()`);
    }
    await landed(deep);
    const rapid = await here(deep);
    const rapidState = await state(deep);
    console.log('Rapid jumps:', JSON.stringify({ marks: rapid.map((m) => m.text), longTasks: await js('window.__longTasks.map(t=>Math.round(t.duration))') }));
    assert.equal(rapid.filter((m) => m.kind === 'line').length, 1, 'Rapid jumps leave one place marked');
    assert.ok(Math.abs(((await js<number | null>(`window.lineTop(${JSON.stringify(deep)},'function step(value: number): number {',false)`)) ?? 0) - (rapidState.bottom ?? 0)) <= 2, 'and land where the last one goes');
    assert.equal(rapidState.active, 'Go to function step', 'Focus stays through rapid jumps');
    const rapidTasks = await js<number[]>('window.__longTasks.map(t=>Math.round(t.duration))');
    assertPerf('breadcrumb nav: longest task during rapid jumps', longest(rapidTasks), perfBudget(50), { detail: JSON.stringify(rapidTasks) });
    await js('document.activeElement?.blur()');
    // Narrow: the pinned breadcrumb folds from the outside into "…", keeps the innermost, and keeps its height.
    await setWidth(deep, '430px');
    // The breadcrumbs are fitted to the width just set (components/ChangesDiff.tsx).
    await waitSettled(win.webContents, 'crumbs-fit');
    await settle();
    const narrow = await pin(deep, STREAM, 'next += 40 * 2;');
    console.log('Narrow pinned breadcrumb:', JSON.stringify({ shown: narrow.shown, more: narrow.more, height: narrow.height }));
    assert.ok(narrow.more !== null && narrow.more !== 'none', `Narrow, "…" stands for the folded crumbs: ${narrow.more}`);
    assert.equal(narrow.shown.at(-1), 'Go to function step', 'The innermost crumb never folds');
    assert.ok(narrow.shown.length < 4, 'Outer crumbs fold');
    if (narrow.height) heights.add(narrow.height);
    // "…" opens the folded levels; one of them goes where its crumb would. Escape closes the list, back on "…".
    const folded = await js<string[]>(`(()=>{const h=window.q(${JSON.stringify(deep)}).querySelector('[data-stuck]');h.querySelector('.diff-gap-live button[data-more]').click();
      return [...h.querySelectorAll('.diff-gap-folded button[data-jump]')].map(b=>b.getAttribute('aria-label'))})()`);
    console.log('Folded levels:', JSON.stringify(folded));
    assert.ok(folded.length >= 1 && folded[0] === 'Go to module Engine', `"…" lists the folded levels, outermost first: ${JSON.stringify(folded)}`);
    assert.equal(await js(`window.q(${JSON.stringify(deep)}).querySelector('[data-stuck] .diff-gap-live button[data-more]').getAttribute('aria-expanded')`), 'true');
    await press('Escape');
    assert.equal(await js(`!!window.q(${JSON.stringify(deep)}).querySelector('.diff-gap-folded')`), false, 'Escape closes the list');
    assert.equal(await js(`document.activeElement?.matches('.diff-gap-live button[data-more]')`), true, 'and focus goes back to "…"');
    await js('document.activeElement?.blur()');
    await jump('deep.ts (narrow)', deep, folded[0], 'export namespace Engine {', { revealed: false });
    // The innermost never folds: it goes to step().
    await pin(deep, STREAM, 'next += 40 * 2;');
    await jump('deep.ts (narrow)', deep, 'Go to function step', 'function step(value: number): number {', { revealed: false });
    await setWidth(deep, '680px');
    assert.equal(heights.size, 1, `The pinned header has one height throughout: ${[...heights].join(', ')}`);

    // ═══ Gaps: a definition in another hunk above, and one 240 lines above whose slices mount late ═══
    const twice = rowOf('src/nav/twice.ts');
    await select('twice.ts');
    await setWidth(twice, '680px');
    await pin(twice, STREAM, 'total += 30 * 2;');
    // The class line is in the hunk above: the jump lands on it, and shows the lines between the two hunks, as every
    // line from a definition down to the reader shows.
    const beforeTwice = await state(twice);
    assert.equal(beforeTwice.hidden, '26 lines hidden', 'The class line is in another hunk, 26 lines above');
    await jump('twice.ts', twice, 'Go to class Twice', 'export class Twice {', { revealed: true });
    assert.equal((await state(twice)).hidden, '', 'The gap between the hunks is shown');
    assert.equal(await js<number>(`window.shownCount(${JSON.stringify(twice)},'readonly pad10 = 10;')`), 1, 'with its lines');
    // ═══ Unpinned crumbs reveal, as Show whole function does; they neither scroll there nor mark a place ═══
    const nav = rowOf('src/nav/Navmesh.cs');
    await select('Navmesh.cs');
    await js(`(()=>{const s=window.q('${STREAM}');const h=[...window.q(${JSON.stringify(nav)}).querySelectorAll('.diff-gap-where > .diff-gap-scope')].at(-1);s.scrollTop+=h.getBoundingClientRect().top-s.getBoundingClientRect().top-260})()`);
    await settle();
    // A mark from an earlier jump clears after HERE_MS (lib/diff-here.ts): gone before the check below that none is made.
    await wait(`window.hereMarks(${JSON.stringify(nav)}).length===0`, 150);
    assert.equal(await js<number>(`window.shownCount(${JSON.stringify(nav)},'private int other10 = 10;')`), 0, 'The lines between the property and Update() start hidden');
    await js(`[...[...window.q(${JSON.stringify(nav)}).querySelectorAll('.diff-gap-where > .diff-gap-scope')].at(-1).querySelectorAll('button[data-crumb]')].find(b=>b.textContent.trim()==='namespace Seed.World').click()`);
    await wait(`window.shownCount(${JSON.stringify(nav)},'private int other10 = 10;')===1`);
    await settle();
    await waitSettled(win.webContents, 'changes-jump');
    assert.deepEqual(await here(nav), [], 'An unpinned crumb reveals its definition; it does not jump, so it marks nothing');
    const far = rowOf('src/nav/far_mod.rs');
    await select('far_mod.rs');
    await setWidth(far, '680px');
    await pin(far, STREAM, 'total += 40 * 2;');
    await js(`window.__longTasks=[];window.sampleScroll('${STREAM}')`);
    const farJump = await jump('far_mod.rs', far, 'Go to module api', 'pub mod api {', { above: 'Breadcrumb navigation fixture: Rust', revealed: true });
    await wait('window.__samples.length>=90');
    const samples = await js<number[]>('window.__samples');
    const steps = samples.filter((v, i) => i > 0 && v !== samples[i - 1]).length;
    const slices = await js<number>(`window.q(${JSON.stringify(far)}).querySelectorAll('[data-slice]').length`);
    const farTasks = await js<number[]>('window.__longTasks.map(t=>Math.round(t.duration))');
    console.log('Far jump:', JSON.stringify({ steps, slices, longTasks: farTasks, hidden: farJump.hidden }));
    assert.ok(slices > 1, `The revealed hunk is sliced, and its slices mount as they are reached: ${slices}`);
    assert.equal(await js<number>(`window.shownCount(${JSON.stringify(far)},'pub const FAR_')`), 240, 'All 240 lines from the module down to the reader show');
    // How many frames the ease draws depends on the machine, so `steps` is logged above and not gated.
    assertPerf('breadcrumb nav: longest task revealing 240 lines and easing there', longest(farTasks), perfBudget(50), { detail: JSON.stringify(farTasks) });
    // A jump stopped by the wheel, and by a key, mid-way: it does not land, and nothing is marked.
    for (const stop of ['wheel', 'key'] as const) {
      await pin(far, STREAM, 'total += 50 * 2;');
      // Interrupt when the jump first moves. On slow frames the ease can already be at its target by frame three.
      await js(`(()=>{const s=window.q('${STREAM}'),from=s.scrollTop;
        s.addEventListener('scroll',function interrupt(){
          if(s.scrollTop===from)return;
          s.removeEventListener('scroll',interrupt);
          s.dispatchEvent(${stop === 'wheel' ? "new WheelEvent('wheel')" : "new KeyboardEvent('keydown',{key:'ArrowDown'})"});
        })})()`);
      clickPoint(await js<{ x: number; y: number }>(`window.crumbCenter(${JSON.stringify(far)},'Go to impl Client')`));
      // Stopped, or landed if the stop failed.
      await handled();
      await waitSettled(win.webContents, 'changes-jump');
      const stopped = await js<number | null>(`window.lineTop(${JSON.stringify(far)},'impl Client {',false)`);
      const bottom = (await state(far)).bottom ?? 0;
      console.log(`Stopped by ${stop}:`, JSON.stringify({ line: stopped, bottom }));
      assert.ok(stopped === null || Math.abs(stopped - bottom) > 40, `${stop}: the jump stops before it lands`);
      assert.deepEqual(await here(far), [], `${stop}: a stopped jump marks nothing`);
    }
    // Reduced motion: the jump lands in one frame, and the band is still.
    await reducedMotion(true);
    await pin(far, STREAM, 'total += 50 * 2;');
    // Recording starts, and settles a frame, before the click: a reduced-motion jump lands within the click itself.
    const point = await js<{ x: number; y: number }>(`window.crumbCenter(${JSON.stringify(far)},'Go to impl Client')`);
    await js(`window.sampleScroll('${STREAM}')`);
    await wait('window.__samples.length>=2');
    clickPoint(point);
    await landed(far);
    // The mark clears after HERE_MS (2 s, lib/diff-here.ts), and 90 frames can take longer than that on a slow runner:
    // it is read as the jump lands.
    const still = await here(far);
    const restOfSection = await js<string>(`(()=>{const e=window.deepAll('[data-line][data-here][data-here-part=body]',window.q(${JSON.stringify(far)}))[0];return e?getComputedStyle(e,'::after').animationName+' '+getComputedStyle(e,'::after').backgroundColor:''})()`);
    await wait('window.__samples.length>=90');
    const instant = await js<number[]>('window.__samples');
    const moves = instant.filter((v, i) => i > 0 && v !== instant[i - 1]);
    console.log('Reduced motion:', JSON.stringify({ start: instant[0], moves, still }));
    assert.ok(Math.abs(instant[0] - (instant.at(-1) ?? 0)) > 40, `Reduced motion: the jump starts away from its target: ${instant[0]} → ${instant.at(-1)}`);
    assert.ok(moves.length >= 1 && Math.abs(moves[0] - (instant.at(-1) ?? 0)) <= 2, `Reduced motion: the first move lands: ${JSON.stringify(moves)}`);
    assert.deepEqual(still.map((m) => m.anim), ['none'], 'Reduced motion: the band is still');
    assert.match(restOfSection, /^none /, 'Reduced motion: the rest of the section has its band, still');
    await reducedMotion(false);
    // The reader is followed after a jump: Landed on impl Client, the pinned breadcrumb names it.
    assert.deepEqual((await state(far)).crumbs, ['Go to module api', 'Go to impl Client'], 'After a jump, the breadcrumb names the definitions around the line landed on');

    // ═══ Sides: a hunk that only deletes, named and jumped by the old file's numbers; and split layout ═══
    const ledger = rowOf('src/nav/ledger.ts');
    // The first run reveals the class's lines; the second, in the other layout, finds them shown.
    const deleted = async (layout: string, reveals: boolean) => {
      await select('ledger.ts');
      await setWidth(ledger, '680px');
      const inOld = await pin(ledger, STREAM, 'n += 50;', true);
      assert.deepEqual(inOld.crumbs, ['Go to class Ledger', 'Go to function settle'], `${layout}: deleted lines are named by the old file`);
      assert.deepEqual(
        await js(`[...window.q(${JSON.stringify(ledger)}).querySelectorAll('[data-stuck] .diff-gap-live button[data-jump]')].map(b=>b.dataset.side)`),
        ['before', 'before'],
        `${layout}: in old numbers`
      );
      await jump(`ledger.ts ${layout}`, ledger, 'Go to function settle', 'settle(): number {', { revealed: false });
      await pin(ledger, STREAM, 'n += 70;', true);
      await jump(`ledger.ts ${layout}`, ledger, 'Go to class Ledger', 'export class Ledger {', { above: 'Breadcrumb navigation fixture: a method', revealed: reveals });
    };
    await deleted('unified', true);
    // Split: d switches every diff, and the same jumps land.
    await js(`window.q('${STREAM}').dispatchEvent(new KeyboardEvent('keydown',{key:'d',bubbles:true,cancelable:true,composed:true}))`);
    await wait("document.querySelector('.pr-changes')?.dataset.diffLayout==='split'");
    await settle();
    await deleted('split', false);
    {
      const section = await js<Section>(`window.sectionMarks(${JSON.stringify(ledger)})`);
      console.log('Section mark, split:', JSON.stringify({ ...section, bodyTexts: section.bodyTexts.length }));
      assert.ok(section.del.length > 20, `Split: the old column marks the class: ${section.del.length} rows`);
      const shared = section.add.filter((at) => section.del.includes(at));
      assert.ok(shared.length > 20, 'Split: both columns mark the same rows');
      assert.ok(section.add.every((at) => at >= section.del[0] && at <= (section.del.at(-1) ?? 0)), 'Split: in sync, one block across the view');
      assert.ok(section.buffers > 0, 'Split: the empty rows across from deleted lines are marked too');
    }
    // A removed function: its old rows, and the empty rows across from them, as one block.
    const removedIn = rowOf('src/nav/outline.ts');
    await select('outline.ts');
    await wait(`window.outline(${JSON.stringify(removedIn)})?.chips.length===4`);
    clickPoint(await center(removedIn, '.diff-outline-chip[data-change=removed] .diff-outline-go', STREAM));
    await landed(removedIn);
    {
      const section = await js<Section>(`window.sectionMarks(${JSON.stringify(removedIn)})`);
      console.log('Section mark, split, removed:', JSON.stringify(section));
      assert.deepEqual(section.sig, ['export function rebase(list: number[]): number[] {'], 'Split: the removed signature blooms');
      assert.ok(section.bodyTexts.includes('return list.slice(1);') && section.bodyTexts.includes('}'), 'Split: the rest of it is marked');
      assert.equal(section.add.length, 0, 'Split: the new column has no rows of it');
      assert.ok(section.buffers >= 2, `Split: its empty rows across, row and gutter, are marked: ${section.buffers}`);
    }
    const store = rowOf('src/nav/Store.java');
    await select('Store.java');
    await setWidth(store, '680px');
    await pin(store, STREAM, 'total += 30 * 2;');
    await jump('Store.java split', store, 'Go to function load', 'int load(int input) {', { revealed: false });
    await js(`window.q('${STREAM}').dispatchEvent(new KeyboardEvent('keydown',{key:'d',bubbles:true,cancelable:true,composed:true}))`);
    await wait("document.querySelector('.pr-changes')?.dataset.diffLayout==='unified'");
    await settle();

    // ═══ Show scope ═══
    const scoped = rowOf('src/nav/scoped.ts');
    await select('scoped.ts');
    await wait(`window.rails(${JSON.stringify(scoped)}).length>0`);
    const lines = (text: string) => js<number>(`window.shownCount(${JSON.stringify(scoped)},${JSON.stringify(text)})`);
    // The short class shows whole around its method: nothing above it, all of it, with its rail and Collapse.
    assert.equal(await lines('export class Small {'), 1, 'The class around the change shows whole');
    assert.equal(await lines('readonly c = 3;'), 1, 'down to its last member');
    assert.equal(await lines('// Show scope fixture.'), 0, 'and nothing above it');
    const rails = await js<string[]>(`window.rails(${JSON.stringify(scoped)})`);
    console.log('Rails:', JSON.stringify(rails));
    assert.ok(rails.includes('2:start') && rails.includes('16:end') && rails.includes('9:mid'), 'The rail runs from the class line to its end');
    assert.ok(rails.includes('37:start') && rails.includes('66:end'), 'and along joined()');
    assert.ok(!rails.some((r) => r.startsWith('68:') || r.startsWith('90:')), 'long() has none');
    // Marks on one line-number cell keep their own layers (DESIGN.md, No side-stripe indicators): a since line inside the
    // block keeps the block (the cell's ::after) and its own dot and tint (the cell's backgrounds), and only the block
    // rounds its corners; a cell also written by a resolver lays both its marks. The marks are set on the cells for the
    // read and taken off again.
    const layers = await js<{ start: Record<string, string | number>; mid: Record<string, string | number> }>(`(()=>{
      const cell=n=>window.deepAll('[data-column-number="'+n+'"][data-scope-rail]',window.q(${JSON.stringify(scoped)})).find(c=>!c.closest('[data-deletions]'));
      const start=cell(2),mid=cell(9);
      start.setAttribute('data-since-line','');mid.setAttribute('data-since-line','');mid.setAttribute('data-written-line','');
      const read=c=>{const s=getComputedStyle(c),a=getComputedStyle(c,'::after');return {image:s.backgroundImage,gradients:s.backgroundImage.split('gradient(').length-1,cellRadius:s.borderTopLeftRadius,block:a.backgroundColor,blockRadius:a.borderTopLeftRadius}};
      const out={start:read(start),mid:read(mid)};
      start.removeAttribute('data-since-line');mid.removeAttribute('data-since-line');mid.removeAttribute('data-written-line');
      return out})()`);
    console.log('Scope block with since and written marks:', JSON.stringify(layers));
    for (const [where, l] of Object.entries(layers)) {
      assert.match(String(l.image), /radial-gradient/, `${where}: the since dot shows inside the block`);
      assert.notEqual(l.block, 'rgba(0, 0, 0, 0)', `${where}: the scope block stays under the since mark`);
      assert.equal(l.cellRadius, '0px', `${where}: the cell's own background keeps square corners`);
    }
    assert.equal(layers.start.blockRadius, '5px', 'The block rounds its own first corner');
    assert.equal(layers.mid.gradients, 3, 'A since and written cell lays the dot, the since tint and the written band');
    const actions = await js<string[]>(`window.headerActions(${JSON.stringify(scoped)})`);
    console.log('Header actions:', JSON.stringify(actions));
    assert.deepEqual(actions, ['Collapse class', 'Collapse function', 'Show whole function', 'Collapse function', 'Collapse function'], 'Each hunk offers what fits it');
    // Two hunks of joined() are one view of it; apart() keeps its long middle hidden but shows its ends.
    assert.equal(await lines('v += 10;'), 1, 'joined(): the lines between its two hunks show');
    assert.equal(await lines('export function apart'), 1, 'apart(): its first line shows');
    assert.equal(await lines('x += 15;'), 0, 'apart(): its long middle stays hidden');
    assert.equal(await lines('w += 5;'), 0, 'long(): plain context');
    // Collapse, per hunk: the class goes back to plain context.
    await js(`[...window.q(${JSON.stringify(scoped)}).querySelectorAll('[data-collapse-scope]')][0].click()`);
    await wait(`window.shownCount(${JSON.stringify(scoped)},'export class Small {')===0`);
    assert.ok(!(await js<string[]>(`window.rails(${JSON.stringify(scoped)})`)).includes('2:start'), 'Collapsed, the rail goes');
    assert.equal(await lines('v += 10;'), 1, 'Other hunks keep theirs');
    // The setting turns it off, and back on.
    const setScope = (on: boolean) =>
      js(`(async()=>{const prefs=await window.electronAPI.loadPreferences();const next={...prefs,codeIntelligence:{...(prefs.codeIntelligence??{}),showScope:${on}}};
        await window.electronAPI.savePreferences(next);window.dispatchEvent(new CustomEvent('gnosis-preferences-changed',{detail:next}))})()`);
    await setScope(false);
    await wait(`window.shownCount(${JSON.stringify(scoped)},'v += 10;')===0`);
    assert.deepEqual(await js(`window.rails(${JSON.stringify(scoped)})`), [], 'Off, no rails');
    await setScope(true);
    await wait(`window.shownCount(${JSON.stringify(scoped)},'v += 10;')===1`);
    // A crumb jumps inside a definition shown whole: deep.ts's run() is, and going to it revealed nothing (above).

    // ═══ The outline (#394) ═══
    const outline = rowOf('src/nav/outline.ts');
    await select('outline.ts');
    await wait(`window.outline(${JSON.stringify(outline)})?.chips.length===4`);
    const collapsed = await js<{ summary: string; chips: string[]; progress: string; height: number }>(`window.outline(${JSON.stringify(outline)})`);
    console.log('Outline:', JSON.stringify(collapsed));
    assert.equal(collapsed.summary, 'Changes 4 functions');
    assert.deepEqual(collapsed.chips, ['modified:function merge()', 'removed:function rebase()', 'modified:updateBranch()', 'added:function squash()']);
    // Jumping from it: a removed function goes to its deleted first line, by the old file's numbers.
    await setWidth(outline, '680px');
    clickPoint(await center(outline, '.diff-outline-chip[data-change=removed] .diff-outline-go', STREAM));
    await landed(outline);
    let marks = await here(outline);
    let landing = await state(outline);
    let top = await js<number | null>(`window.lineTop(${JSON.stringify(outline)},'export function rebase(list',true)`);
    console.log('Outline jump to rebase:', JSON.stringify({ top, bottom: landing.bottom, marks }));
    assert.ok(top !== null && landing.bottom !== null && Math.abs(top - landing.bottom) <= 2, 'The removed function’s first line lands under the pinned header');
    assert.equal(marks[0]?.text.startsWith('export function rebase'), true, 'and is marked here');
    // From the keyboard: Enter on a symbol goes there; focus stays on it.
    await js(`(()=>{const s=window.q('${STREAM}');s.scrollTop+=window.q(${JSON.stringify(outline)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await settle();
    await js(`window.q(${JSON.stringify(outline)}).querySelector('.diff-outline-chip[data-change=added] .diff-outline-go').focus()`);
    await press('Enter', '\r');
    await landed(outline);
    marks = await here(outline);
    landing = await state(outline);
    top = await js<number | null>(`window.lineTop(${JSON.stringify(outline)},'export function squash(',false)`);
    assert.ok(top !== null && landing.bottom !== null && Math.abs(top - landing.bottom) <= 2, 'Enter on squash() lands on it');
    assert.equal(marks[0]?.text.startsWith('export function squash'), true, 'squash() is marked here');
    assert.ok(await js<boolean>(`document.activeElement?.matches('.diff-outline-go')`), 'Focus stays on the outline');
    // Per-symbol Viewed: expand, tick each, and the outline offers to mark the file.
    await js(`(()=>{const s=window.q('${STREAM}');s.scrollTop+=window.q(${JSON.stringify(outline)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await js(`window.q(${JSON.stringify(outline)}).querySelector('.diff-outline-toggle').click()`);
    await wait(`window.outline(${JSON.stringify(outline)}).rows.length===4`);
    for (let i = 0; i < 3; i++) await js(`window.q(${JSON.stringify(outline)}).querySelectorAll('.diff-outline-tick')[${i}].click()`);
    await settle();
    let expanded = await js<{ rows: string[]; progress: string }>(`window.outline(${JSON.stringify(outline)})`);
    assert.equal(expanded.progress, '3/4 viewed');
    await js(`window.q(${JSON.stringify(outline)}).querySelectorAll('.diff-outline-tick')[3].click()`);
    await settle();
    expanded = await js(`window.outline(${JSON.stringify(outline)})`);
    console.log('Outline ticked:', JSON.stringify(expanded));
    assert.ok(expanded.rows.every((r) => r.endsWith(':ticked')), 'Every symbol is ticked');
    assert.match(expanded.progress, /^All viewed\s*Mark file viewed$/, 'All ticked, it offers to mark the file');
    assert.equal(await js(`window.q(${JSON.stringify(outline)}).querySelector('.changes-file-actions input[type=checkbox]').checked`), false, 'It does not mark the file by itself');
    // The ticks survive leaving Changes and coming back.
    await click('Conversation');
    await tabShown('Conversation');
    await click('Changes');
    await wait("window.deepAll('[role=treeitem]').length>0");
    await select('outline.ts');
    await wait(`window.outline(${JSON.stringify(outline)})?.rows.length===4`);
    assert.ok((await js<{ rows: string[] }>(`window.outline(${JSON.stringify(outline)})`)).rows.every((r) => r.endsWith(':ticked')), 'Ticks are kept');
    await js(`[...window.q(${JSON.stringify(outline)}).querySelectorAll('.diff-outline-mark')].find(b=>b.textContent.trim()==='Mark file viewed').click()`);
    await wait(`window.q(${JSON.stringify(outline)}).querySelector('.changes-file-actions input[type=checkbox]').checked`);
    // Collapse the outlines again for the checks that follow.
    await js(`window.q(${JSON.stringify(outline)}).querySelector('.changes-file-actions input[type=checkbox]').click()`);
    await wait(`!window.q(${JSON.stringify(outline)}).querySelector('.changes-file-actions input[type=checkbox]').checked`);
    await settle();
    await js(`window.q(${JSON.stringify(outline)})?.querySelector('.diff-outline-toggle[aria-expanded=true]')?.click()`);

    // ═══ Added and deleted files (#394): the outline and the pinned breadcrumb, from the patch, with no read ═══
    const wholeFiles = [
      {
        file: 'wire_response.rs',
        path: 'src/nav/wire_response.rs',
        summary: 'Adds 1 struct and 1 impl block',
        pin: 'let value_20 = 20 as f32;',
        innermost: 'Go to function new',
      },
      { file: 'widget_panel.ts', path: 'src/nav/widget_panel.ts', summary: 'Adds 1 class', pin: 'size += 12; // resize', innermost: 'Go to function resize' },
      { file: 'worker_job.ts', path: 'src/nav/worker_job.ts', summary: 'Removes 2 functions', pin: 'input -= 12; // stop', innermost: 'Go to function stopJob', deleted: true },
    ];
    for (const w of wholeFiles) {
      const root = rowOf(w.path);
      await select(w.file);
      await wait(`window.outline(${JSON.stringify(root)})?.chips.length>0`);
      const bar = await js<{ summary: string; chips: string[] }>(`window.outline(${JSON.stringify(root)})`);
      console.log(`${w.file}: outline`, JSON.stringify(bar));
      assert.equal(bar.summary, w.summary, `${w.file}: the outline says what the file adds or removes`);
      const change = w.deleted ? 'removed' : 'added';
      assert.ok(bar.chips.every((chip) => chip.startsWith(`${change}:`)), `${w.file}: every symbol is ${change}: ${JSON.stringify(bar.chips)}`);
      await setWidth(root, '680px');
      const pinned = await pin(root, STREAM, w.pin, !!w.deleted);
      console.log(`${w.file}: pinned`, JSON.stringify({ crumbs: pinned.crumbs, live: pinned.live }));
      assert.ok(pinned.stuck && pinned.live === 'scope', `${w.file}: the one hunk's header pins and follows the reader`);
      assert.equal(pinned.crumbs.at(-1), w.innermost, `${w.file}: the pinned breadcrumb names where the reader is`);
    }
    // Every read of these paths, by PR: the PR under review and the PRs the queue prepares in the background, which in
    // this fixture list the same added and deleted files.
    const wholeReads = await js<string[]>(`window.navReadUrls.filter(r=>${JSON.stringify(wholeFiles.map((w) => w.path))}.includes(r.split(' ')[1]))`);
    console.log('Reads of added and deleted files, by PR:', JSON.stringify(wholeReads));
    assert.deepEqual(
      wholeReads,
      [],
      'Added and deleted files read nothing: the patch is the file'
    );

    // ═══ Performance: scrolling while the pinned header follows the reader, with rails and the outline on the page ═══
    await select('far_mod.rs');
    await js(`(()=>{const s=window.q('${STREAM}');const section=window.q(${JSON.stringify(far)}).querySelector('.diff-hunk');
      s.scrollTop+=section.getBoundingClientRect().top-s.getBoundingClientRect().top+200})()`);
    await settle();
    await js(`(async()=>{const s=window.q('${STREAM}');const section=window.q(${JSON.stringify(far)}).querySelector('.diff-hunk');
      const h=section.querySelector('[data-hunk-header]');window.__places=0;window.__placeWatch=new MutationObserver(l=>window.__places+=l.length);window.__placeWatch.observe(h,{attributeFilter:['data-live-key']});
      window.__longTasks=[];const deltas=[];let last=performance.now();
      // timing-ok: measure (frames a performance measurement counts)
      for(let i=0;i<120;i++){s.scrollTop+=20;await new Promise(r=>requestAnimationFrame(r));const now=performance.now();deltas.push(now-last);last=now}
      deltas.sort((a,b)=>a-b);window.__scrollRun={frames:deltas.length,p50:Math.round(deltas[deltas.length>>1]*10)/10,max:Math.round(deltas.at(-1)*10)/10}})()`);
    // The place the header names after the last frame counts too.
    await settle();
    const scrolling = await js<{ frames: number; p50: number; max: number; longTasks: number[]; places: number }>(
      `(()=>{window.__places+=window.__placeWatch.takeRecords().length;window.__placeWatch.disconnect();return {...window.__scrollRun,longTasks:window.__longTasks.map(t=>Math.round(t.duration)),places:window.__places}})()`
    );
    console.log('Scrolling far_mod.rs 20 px a frame, following the reader:', JSON.stringify(scrolling));
    assertPerf('breadcrumb nav: long tasks while the header follows the reader', scrolling.longTasks.length, 0, { unit: 'long tasks', detail: JSON.stringify(scrolling.longTasks) });
    assert.ok(scrolling.places > 10, `The header follows line by line: ${scrolling.places}`);

    // ═══ An Explanation topic: the same core checks in a slide ═══
    await openTopic();
    const slideDeep = topicFile('src/nav/deep.ts');
    await wait(`!!window.q(${JSON.stringify(slideDeep)})&&window.symbols(${JSON.stringify(slideDeep)}).length>=2`, 500);
    // The topic's code column sets its own width: the window is fixed at 1440 px for it (openTopic). The file comes into
    // view first, as a reader scrolls to it.
    // Straight into the middle of a file of the topic never shown, as a review check, the outline or a deep link arrives.
    const slideFar = topicFile('src/nav/far_mod.rs');
    await wait(`!!window.lineRow(${JSON.stringify(slideFar)},'total += 40 * 2;',false)`, 500);
    console.log('Topic, arriving:', JSON.stringify(await arrive(slideFar, DOC, 'total += 40 * 2;')));
    await wait(`window.jumpState(${JSON.stringify(slideFar)}).crumbs.length>0`).catch(() => undefined);
    const farDirect = await state(slideFar);
    assert.ok(farDirect.stuck && farDirect.live === 'scope', `Topic: a direct jump into a file never shown pins its header: ${JSON.stringify(farDirect)}`);
    assert.deepEqual(farDirect.crumbs, ['Go to module api', 'Go to impl Client', 'Go to function handle'], 'Topic: and it follows the reader');
    console.log('Topic deep.ts, arriving:', JSON.stringify(await arrive(slideDeep, DOC, 'next += 30 * 2;')));
    await wait(`window.jumpState(${JSON.stringify(slideDeep)}).crumbs.length>0`).catch(() => undefined);
    const deepDirect = await state(slideDeep);
    assert.ok(deepDirect.stuck && deepDirect.live === 'scope', `Topic: arriving straight in deep.ts pins its header: ${JSON.stringify(deepDirect)}`);
    const slidePinned = await pin(slideDeep, DOC, 'next += 30 * 2;');
    assert.deepEqual(slidePinned.crumbs, ['Go to module Engine', 'Go to class Scheduler', 'Go to function run', 'Go to function step'], 'Topic: the same pinned breadcrumb');
    await jump('Topic', slideDeep, 'Go to class Scheduler', 'export class Scheduler {', { above: 'export namespace Engine', revealed: true });
    await pin(slideDeep, DOC, 'next += 40 * 2;');
    await jump('Topic', slideDeep, 'Go to function step', 'function step(value: number): number {', { keyboard: true, revealed: false });
    await js('document.activeElement?.blur()');
    const slideScoped = topicFile('src/nav/scoped.ts');
    await wait(`window.rails(${JSON.stringify(slideScoped)}).length>0`, 500);
    assert.equal(await js<number>(`window.shownCount(${JSON.stringify(slideScoped)},'export class Small {')`), 1, 'Topic: show scope shows the short class whole');
    assert.ok((await js<string[]>(`window.rails(${JSON.stringify(slideScoped)})`)).includes('2:start'), 'Topic: with its rail');
    assert.ok((await js<string[]>(`window.headerActions(${JSON.stringify(slideScoped)})`)).includes('Collapse class'), 'Topic: and Collapse');
    const slideOutline = topicFile('src/nav/outline.ts');
    // The reader comes to the file: a topic's file far from the view loads its structure as it nears it.
    console.log(
      'Topic files:',
      JSON.stringify(await js(`[...document.querySelectorAll('[data-explanation-section="1"] .review-file-group')].map(g=>[g.dataset.filePath.replace(/^.*\\/nav\\//,''),Math.round(g.getBoundingClientRect().top),Math.round(g.getBoundingClientRect().height)])`))
    );
    await js(`(()=>{const s=window.q('${DOC}');s.scrollTop+=window.q(${JSON.stringify(slideOutline)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await settle();
    await wait(`window.outline(${JSON.stringify(slideOutline)})?.chips.length===4||window.outline(${JSON.stringify(slideOutline)})?.rows.length===4`, 500).catch(async (error: unknown) => {
      console.log(
        'Topic outline, timed out:',
        JSON.stringify(
          await js(`(async()=>{const client=await import('/lib/syntax-scope-client.ts');const traces=(await import('/lib/structure-trace.ts')).structureTraces();
            return {outline:window.outline(${JSON.stringify(slideOutline)}),top:document.querySelector(${JSON.stringify(slideOutline)})?.getBoundingClientRect().top,
              definitions:client.definitionStats(),traces:Object.entries(traces).filter(([k])=>k.includes('outline.ts')),
              timings:client.syntaxTimings.filter(t=>t.key.includes('outline.ts')).map(t=>({key:t.key,priority:t.priority,cached:t.cached})),
              scopes:[...document.querySelector(${JSON.stringify(slideOutline)}).querySelectorAll('.diff-gap-scope')].map(e=>e.hasAttribute('data-provisional')?'provisional':'parsed'),
              notes:[...document.querySelector(${JSON.stringify(slideOutline)}).querySelectorAll('[data-structure]')].map(e=>e.dataset.structure),
              lines:window.deepAll('[data-line]',document.querySelector(${JSON.stringify(slideOutline)})).length,
              bars:[...document.querySelector(${JSON.stringify(slideOutline)}).querySelectorAll('.diff-gap')].map(b=>b.textContent.trim().slice(0,90)),
              topicCached:await (async()=>{const files=(await import('/lib/inspection-cache.ts')).inspectionFiles;const r={url:'https://github.com/klang/engine/pull/121',path:'src/nav/outline.ts',baseSha:'base-1',headSha:'head-1'};
                return {both:!!files.peek(r),after:!!files.peekAfter(r)}})(),
              cached:await (async()=>{const files=(await import('/lib/inspection-cache.ts')).inspectionFiles;const r={url:'https://github.com/klang/engine/pull/150',path:'src/nav/outline.ts',baseSha:'base-0',headSha:'head-0'};
                return {both:!!files.peek(r),after:!!files.peekAfter(r)}})(),
              memo:!!client.peekDefinitions('["https://github.com/klang/engine/pull/150","src/nav/outline.ts","base-0","head-0"]:after')}})()`)
        )
      );
      await js(`(()=>{const s=window.q('${DOC}');s.scrollTop+=window.q(${JSON.stringify(slideOutline)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
      await settle().catch(() => {});
      console.log('Topic outline, once in view:', JSON.stringify(await js(`window.outline(${JSON.stringify(slideOutline)})`)));
      throw error;
    });
    const topicOutline = await js<{ summary: string; chips: string[] }>(`window.outline(${JSON.stringify(slideOutline)})`);
    assert.equal(topicOutline.summary, 'Changes 4 functions', 'Topic: the same outline');
    // An added file in a slide: its outline from the topic's patch, as in Changes.
    const slidePanel = topicFile('src/nav/widget_panel.ts');
    await js(`(()=>{const s=window.q('${DOC}');s.scrollTop+=window.q(${JSON.stringify(slidePanel)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await wait(`window.outline(${JSON.stringify(slidePanel)})?.chips.length>0||window.outline(${JSON.stringify(slidePanel)})?.rows.length>0`, 500);
    assert.equal((await js<{ summary: string }>(`window.outline(${JSON.stringify(slidePanel)})`)).summary, 'Adds 1 class', 'Topic: an added file’s outline');
    await js(`(()=>{const s=window.q('${DOC}');s.scrollTop+=window.q(${JSON.stringify(slideOutline)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await settle();
    clickPoint(await center(slideOutline, '.diff-outline-chip[data-change=modified] .diff-outline-go', DOC));
    await landed(slideOutline);
    const topicLanding = await state(slideOutline);
    const topicTop = await js<number | null>(`window.lineTop(${JSON.stringify(slideOutline)},'export function merge(',false)`);
    assert.ok(topicTop !== null && topicLanding.bottom !== null && Math.abs(topicTop - topicLanding.bottom) <= 2, 'Topic: the outline goes to merge()');
    // Per-symbol ticks are the file revision's, in a topic as in Changes.
    await js(`(()=>{const s=window.q('${DOC}');s.scrollTop+=window.q(${JSON.stringify(slideOutline)}).getBoundingClientRect().top-s.getBoundingClientRect().top})()`);
    await js(`window.q(${JSON.stringify(slideOutline)}).querySelector('.diff-outline-toggle').click()`);
    await wait(`window.outline(${JSON.stringify(slideOutline)}).rows.length===4`);
    await js(`window.q(${JSON.stringify(slideOutline)}).querySelectorAll('.diff-outline-tick')[1].click()`);
    await settle();
    const key = await js<string>(`(async()=>{const {fileRevisionKey}=await import('/lib/pr-changes.ts');return fileRevisionKey('https://github.com/klang/engine/pull/121','src/nav/outline.ts','base-1','head-1')})()`);
    assert.equal(
      await js(`(async()=>(await import('/lib/file-view-progress.ts')).isSymbolViewed(${JSON.stringify(key)},'function:rebase'))()`),
      true,
      'Topic: a tick is kept under the file revision Changes uses'
    );
    assert.deepEqual(errors, [], 'No console errors');
    console.log('Breadcrumb navigation checks passed: languages, pinned and unpinned crumbs, gaps, sides, input, motion, reading position, show scope, the outline, a topic and performance.');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});
