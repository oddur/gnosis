import { clickControl } from './workbench-controls';
import { DIFF_LAYOUT_KEYS, loadWorkbenchPage, screenshotsEnabled, waitDiffLayout, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { scopeAfter, scopeBefore } from './fixtures/syntax-scope';

/**
 * A conflict session for the Conflicts view's part of this suite: src/scope.ts as the PR changed it (Changes' version),
 * and main changing the same line of flush() another way, so the one conflict sits inside the method.
 */
function parityConflict() {
  const text = (lines: string[]) => `${lines.join('\n')}\n`;
  const theirs = scopeBefore.map((line) => (line === '    total += 30;' ? '    total += 30 + 1;' : line));
  const original = scopeAfter.flatMap((line) =>
    line === '    total += 30 * 2;'
      ? ['<<<<<<< feature/scope', line, '||||||| ancestor', '    total += 30;', '=======', '    total += 30 + 1;', '>>>>>>> main']
      : [line]
  );
  return {
    id: 'e'.repeat(64),
    account: 'oddur',
    url: 'https://github.com/klang/engine/pull/120',
    title: 'Bound retry delays',
    headRepo: 'klang/engine',
    baseRepo: 'klang/engine',
    headBranch: 'feature/scope',
    baseBranch: 'main',
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    tree: 'c'.repeat(40),
    version: 1,
    status: 'editing',
    files: [
      {
        path: 'src/scope.ts',
        mode: '100644',
        base: text(scopeBefore),
        ours: text(scopeAfter),
        theirs: text(theirs),
        original: text(original),
        result: text(original),
        resolved: false,
        source: 'manual',
      },
    ],
  };
}

/**
 * Explanation topics show diffs as Changes does (#157 parity). AGENTS.md: Changes (PrFileInspection/ChangesDiff) and
 * Explanation topics (SlideView/ReviewDiff) render diffs through the same components. This suite fails when a topic's
 * diff stops doing so: the same file, src/scope.ts from tests/fixtures/syntax-scope.ts, opens in Changes and in a topic
 * that shows two of its four hunks (`?explanation-parity`).
 *
 * - Both render ChangesDiff: `.changes-diff`, `.diff-hunk` sections and `[data-hunk-header]` bars built of the same parts,
 *   with the same tree-sitter breadcrumbs, line ranges and counts for the hunks the topic shows.
 * - The topic's file header is Changes' code-tier header with the same palette; its hunk headers use the same colours.
 * - Show whole function reveals the method in the topic; a header pins under the file header while the topic's code
 *   scrolls in the explanation document; the inline explanation and a draft comment sit on their line.
 * - In both, a pinned crumb scrolls to its definition by mouse and by keyboard, revealing nothing (#417).
 * - A topic marks the lines changed since the reader viewed the file, as Changes does (lib/since-viewed.ts).
 *
 * With GNOSIS_PARITY_SHOTS=1 it prints `PARITYSHOT <name> <base64 PNG>` lines of both surfaces, light and dark.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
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
  const wait = async (expression: string, tries = 250) => {
    for (let i = 0; i < tries; i++) {
      if (await js(expression)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(40);
    }
    throw Error(`Timed out: ${expression}\n${errors.join('\n')}`);
  };
  // The button is waited for, not slept after: what a click opens is read through a wait of its own.
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()===${JSON.stringify(label)}||e.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(`!!${find}`).catch(() => {});
    await js(
      `(()=>{const e=${find};if(!e)throw Error('Missing '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  };
  /**
   * Reads `expression` once the diffs it reads have come to rest: the diffs near the view have their real heights, no
   * stream, pinned header, jump or Explanation scroll still moves them (waitDiffLayout), the files' structure reads have
   * named their scopes, and the breadcrumbs are fitted to the diff's width.
   */
  const steady = async <T = unknown>(expression: string): Promise<T> => {
    await waitDiffLayout(win.webContents, [...DIFF_LAYOUT_KEYS, 'structure-reads', 'crumbs-fit'], 30_000);
    return js<T>(expression);
  };
  // Inputs sent, and (window.__inputs: their pointerup or keyup) handled: input and scripts reach the page on separate channels, and input can
  // come later on a busy runner, so a check made after input waits until the page has handled it.
  let sent = 0;
  const handled = () => wait(`window.__inputs>=${sent}`);
  // Screenshots only (GNOSIS_PARITY_SHOTS): the theme's fonts are in, and every diff on the page has landed its jumps.
  const settle = async () => {
    await js('document.fonts.ready');
    if (await js("!!window.__gnosisSettled?.checks.get('changes-jump')?.size")) await waitSettled(win.webContents, 'changes-jump');
  };
  const shots = !!process.env.GNOSIS_PARITY_SHOTS;
  const images = new Map<string, string>();
  /** Each Changes shot beside the topic's, labelled, drawn on a canvas in the page. */
  const sideBySide = async () => {
    for (const kind of ['unpinned', 'pinned', 'comment'])
      for (const theme of ['light', 'dark']) {
        const left = images.get(`changes-${kind}-${theme}`),
          right = images.get(`explanation-${kind}-${theme}`);
        if (!left || !right) continue;
        const png = await js<string>(`(async()=>{const load=s=>new Promise(r=>{const i=new Image();i.onload=()=>r(i);i.src='data:image/png;base64,'+s});
          const [a,b]=await Promise.all([load(${JSON.stringify(left)}),load(${JSON.stringify(right)})]);const gap=24,top=32;
          const c=document.createElement('canvas');c.width=a.width+b.width+gap;c.height=Math.max(a.height,b.height)+top;const x=c.getContext('2d');
          x.fillStyle=${JSON.stringify(theme === 'dark' ? '#0d1117' : '#ffffff')};x.fillRect(0,0,c.width,c.height);
          x.fillStyle=${JSON.stringify(theme === 'dark' ? '#c9d1d9' : '#24292f')};x.font='600 14px system-ui, sans-serif';
          x.fillText('Changes',10,21);x.fillText('Explanation topic',a.width+gap+10,21);x.drawImage(a,0,top);x.drawImage(b,a.width+gap,top);
          return c.toDataURL('image/png').split(',')[1]})()`);
        console.log(`PARITYSHOT side-by-side-${kind}-${theme} ${png}`);
      }
  };
  /** Prints the region of `rect` (an expression) in light and dark. */
  const capture = async (name: string, rect: string) => {
    if (!shots) return;
    for (const dark of [false, true]) {
      await js(`document.documentElement.classList.toggle('dark',${dark})`);
      await settle();
      const r = await js<{ x: number; y: number; width: number; height: number }>(rect);
      const png = (await win.webContents.capturePage(r)).toPNG().toString('base64');
      images.set(`${name}-${dark ? 'dark' : 'light'}`, png);
      console.log(`PARITYSHOT ${name}-${dark ? 'dark' : 'light'} ${png}`);
    }
    await js(`document.documentElement.classList.toggle('dark',false)`);
    await settle();
  };
  /**
   * With screenshots on: three changed lines of src/scope.ts in Changes, in the app's light and dark themes, with Syntax
   * tokens on (after) and off (before: Pierre's word marks), written to GNOSIS_SCREENSHOT_DIR as
   * token-diff-<line>-<before|after>-<theme>.png.
   */
  const tokenShots = async () => {
    const dir = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/review/explanation-parity');
    fs.mkdirSync(dir, { recursive: true });
    const rowOf = (text: string) =>
      `window.deepAll('[data-line]',document.querySelector('.commit-stream-row[data-file="src/scope.ts"]')).find(e=>e.dataset.lineType==='change-addition'&&e.textContent.trim()===${JSON.stringify(text)})`;
    const lines: [string, string][] = [
      ['call', 'result.push(join(root, name.trim()));'],
      ['string', "expect(resolvePaths('/r', [' a '])).toEqual(['/r/a']);"],
      ['operator', 'total += 30 * 2;'],
    ];
    const shoot = async (label: string) => {
      for (const [name, text] of lines) {
        await wait(`!!${rowOf(text)}`);
        await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const r=${rowOf(text)};s.scrollTop+=r.getBoundingClientRect().top-s.getBoundingClientRect().top-160})()`);
        await waitDiffLayout(win.webContents, [...DIFF_LAYOUT_KEYS], 30_000);
        for (const dark of [false, true]) {
          await js(`document.documentElement.classList.toggle('dark',${dark})`);
          await settle();
          const r = await js<{ x: number; y: number; width: number; height: number }>(region('.commit-diff-stream', 80, 200));
          fs.writeFileSync(path.join(dir, `token-diff-${name}-${label}-${dark ? 'dark' : 'light'}.png`), (await win.webContents.capturePage(r)).toPNG());
        }
      }
      await js(`document.documentElement.classList.toggle('dark',false)`);
      await settle();
    };
    const operator = rowOf('total += 30 * 2;');
    const toggle = async (on: boolean) => {
      const button = `[...document.querySelectorAll('button')].find(e=>e.getBoundingClientRect().width&&(e.getAttribute('title')==='Diff appearance'||e.textContent.trim()==='Diff appearance'))`;
      await wait(`!!${button}`);
      await js(`(()=>{const e=${button};e.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));e.click()})()`);
      await wait(`!!document.querySelector('[data-syntax-tokens-toggle]')`);
      await js(`(()=>{const e=document.querySelector('[data-syntax-tokens-toggle]');if(e.checked!==${on})e.click()})()`);
      await js(`document.querySelector('[role=dialog]')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
      await wait(`!!${operator}&&${operator}.hasAttribute('data-token-diff')===${on}`);
    };
    await shoot('after');
    await toggle(false);
    await shoot('before');
    await toggle(true);
  };
  /** A region of a scroller: its full width, from `top` px below its top edge, `height` tall. */
  const region = (scroller: string, top: number, height: number) =>
    `(()=>{const b=document.querySelector(${JSON.stringify(scroller)}).getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(b.top+${top}),width:Math.round(b.width),height:Math.round(Math.min(${height},b.height-${top}))}})()`;
  /** Clicks a code line's number in `root`'s diffs, as a reader does, to start a comment there. */
  const clickLineNumber = async (root: string, line: number) => {
    const point = await js<{ x: number; y: number }>(`(()=>{const root=document.querySelector(${JSON.stringify(root)});
      const cells=window.deepAll('[data-column-number="${line}"]',root);
      const cell=cells.find(e=>e.dataset.lineType==='change-addition')??cells.find(e=>e.dataset.lineType!=='change-deletion');
      if(!cell)throw Error('No line ${line}');cell.scrollIntoView({block:'center'});const r=cell.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
    sent++;
    win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    await handled();
  };
  type Jump = { file: number; bottom: number | null; height: number | null; section: number | null; lines: number; hidden: string; line: number | null; active: string | null; crumbs: string[] };
  /** The pinned header in `root` and the first shown line with `text`, for a pinned crumb's jump (#417). */
  const jumpState = (root: string, text: string) =>
    steady<Jump>(`(()=>{const g=document.querySelector(${JSON.stringify(root)});const file=g.querySelector('.changes-file-header').getBoundingClientRect();
      const h=g.querySelector('.diff-gap[data-hunk-header][data-stuck]');const r=h?.getBoundingClientRect();
      const l=window.deepAll('[data-line]',g).find(e=>e.textContent.includes(${JSON.stringify(text)})&&e.dataset.lineType!=='change-deletion'&&e.getBoundingClientRect().height>0);
      const a=document.activeElement;
      return {file:Math.round(file.bottom),bottom:r?Math.round(r.bottom):null,height:r?Math.round(r.height):null,section:h?Math.round(h.parentElement.getBoundingClientRect().top):null,
        lines:window.deepAll('[data-line]',g).length,hidden:[...g.querySelectorAll('.diff-gap[data-gap]')].map(e=>e.getAttribute('aria-label')).join('|'),
        line:l?Math.round(l.getBoundingClientRect().top):null,active:a?.matches?.('.diff-gap-live button[data-jump]')?a.getAttribute('aria-label'):null,
        crumbs:h?[...h.querySelectorAll('.diff-gap-live button[data-jump]')].map(b=>b.getAttribute('aria-label')):[]}})()`);
  /**
   * Clicks (or, from the keyboard, focuses and presses Enter on) the pinned crumb `label` in `root`, and checks that
   * the definition's first line (`text`) lands right under the pinned header, or, hidden in a gap, its gap's bar
   * pinned in place; that nothing was revealed; and that the header kept its height.
   */
  const shown = (root: string, text: string) =>
    js<boolean>(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(root)})).some(e=>e.textContent.includes(${JSON.stringify(text)})&&e.getBoundingClientRect().height>0)`);
  /** `reveal`: the definition's first line starts hidden; `between` must show after the jump and `above` must not. */
  const checkJump = async (
    surface: string,
    root: string,
    label: string,
    text: string,
    keyboard: boolean,
    reveal?: { between: string; above: string }
  ) => {
    // Read once the pinned header has stopped moving (jumpState waits for that).
    const before = await jumpState(root, text);
    assert.ok(before.crumbs.includes(label), `${surface}: the pinned header has the crumb ${label}: ${JSON.stringify(before.crumbs)}`);
    if (keyboard) {
      await js(`[...document.querySelectorAll(${JSON.stringify(root + ' [data-stuck] .diff-gap-live button[data-jump]')})].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}).focus()`);
      sent++;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    } else {
      const point = await js<{ x: number; y: number }>(`(()=>{const b=[...document.querySelectorAll(${JSON.stringify(root + ' [data-stuck] .diff-gap-live button[data-jump]')})].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)});
        const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
      sent++;
      win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    }
    // The jump has landed (lib/tree-symbol-sync.ts), its mark is on, and where it landed has stopped moving.
    await handled();
    await waitSettled(win.webContents, 'changes-jump');
    await wait(`window.deepAll('[data-here]',document.querySelector(${JSON.stringify(root)})).length>0`, 60);
    const after = await jumpState(root, text);
    console.log(`${surface}: ${label}`, JSON.stringify({ before: { ...before, crumbs: undefined }, after: { ...after, crumbs: undefined } }));
    assert.ok(after.line !== null && after.bottom !== null && Math.abs(after.line - after.bottom) <= 2, `${surface}: the definition's first line sits right under the pinned header`);
    if (reveal) {
      // Every line from the definition's first line down to the reader shows; nothing above it does.
      assert.equal(before.line, null, `${surface}: the definition's first line started hidden`);
      assert.ok(after.lines > before.lines, `${surface}: the lines down to the reader were revealed`);
      assert.equal(await shown(root, reveal.between), true, `${surface}: the lines between the definition and the hunk show`);
      assert.equal(await shown(root, reveal.above), false, `${surface}: nothing above the definition shows`);
    } else {
      assert.equal(after.lines, before.lines, `${surface}: nothing was revealed`);
      assert.equal(after.hidden, before.hidden, `${surface}: every gap still hides what it hid`);
    }
    assert.equal(after.height, before.height, `${surface}: the header keeps its height`);
    if (keyboard) assert.equal(after.active, label, `${surface}: focus stays on the pinned crumb`);
    // Where it landed flashes, as a review check's line does: the line, or the gap bar standing in for it.
    const still = await js<boolean>(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
    const flashed = await js<{ kind: string; anim: string; band: string; gutter: boolean | null }[]>(`(()=>{const marks=root=>window.deepAll('[data-here]',root).filter(e=>!e.matches('[data-column-number],[data-gutter-buffer]')&&e.getAttribute('data-here-part')!=='body').map(e=>{const bar=e.matches('.diff-gap');const c=getComputedStyle(e,bar?'::before':'::after');const r=e.getBoundingClientRect();
        const i=e.getAttribute('data-line-index');const col=e.closest('[data-deletions],[data-additions]')??e.closest('[data-code]');const g=i!==null&&col?col.querySelector('[data-column-number][data-line-index="'+i+'"]'):null;
        return {kind:e.matches('[data-line]')?'line':bar?'bar':'other',text:e.textContent.trim().slice(0,40),anim:c.animationName.replace(/-[ab]$/,''),band:c.backgroundColor,gutter:g?g.getAttribute('data-here')!==null:null,
          edge:g?getComputedStyle(g).color:bar?c.boxShadow:null,top:Math.round(r.top),height:Math.round(r.height)}});return marks(document.querySelector(${JSON.stringify(root)}))})()`);
    console.log(`${surface}: here`, JSON.stringify(flashed));
    // The whole definition is marked, its signature most and the rest of it more softly (lib/diff-here.ts).
    const body = await js<number>(`window.deepAll('[data-line][data-here][data-here-part=body]',document.querySelector(${JSON.stringify(root)})).length`);
    assert.ok(body > 0, `${surface}: the rest of the definition is marked too: ${body} rows`);
    assert.deepEqual(
      flashed.map((f) => [f.kind, f.anim, f.gutter, ...(still ? [f.band] : [])]),
      [['line', still ? 'none' : 'gnosis-here-band', true, ...(still ? ['rgba(47, 85, 212, 0.22)'] : [])]],
      `${surface}: where the jump landed is marked here${still ? ', still under reduced motion' : ''}`
    );
    // The band lasts 2 s: wait for it to end rather than sleep past it.
    await wait(`window.deepAll('[data-here]',document.querySelector(${JSON.stringify(root)})).length===0`, 200);
    const done = await jumpState(root, text);
    assert.equal(await js<number>(`window.deepAll('[data-here]',document.querySelector(${JSON.stringify(root)})).length`), 0, `${surface}: the band ends`);
    assert.equal(done.line, after.line, `${surface}: the flash moved nothing`);
    assert.equal(done.lines, after.lines, `${surface}: nothing was revealed`);
    return after;
  };
  type Header = { parts: string[]; crumbs: string; range?: string; counts?: string; show?: string };
  type Palette = { file: string; fileText: string; hunk: string; hunkText: string; added: string; keyword: string };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&explanation-parity`);
    await waitForWorkbenchQueue(win.webContents);
    // pointerup, not mouseup: a Radix menu trigger opens on pointerdown and cancels it, and a cancelled pointerdown has
    // no mouseup (#447: "Timed out: window.__inputs>=14" at Recently viewed). Every sent click still has its pointerup.
    await js(`if(window.__inputs===undefined){window.__inputs=0;for(const type of ['pointerup','keyup'])addEventListener(type,()=>window.__inputs++,true)}`);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      // Each hunk header of a diff: its parts in order, its breadcrumb, lines, counts and Show whole action.
      window.headers=root=>[...root.querySelectorAll('.changes-diff > .diff-hunk > .diff-gap[data-hunk-header]')].map(h=>({
        parts:[...h.children].map(c=>c.className),
        crumbs:[...h.querySelectorAll('.diff-gap-where > .diff-gap-scope:not([data-provisional]) .diff-gap-crumb')].map(c=>c.textContent.trim()).join(' › '),
        range:h.querySelector('.diff-gap-range > [aria-hidden]')?.textContent,counts:h.querySelector('.diff-gap-counts > [aria-hidden]')?.textContent,
        show:h.querySelector('[data-show-definition]')?.textContent.trim()}));
      // Token marks (lib/token-diff.ts) on the rows whose text is \`text\`: whether the row is painted, the text of each
      // token mark, and how many of Pierre's word marks are left.
      window.tokenRows=(root,text)=>window.deepAll('[data-line]',root).filter(e=>e.textContent.trim()===text).map(r=>({type:r.dataset.lineType,
        painted:r.hasAttribute('data-token-diff'),marks:[...r.querySelectorAll('[data-diff-span][data-token-diff]')].map(m=>m.textContent),
        words:r.querySelectorAll('[data-diff-span]:not([data-token-diff])').length}));
      // The code tier's colours, as the reader sees them.
      window.palette=root=>{const c=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
        const rgb=v=>{c.clearRect(0,0,1,1);c.fillStyle='#000';c.fillStyle=v;c.fillRect(0,0,1,1);const d=c.getImageData(0,0,1,1).data;return '#'+[d[0],d[1],d[2]].map(n=>n.toString(16).padStart(2,'0')).join('')};
        const q=s=>root.querySelector(s);const style=s=>getComputedStyle(q(s));
        return {file:rgb(style('.changes-file-header').backgroundColor),fileText:rgb(style('.changes-file-header h2').color),hunk:rgb(style('.diff-gap[data-hunk-header]').backgroundColor),
          hunkText:rgb(style('.diff-gap[data-hunk-header] .diff-gap-crumb[data-innermost]').color),added:rgb(style('.diff-gap-added').color),keyword:q('.diff-gap-kind')?rgb(style('.diff-gap-kind').color):''}};
      void 0`);

    // ── Changes: src/scope.ts whole ──
    await js("[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await clickControl(win.webContents, 'openPr');
    await clickControl(win.webContents, 'changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='scope.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='scope.ts').click()");
    const changesRow = '.commit-stream-row[data-file="src/scope.ts"]';
    await wait(`(window.headers(document.querySelector(${JSON.stringify(changesRow)})??document.body).filter(h=>h.crumbs).length>=3)`, 500);
    const changes = await steady<Header[]>(`window.headers(document.querySelector(${JSON.stringify(changesRow)}))`);
    const changesPalette = await js<Palette>(`window.palette(document.querySelector(${JSON.stringify(changesRow)}))`);
    console.log('Changes headers:', JSON.stringify(changes));
    // Changes' rows of src/scope.ts, `type:line:text`, for the focused section's ranges below (#563).
    const changesRows = await js<string[]>(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(changesRow)})).map(e=>e.dataset.lineType+':'+e.dataset.line+':'+e.textContent)`);
    // Token marks: in the changed pair `total += 30;` → `total += 30 * 2;`, only the new tokens are marked, on Pierre's
    // own mark element, and the unchanged `total += 30` is not.
    const tokenCheck = async (surface: string, root: string) => {
      const rows = `window.tokenRows(document.querySelector(${JSON.stringify(root)}),'total += 30 * 2;').concat(window.tokenRows(document.querySelector(${JSON.stringify(root)}),'total += 30;'))`;
      await wait(`(()=>{const r=${rows};return r.length===2&&r.every(x=>x.painted)})()`).catch(async (error: unknown) => {
        throw new Error(`${surface}: token marks never painted: ${JSON.stringify(await js(rows))}\n${String(error)}`);
      });
      const found = await js<{ type: string; painted: boolean; marks: string[]; words: number }[]>(rows);
      assert.deepEqual(
        found.map((row) => [row.type, row.marks, row.words]),
        [
          ['change-addition', ['* 2'], 0],
          ['change-deletion', [], 0],
        ],
        `${surface}: only the changed tokens are marked, and Pierre's word marks are replaced`
      );
      return found;
    };
    const changesTokens = await tokenCheck('Changes', changesRow);
    if (screenshotsEnabled()) await tokenShots();
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const h=document.querySelector(${JSON.stringify(changesRow)}+' [data-show-definition]').closest('.diff-gap');s.scrollTop+=h.getBoundingClientRect().top-s.getBoundingClientRect().top-140})()`);
    await capture('changes-unpinned', region('.commit-diff-stream', 0, 420));
    if (shots) {
      // The same place in split view: D switches the layout, and again switches it back.
      const layoutKey = `document.querySelector('.commit-diff-stream').dispatchEvent(new KeyboardEvent('keydown',{key:'d',bubbles:true,cancelable:true,composed:true}))`;
      const deletionColumns = `window.deepAll('[data-deletions]',document.querySelector(${JSON.stringify(changesRow)})).length`;
      await js(layoutKey);
      await wait(`document.querySelector('.pr-changes')?.dataset.diffLayout==='split'&&${deletionColumns}>0`);
      await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const h=document.querySelector(${JSON.stringify(changesRow)}+' [data-show-definition]').closest('.diff-gap');s.scrollTop+=h.getBoundingClientRect().top-s.getBoundingClientRect().top-140})()`);
      await capture('changes-split', region('.commit-diff-stream', 0, 420));
      await js(layoutKey);
      await wait(`document.querySelector('.pr-changes')?.dataset.diffLayout==='unified'&&${deletionColumns}===0`);
      await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const h=document.querySelector(${JSON.stringify(changesRow)}+' [data-show-definition]').closest('.diff-gap');s.scrollTop+=h.getBoundingClientRect().top-s.getBoundingClientRect().top-140})()`);
    }
    // A draft comment on the line the topic explains, for the same view in both.
    const flush = await js<number>(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(changesRow)})).find(e=>e.textContent.includes('total += 30 * 2'))?.dataset.line|0`);
    assert.ok(flush > 0, 'Changes shows the flush change');
    await clickLineNumber(changesRow, flush);
    await wait("!!document.querySelector('.changes-comment-composer textarea')");
    await js(`(()=>{const t=document.querySelector('.changes-comment-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Why only the 30th step?');t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const t=document.querySelector('.changes-comment-composer');s.scrollTop+=t.getBoundingClientRect().top-s.getBoundingClientRect().top-200})()`);
    await capture('changes-comment', region('.commit-diff-stream', 0, 460));
    await js(`[...document.querySelectorAll('.changes-comment-composer button')].find(b=>b.textContent.trim()==='Cancel')?.click()`);
    // Pinned: the method shown whole is taller than the view, and its header pins under the file header.
    await js(`document.querySelector(${JSON.stringify(changesRow)}+' [data-show-definition]').click()`);
    await wait(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(changesRow)})).some(e=>e.textContent.includes('flush(): number {'))`);
    await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(changesRow)})).find(e=>e.textContent.includes('total += 40;'));s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-200})()`);
    await wait(`!!document.querySelector(${JSON.stringify(changesRow)}+' .diff-gap[data-hunk-header][data-stuck]')`);
    await capture('changes-pinned', region('.commit-diff-stream', 0, 260));
    // A pinned crumb scrolls to its definition and reveals nothing (#417), by mouse and by keyboard.
    const pinChanges = async () => {
      await js(`(()=>{const s=document.querySelector('.commit-diff-stream');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(changesRow)})).find(e=>e.textContent.includes('total += 40;'));s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-200})()`);
      await wait(`!!document.querySelector(${JSON.stringify(changesRow)}+' .diff-gap[data-hunk-header][data-stuck][data-live=scope]')`);
    };
    await pinChanges();
    await checkJump('Changes', changesRow, 'Go to class StoreBridge', 'export class StoreBridge {', false, { between: 'private items = new Map', above: 'export const before29' });
    await pinChanges();
    await checkJump('Changes', changesRow, 'Go to function flush', 'flush(): number {', true);
    {
      // Ticking Viewed never moves the page, as in the Explanation: read inside the file, its header pinned, the file
      // folds and the header stays where it was; unticking opens it again in place.
      await pinChanges();
      const stream = "document.querySelector('.commit-diff-stream')";
      const fileHeader = `document.querySelector(${JSON.stringify(changesRow)}+' .changes-file-header')`;
      const viewedBox = `document.querySelector(${JSON.stringify(changesRow)}+' .changes-file-actions label input[type=checkbox]')`;
      const fileBody = `document.querySelector(${JSON.stringify(changesRow)}+' .commit-stream-file-body')`;
      const headerAt = () => js<number>(`${fileHeader}.getBoundingClientRect().top-${stream}.getBoundingClientRect().top`);
      await wait(`!!${viewedBox}&&!${viewedBox}.checked&&${stream}.scrollTop>0`);
      const pinnedAt = await headerAt();
      await js(`${viewedBox}.click()`);
      await wait(`${viewedBox}.checked&&${fileBody}.hidden`, 500);
      const streamState = () =>
        js<string>(`JSON.stringify({scrollTop:${stream}.scrollTop,scrollHeight:${stream}.scrollHeight,row:Math.round(document.querySelector(${JSON.stringify(changesRow)}).getBoundingClientRect().top-${stream}.getBoundingClientRect().top),rowHeight:document.querySelector(${JSON.stringify(changesRow)}).offsetHeight,settled:window.__gnosisSettled?[...window.__gnosisSettled.checks.keys()].map(k=>[k,window.__gnosisSettled.settled(k)]).filter(([,v])=>v!==true):null,log:window.__gnosisSettled?.log?.slice(-15)})`);
      assert.ok(Math.abs((await headerAt()) - pinnedAt) <= 2, `Changes: ticking Viewed keeps the header in place: ${pinnedAt} → ${await headerAt()} ${await streamState()}`);
      await js(`${viewedBox}.click()`);
      await wait(`!${viewedBox}.checked&&!${fileBody}.hidden`, 500);
      assert.ok(Math.abs((await headerAt()) - pinnedAt) <= 2, `Changes: unticking keeps it in place too: ${pinnedAt} → ${await headerAt()} ${await streamState()}`);
    }
    await js('document.activeElement?.blur()');

    // ── A stale topic diff refreshes by itself, through the same model as Changes ──
    // The topic's first read of src/scope.ts (both sides) disagrees with its saved hunks on the line it explains. The PR's changes
    // refresh once at the view tier, the file reads again, and the topic then shows as in Changes. Queue preparation
    // does not read the file, so the first read is the topic's.
    await js(`(async()=>{window.changeReads=[];window.scopeReads=0;window.corruptScope=1;
      const corrupt=(path,side)=>{if(path!=='src/scope.ts'||side?.kind!=='text')return side;window.scopeReads++;if(window.corruptScope<1)return side;window.corruptScope--;return {...side,content:side.content.replace('total += 30 * 2','total += 30 * 3')}};
      {const read=window.electronAPI.getPrChangeFile;window.electronAPI.getPrChangeFile=async(r,...rest)=>{if(rest[0]===true&&r.path==='src/scope.ts')throw Error('Not prepared in this check');const v=await read(r,...rest);return {...v,after:corrupt(r.path,v.after)}};}
      {const read=window.electronAPI.getPrChanges;window.electronAPI.getPrChanges=(url,refresh,options)=>{if(refresh)window.changeReads.push({view:!!options?.view,recheck:options?.recheck?.paths??null});return read(url,refresh,options)};}
      (await import('/lib/inspection-cache.ts')).inspectionFiles.clear()})()`);

    // ── The topic: the same file, two of its hunks ──
    await clickControl(win.webContents, 'queue');
    await wait("!!document.querySelector('.queue-row-main')");
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const topic = '[data-explanation-section="1"] .review-file-group';
    await wait(`!!document.querySelector(${JSON.stringify(topic)}+' .changes-diff')`, 500);
    // The parity this suite guards: the topic renders Changes' diff, not a diff of its own.
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(topic)}+' .changes-file-header')`), true, 'The topic uses the code-tier file header');
    assert.equal(await js(`document.querySelectorAll(${JSON.stringify(topic)}+' :is(.review-context-hunk,.diff-context-gap,.review-file-context)').length`), 0, 'No topic-only diff chrome');
    // The topic read the file out of step, refreshed once, and is done refreshing.
    await wait(`window.corruptScope===0&&window.changeReads.length===1&&!document.querySelector(${JSON.stringify(topic)}).textContent.includes('Updating to the latest version')`, 500);
    await wait(`window.headers(document.querySelector(${JSON.stringify(topic)})).filter(h=>h.crumbs).length>=2`, 500);
    const slide = await steady<Header[]>(`window.headers(document.querySelector(${JSON.stringify(topic)}))`);
    console.log('Topic headers:', JSON.stringify(slide));
    assert.equal(slide.length, 2, 'The topic shows its two hunks');
    for (const header of slide) {
      const twin = changes.find((other) => other.crumbs === header.crumbs);
      assert.ok(twin, `Changes shows the same breadcrumb: ${header.crumbs}`);
      // What a gap leaves out leads its bar in a part of its own: on both surfaces or on neither, for the same gap.
      const lead = (parts: string[]) => parts.includes('diff-gap-lead');
      assert.equal(lead(header.parts), lead(twin.parts), `Both bars lead with what the gap leaves out, or neither: ${header.crumbs}`);
      assert.deepEqual(header.parts, twin.parts, `The header is built of the same parts: ${header.crumbs}`);
      assert.equal(header.counts, twin.counts, `The same counts: ${header.crumbs}`);
      assert.equal(header.range, twin.range, `The same lines: ${header.crumbs}`);
      assert.equal(header.show, twin.show, `The same definition action: ${header.crumbs}`);
    }
    assert.match(slide.map((h) => h.crumbs).join('\n'), /StoreBridge › .*flush/, 'Breadcrumbs reach the method');
    assert.equal(await js('window.corruptScope'), 0, 'The topic read the file out of step with its hunks');
    assert.deepEqual(await js('window.changeReads'), [{ view: true, recheck: ['src/scope.ts'] }], 'One automatic refresh at the view tier');
    assert.ok(await js<boolean>(`!document.querySelector(${JSON.stringify(topic)}).textContent.match(/Couldn’t match|Updating to the latest|changed on GitHub/)`), 'The topic recovered');
    // Between the topic's hunks: a gap bar, as in Changes.
    assert.ok(await js(`!!document.querySelector(${JSON.stringify(topic)}+' .diff-gap[data-gap]')`), 'Gap bars between hunks');
    const slidePalette = await js<Palette>(`window.palette(document.querySelector(${JSON.stringify(topic)}))`);
    assert.deepEqual(slidePalette, changesPalette, 'The topic takes Changes’ code-tier palette');
    assert.deepEqual(await tokenCheck('Topic', topic), changesTokens, 'The topic marks the same tokens as Changes');
    // The inline explanation sits on its line.
    await wait(`[...document.querySelectorAll(${JSON.stringify(topic)}+' .inline-code-explanation')].some(e=>e.textContent.includes('Doubling only the 30th step'))`);
    await js(`(()=>{const s=document.querySelector('.explanation-document');const h=document.querySelector(${JSON.stringify(topic)});s.scrollTop+=h.getBoundingClientRect().top-s.getBoundingClientRect().top-20})()`);
    await capture('explanation-unpinned', region('.explanation-document', 0, 460));
    // A draft comment beside the inline explanation.
    await clickLineNumber(topic, flush);
    await wait(`!!document.querySelector(${JSON.stringify(topic)}+' textarea')`);
    await js(`(()=>{const t=document.querySelector(${JSON.stringify(topic)}+' textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Why only the 30th step?');t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await js(`(()=>{const s=document.querySelector('.explanation-document');const t=document.querySelector(${JSON.stringify(topic)}+' textarea');s.scrollTop+=t.getBoundingClientRect().top-s.getBoundingClientRect().top-260})()`);
    await capture('explanation-comment', region('.explanation-document', 0, 460));
    await js(`[...document.querySelectorAll(${JSON.stringify(topic)}+' button')].find(b=>b.textContent.trim()==='Cancel')?.click()`);
    // Show whole function, in the topic.
    await js(`document.querySelector(${JSON.stringify(topic)}+' [data-show-definition]').click()`);
    await wait(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(topic)})).some(e=>e.textContent.includes('flush(): number {'))`, 500);
    assert.equal(
      await js(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(topic)})).filter(e=>/total \\+= \\d+;/.test(e.textContent)).length>=59`),
      true,
      'The whole method shows'
    );
    // Pinned inside the explanation document, under the file header.
    await js(`(()=>{const s=document.querySelector('.explanation-document');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(topic)})).find(e=>e.textContent.includes('total += 40;'));s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-200})()`);
    await wait(`!!document.querySelector(${JSON.stringify(topic)}+' .diff-gap[data-hunk-header][data-stuck]')`);
    const pinned = await steady<{ file: number; hunk: number; scroller: number }>(`(()=>{const g=document.querySelector(${JSON.stringify(topic)});
      return {scroller:Math.round(document.querySelector('.explanation-document').getBoundingClientRect().top),file:Math.round(g.querySelector('.changes-file-header').getBoundingClientRect().bottom),hunk:Math.round((b=>b.getBoundingClientRect().top+parseFloat(getComputedStyle(b).borderTopWidth))(g.querySelector('.diff-gap[data-stuck]')))}})()`);
    // The bar's own top, under its air (the top border that slides under the file header when it pins).
    assert.ok(Math.abs(pinned.hunk - pinned.file + 1) <= 1, `The hunk header pins right under the file header: ${JSON.stringify(pinned)}`);
    await capture('explanation-pinned', region('.explanation-document', 0, 260));
    // The same pinned crumbs in the topic, inside the explanation document's scroller (#417).
    const pinTopic = async () => {
      await js(`(()=>{const s=document.querySelector('.explanation-document');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(topic)})).find(e=>e.textContent.includes('total += 40;'));s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-200})()`);
      await wait(`!!document.querySelector(${JSON.stringify(topic)}+' .diff-gap[data-hunk-header][data-stuck][data-live=scope]')`);
    };
    await pinTopic();
    await checkJump('Topic', topic, 'Go to class StoreBridge', 'export class StoreBridge {', false, { between: 'private items = new Map', above: 'export const before29' });
    await capture('explanation-crumb-jump', region('.explanation-document', 0, 260));
    // With reduced motion, the band is still.
    await pinTopic();
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await checkJump('Topic', topic, 'Go to function flush', 'flush(): number {', true);
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    win.webContents.debugger.detach();
    await js('document.activeElement?.blur()');

    // ── Reading order: a topic that goes scope.ts, imports.ts, then back to scope.ts ──
    // The planner's hunk order is kept; each return to a file gets its own block with the same header.
    await js(`window.selectOption('[aria-label="Explanation section"]', '2')`);
    const ordered = '[data-explanation-section="2"] .review-file-group';
    const block = (n: number) => `document.querySelectorAll(${JSON.stringify(ordered)})[${n}]`;
    await wait(`(()=>{const g=[...document.querySelectorAll(${JSON.stringify(ordered)})];return g.length===3&&g.every(e=>e.querySelector('.changes-diff'))})()`, 500);
    type Block = { path: string; run: string; header: boolean; content: string; controls: string | null; hidden: boolean; viewed: boolean | null; lines: number; gaps: string };
    // Read once the blocks have stopped changing.
    const blocks = () =>
      steady<Block[]>(`[...document.querySelectorAll(${JSON.stringify(ordered)})].map(g=>{const content=g.querySelector(':scope > .review-file-content');const box=g.querySelector('.review-file-viewed input');
        return {path:g.dataset.filePath.replace(/^.*?src\\//,'src/'),run:g.dataset.fileRun,header:!!g.querySelector(':scope > .changes-file-header'),content:content.id,
          controls:g.querySelector('.review-file-expand')?.getAttribute('aria-controls')??null,hidden:content.hidden,viewed:box?box.checked:null,
          lines:window.deepAll('[data-line]',content).length,gaps:[...content.querySelectorAll('.diff-gap[data-gap]')].map(e=>e.dataset.gap+': '+e.getAttribute('aria-label')).join('|')}})`);
    const initial = await blocks();
    console.log('Reading-order blocks:', JSON.stringify(initial));
    assert.deepEqual(
      initial.map((b) => [b.path, b.run]),
      [
        ['src/scope.ts', '0'],
        ['src/imports.ts', '0'],
        ['src/scope.ts', '1'],
      ],
      'The blocks follow the reading order A, B, A'
    );
    assert.ok(initial.every((b) => b.header), 'Each block has the code-tier file header');
    assert.equal(new Set(initial.map((b) => b.content)).size, 3, 'Each block has its own content id');
    assert.deepEqual(
      initial.map((b) => b.controls),
      initial.map((b) => b.content),
      'Each header controls its own block'
    );
    assert.ok(initial.every((b) => !b.hidden && b.lines > 0), 'Every block starts open');
    // Collapsing one block of scope.ts leaves the other open.
    await js(`${block(0)}.querySelector('.review-file-expand').click()`);
    await wait(`${block(0)}.querySelector(':scope > .review-file-content').hidden`);
    assert.deepEqual((await blocks()).map((b) => b.hidden), [true, false, false], 'Collapse is per block');
    await js(`${block(0)}.querySelector('.review-file-expand').click()`);
    await wait(`!${block(0)}.querySelector(':scope > .review-file-content').hidden`);
    // Gaps reveal per block: opening a gap in the second scope.ts block does not touch the first.
    const beforeReveal = await blocks();
    assert.match(beforeReveal[2].gaps, /0: \d+ lines hidden/, `The second scope.ts block hides lines above its hunks: ${beforeReveal[2].gaps}`);
    await js(`(()=>{const b=[...${block(2)}.querySelectorAll('.diff-gap[data-gap="0"] button')].find(b=>/^Show/.test(b.getAttribute('aria-label')??b.textContent.trim()));if(!b)throw Error('No reveal in the second block');b.click()})()`);
    await wait(`window.deepAll('[data-line]',${block(2)}).length>${beforeReveal[2].lines}`, 500);
    const afterReveal = await blocks();
    assert.equal(afterReveal[0].lines, beforeReveal[0].lines, 'The first scope.ts block shows the same lines');
    assert.equal(afterReveal[0].gaps, beforeReveal[0].gaps, 'The first scope.ts block hides what it hid');
    assert.ok(afterReveal[2].lines > beforeReveal[2].lines, 'The second block revealed lines');
    assert.notEqual(afterReveal[2].gaps, beforeReveal[2].gaps, 'The second block’s gap changed');
    // Viewed is per file: marking scope.ts viewed in its second block closes both of its blocks, not imports.ts.
    if (initial[2].viewed !== null) {
      await js(`${block(2)}.querySelector('.review-file-viewed input').click()`);
      await wait(`${block(0)}.querySelector(':scope > .review-file-content').hidden&&${block(2)}.querySelector(':scope > .review-file-content').hidden`);
      const viewed = await blocks();
      assert.deepEqual(viewed.map((b) => [b.viewed, b.hidden]), [[true, true], [false, false], [true, true]], 'Viewed applies to both blocks of the file');
      await js(`${block(0)}.querySelector('.review-file-viewed input').click()`);
      await wait(`!${block(0)}.querySelector(':scope > .review-file-content').hidden&&!${block(2)}.querySelector(':scope > .review-file-content').hidden`);
      assert.deepEqual((await blocks()).map((b) => [b.viewed, b.hidden]), [[false, false], [false, false], [false, false]], 'Unmarking opens both again');
    } else assert.fail('The explanation offers the Viewed checkbox');
    // A gap over a change another block shows reveals nothing: it names the block and offers a jump there.
    await blocks();
    const elsewhere = await steady<{ block: number; target: string; label: string; reveals: string[] }[]>(`[0,2].flatMap(n=>[...document.querySelectorAll(${JSON.stringify(ordered)})[n].querySelectorAll('.diff-gap[data-elsewhere]')].map(g=>({block:n,target:g.dataset.elsewhere,label:g.getAttribute('aria-label'),
      reveals:[...g.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')??b.textContent.trim())})))`);
    console.log('Gaps over another block:', JSON.stringify(elsewhere));
    assert.ok(elsewhere.some((g) => g.block === 0 && g.target === '1'), 'The first scope.ts block’s gap over the second block’s change names it');
    assert.ok(elsewhere.some((g) => g.block === 2 && g.target === '0'), 'The second block’s gap over the first block’s change names it');
    for (const g of elsewhere) {
      assert.equal(g.label, 'Shown in another part of this topic');
      assert.ok(g.reveals.includes('Go to it'), 'The bar offers the jump');
    }
    // Revealing everything such a bar offers stops before the other block's change: the bar stays, and no changed line
    // of the second block shows in the first.
    const changesOf = (n: number) =>
      `window.deepAll('[data-line]',${block(n)}).filter(e=>/change-(addition|deletion)/.test(e.dataset.lineType??'')).map(e=>e.textContent)`;
    for (let i = 0; i < 20; i++) {
      const clicked = await js<boolean>(`(()=>{const b=[...${block(0)}.querySelectorAll('.diff-gap[data-elsewhere] button')].find(b=>/^Show (all|\\d+ lines?)|^Show$/.test(b.getAttribute('aria-label')??b.textContent.trim()));if(b)b.click();return !!b})()`);
      if (!clicked) break;
      await blocks();
    }
    assert.ok(await js<boolean>(`!!${block(0)}.querySelector('.diff-gap[data-elsewhere]')`), 'The bar over the other block’s change stays');
    const own = await js<string[]>(changesOf(0)),
      other = await js<string[]>(changesOf(2));
    assert.deepEqual(own.filter((text) => other.includes(text)), [], 'No change of the second block shows in the first');
    await js(`[...${block(0)}.querySelectorAll('.diff-gap[data-elsewhere="1"] button')].find(b=>b.textContent.trim()==='Go to it').click()`);
    // It lands on the change: the line is marked in the second block, in view.
    await wait(`(()=>{const s=document.querySelector('.explanation-document').getBoundingClientRect();const l=window.deepAll('[data-here]',${block(2)}).find(e=>e.matches('[data-line]'));if(!l)return false;const r=l.getBoundingClientRect();return r.top>=s.top&&r.bottom<=s.bottom})()`, 500);
    // A jump to a line in the second scope.ts block, collapsed first, opens that block and lands on the line.
    await js(`${block(2)}.querySelector('.review-file-expand').click()`);
    await wait(`${block(2)}.querySelector(':scope > .review-file-content').hidden`);
    await js(`document.querySelector('.explanation-document').scrollTop=0`);
    const jumpLine = await js<number>('window.parityJumpLine');
    await js(`[...document.querySelectorAll('[data-explanation-section="2"] .cursor-pointer')].find(e=>e.textContent.includes('Does the last change keep the total?')).click()`);
    await wait(`window.deepAll('[data-here]',${block(2)}).some(e=>e.dataset.lineNumber==='${jumpLine}')`, 500);
    assert.equal(await js(`${block(2)}.querySelector(':scope > .review-file-content').hidden`), false, 'The jump opened the block');
    assert.equal(await js<number>(`window.deepAll('[data-here]',${block(0)}).length`), 0, 'Nothing in the first block is marked');

    // ── Overlapping hunks listed apart share one block, and each line shows once ──
    await js(`window.selectOption('[aria-label="Explanation section"]', '3')`);
    const overlap = '[data-explanation-section="3"] .review-file-group';
    await wait(`(()=>{const g=[...document.querySelectorAll(${JSON.stringify(overlap)})];return g.length===2&&g.every(e=>window.deepAll('[data-line]',e).length>0)})()`, 500);
    const merged = await steady<{ paths: string[]; changes: string[] }>(`(()=>{const g=[...document.querySelectorAll(${JSON.stringify(overlap)})];
      return {paths:g.map(e=>e.dataset.filePath.replace(/^.*?src\\//,'src/')),changes:window.deepAll('[data-line]',g[0]).filter(e=>/change-(addition|deletion)/.test(e.dataset.lineType??'')).map(e=>e.dataset.lineType+':'+e.textContent)}})()`);
    console.log('Overlapping hunks:', JSON.stringify(merged));
    assert.deepEqual(merged.paths, ['src/scope.ts', 'src/imports.ts'], 'One block of scope.ts, then imports.ts');
    assert.ok(merged.changes.length > 0);
    assert.equal(new Set(merged.changes).size, merged.changes.length, 'Every changed line shows once');

    // ── Other parts of a file (#560): the header counts the section's own lines, and links jump to the other parts ──
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const firstScope = `document.querySelector('[data-explanation-section="1"] .review-file-group[data-file-run="0"]:is([data-file-path="src/scope.ts"],[data-file-path$="/src/scope.ts"])')`;
    await wait(`!!${firstScope}?.querySelector('.review-file-parts .review-file-part-link')`, 500);
    const parts = await js<{ sections: string; text: string; counts: string; label: string }>(`(()=>{const g=${firstScope};const p=g.querySelector('.review-file-parts');const c=g.querySelector('.changes-file-header .changes-file-counts');
      return {sections:p.dataset.otherParts,text:p.textContent,counts:c.textContent,label:c.getAttribute('aria-label')}})()`);
    console.log('Other parts:', JSON.stringify(parts));
    assert.match(parts.sections, /^2,3\b/, 'Sections 2 and 3 show other parts of scope.ts');
    assert.match(parts.text, /^Other parts of this file: sections 2, 3/);
    assert.match(parts.counts, /^\+\d+−\d+ here · file \+\d+−\d+$/, `The header counts the section's lines beside the file's: ${parts.counts}`);
    assert.match(parts.label, /in this section; \d+ added lines?, \d+ removed lines? in the whole file$/);
    // The link goes through the Explanation's section navigation and lands on section 3's block of the file.
    await js(`${firstScope}.querySelector('.review-file-part-link[data-section="3"]').click()`);
    await wait(`(()=>{const a=document.activeElement;const g=a?.closest('.review-file-group');const s=document.querySelector('.explanation-document').getBoundingClientRect();const r=g?.getBoundingClientRect();
      return a?.closest('[data-explanation-section]')?.dataset.explanationSection==='3'&&(g?.dataset.filePath??'').endsWith('src/scope.ts')&&!!r&&r.top<s.bottom&&r.bottom>s.top})()`, 500);
    await capture('explanation-reading-order', `(()=>{const r=document.querySelector('[data-explanation-section="2"] .explanation-section-code').getBoundingClientRect();return {x:Math.round(r.left),y:Math.max(0,Math.round(r.top)),width:Math.round(r.width),height:Math.round(Math.min(800,r.height))}})()`);

    // ── Focused sections (#563): slices render as ranges in Changes' renderer, with labelled gaps ──
    // Section 4 lists two slices of scope.ts's one whole-file hunk apart, around imports.ts: one block of scope.ts
    // shows the two changes, as Changes shows them, and the gap between them names the flush change (section 5) and
    // the migrate change (left out).
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    const focused = '[data-explanation-section="4"] .review-file-group';
    const focusedScope = `document.querySelector('${focused}:is([data-file-path="src/scope.ts"],[data-file-path$="/src/scope.ts"])')`;
    await wait(`(()=>{const g=${focusedScope};return !!g&&window.deepAll('[data-line]',g).length>0&&!!g.querySelector('.diff-gap[data-hidden-in] button[data-hidden-target]')})()`, 500);
    // Show scope settles once both sides parse: wait until every hunk header's lines are a hunk's lines in Changes.
    const changesRanges = JSON.stringify(changes.map((h) => h.range).filter(Boolean));
    await wait(`(()=>{const h=window.headers(${focusedScope}).filter(h=>h.range);return h.length===2&&h.every(x=>${changesRanges}.includes(x.range))})()`, 500);
    const ranged = await js<{
      paths: string[];
      rows: string[];
      headers: Header[];
      counts: string;
      gaps: { label: string; buttons: { kind: string; text: string; name: string; section: string | null; tab: number }[] }[];
    }>(`(()=>{const g=${focusedScope};
      return {paths:[...document.querySelectorAll(${JSON.stringify(focused)})].map(e=>e.dataset.filePath.replace(/^.*?src\\//,'src/')),
        rows:window.deepAll('[data-line]',g).map(e=>e.dataset.lineType+':'+e.dataset.line+':'+e.textContent),
        headers:window.headers(g),counts:g.querySelector('.changes-file-header .changes-file-counts')?.textContent??'',
        gaps:[...g.querySelectorAll('.diff-gap[data-hidden-in]')].map(e=>({label:e.getAttribute('aria-label'),
          buttons:[...e.querySelectorAll('button[data-hidden-target]')].map(b=>({kind:b.dataset.hiddenTarget,text:b.textContent,name:b.getAttribute('aria-label'),section:b.dataset.section??null,tab:b.tabIndex}))}))}})()`);
    console.log('Focused section:', JSON.stringify({ ...ranged, rows: ranged.rows.length }));
    assert.deepEqual(ranged.paths, ['src/scope.ts', 'src/imports.ts'], 'The slices of one hunk share one block');
    // Diff parity: the changed lines and their numbers are Changes' for the same changes, and no other change shows.
    const changed = (rows: string[]) => rows.filter((r) => /^change-/.test(r)).sort();
    const expected = changed(changesRows).filter((r) => r.includes('result.push(join') || r.includes('expect(resolvePaths'));
    assert.equal(expected.length, 4, `Changes shows both changes: ${JSON.stringify(changed(changesRows))}`);
    assert.deepEqual(changed(ranged.rows), expected, 'The section shows the same changed lines, with the same numbers, as Changes');
    assert.ok(!ranged.rows.some((r) => r.includes('total += 30 * 2') || r.includes('version + 120')), 'Changes of other sections stay hidden');
    // Every line the section shows within Changes' hunks is Changes' line, number and text.
    const spans = changes.flatMap((h) => {
      const m = h.range === undefined ? null : /L(\d+)(?:–(\d+))?/.exec(h.range);
      const end: string | undefined = m?.[2];
      return m ? [[Number(m[1]), Number(end ?? m[1])]] : [];
    });
    for (const row of ranged.rows) {
      const line = Number(row.split(':')[1]);
      if (row.startsWith('context') && spans.some(([a, b]) => line >= a && line <= b))
        assert.ok(changesRows.includes(row), `Changes shows the same line: ${row}`);
    }
    for (const header of ranged.headers.filter((h) => h.range)) {
      const twin = changes.find((other) => other.range === header.range);
      assert.ok(twin, `Changes shows a hunk with the same lines: ${header.range}`);
      assert.equal(header.counts, twin.counts, `The same counts: ${header.range}`);
    }
    // The header counts the section's own lines beside the file's.
    assert.match(ranged.counts, /^\+2−2 here · file \+4−4$/, `Header counts over the ranges: ${ranged.counts}`);
    // One labelled gap between the ranges: a button per place, keyboard reachable, and the gap is announced.
    assert.equal(ranged.gaps.length, 1, `One gap holds left-out changes: ${JSON.stringify(ranged.gaps)}`);
    const [gap] = ranged.gaps;
    assert.match(gap.label, /hidden: method flush: section 5; 2 lines left out$/, `The gap is announced: ${gap.label}`);
    assert.deepEqual(
      gap.buttons.map((b) => [b.kind, b.text, b.section]),
      [
        ['section', 'method flush: section 5 ↗', '5'],
        ['outside', '2 lines left out: open in Changes ↗', null],
      ]
    );
    assert.deepEqual(gap.buttons.map((b) => b.name), ['method flush: section 5: go to section 5', '2 lines left out: open in Changes']);
    assert.ok(gap.buttons.every((b) => b.tab >= 0), 'The gap buttons are keyboard reachable');
    // The section link jumps through the Explanation's section navigation, to section 5's block of scope.ts.
    await js(`${focusedScope}.querySelector('button[data-hidden-target="section"]').click()`);
    await wait(`(()=>{const a=document.activeElement;const g=a?.closest('.review-file-group');
      return a?.closest('[data-explanation-section]')?.dataset.explanationSection==='5'&&(g?.dataset.filePath??'').endsWith('src/scope.ts')})()`, 500);
    // Section 5's slice moved here unchanged: its block says where from.
    const moveNote = '[data-explanation-section="5"] .review-move-note';
    await wait(`!!document.querySelector(${JSON.stringify(moveNote)})`, 500);
    const move = await js<{ text: string; body: string }>(`(()=>{const n=document.querySelector(${JSON.stringify(moveNote)});return {text:n.textContent,body:n.dataset.moveBody}})()`);
    assert.match(move.text, /^Moved from (?:.*\/)?src\/legacy-scope\.ts·unchanged$/, `The move note: ${move.text}`);
    assert.equal(move.body, 'identical');
    // The end of the explanation lists the code no section shows, with a link into Changes.
    await wait("!!document.querySelector('.explanation-outside-code summary')");
    await js("document.querySelector('.explanation-outside-code summary').click()");
    await wait("!!document.querySelector('.explanation-outside-code li li button')");
    const [migrateOld, migrateNew] = await js<[number, number]>('window.parityRanges.migrate');
    const outsideEntry = await js<{ file: string; location: string; label: string; name: string }>(`(()=>{const b=document.querySelector('.explanation-outside-code li li button');
      return {file:b.closest('[data-file-path]').querySelector('.explanation-outside-file').textContent,location:b.querySelector('.explanation-left-out-location').textContent,label:b.querySelector('.explanation-left-out-reason').textContent,name:b.getAttribute('aria-label')}})()`);
    console.log('Code outside the explanation:', JSON.stringify(outsideEntry));
    assert.match(outsideEntry.file, /src\/scope\.ts$/);
    assert.equal(outsideEntry.location, `L${migrateNew - 1}–${migrateNew}`);
    assert.equal(outsideEntry.label, 'function migrate');
    assert.match(outsideEntry.name, /^Open function migrate at .*src\/scope\.ts:L\d+–\d+ in Changes$/);
    // The files list stays.
    assert.equal(await js("!!document.querySelector('.explanation-ending')"), true);
    // The left-out gap opens Changes at those lines, and the reader comes back to the Explanation.
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    await wait(`!!${focusedScope}?.querySelector('button[data-hidden-target="outside"]')`, 500);
    await js(`${focusedScope}.querySelector('button[data-hidden-target="outside"]').click()`);
    await wait(
      `(()=>{const s=document.querySelector('.commit-diff-stream')?.getBoundingClientRect();const row=document.querySelector('.commit-stream-row:is([data-file="src/scope.ts"],[data-file$="/src/scope.ts"])');
        return !!s&&!!row&&window.deepAll('[data-line]',row).some(e=>{const n=Number(e.dataset.line);const r=e.getBoundingClientRect();
          return (e.dataset.lineType==='change-deletion'?n===${migrateOld}:n===${migrateNew})&&r.height>0&&r.top>=s.top&&r.bottom<=s.bottom})})()`,
      500
    );
    assert.equal(await js("document.querySelector('.pr-overview-tabs [data-state=active]')?.textContent"), 'Changes');
    // ── Focused sections (#564): Changes marks which section explains each part of scope.ts ──
    // Changes still shows every line; each unit gets a slim note at its first changed line. The resolvePaths and test
    // slices are section 4's, flush is section 5's, and the migrate change is left out.
    const markerRow = '.commit-stream-row:is([data-file="src/scope.ts"],[data-file$="/src/scope.ts"])';
    await wait(`window.deepAll('[data-explained]',document.querySelector(${JSON.stringify(markerRow)})).length>=4`, 500);
    const markers = await js<{ kind: string; at: string; section: string | null; text: string; name: string | null; jump: string | null; tab: number | null }[]>(
      `window.deepAll('[data-explained]',document.querySelector(${JSON.stringify(markerRow)})).map(n=>{const b=n.querySelector('button[data-explained-jump]');
        return {kind:n.dataset.explained,at:n.dataset.explainedAt,section:n.dataset.section??null,text:n.textContent.replace(/\\s+/g,' ').trim(),name:n.getAttribute('aria-label'),jump:b?.getAttribute('aria-label')??null,tab:b?b.tabIndex:null}})`
    );
    console.log('Changes markers:', JSON.stringify(markers));
    const deletedAt = (text: string) => changesRows.find((r) => r.startsWith('change-deletion:') && r.includes(text))?.split(':')[1];
    const at = (text: string) => `old:${deletedAt(text)}`;
    const marker = (where: string) => markers.find((m) => m.at === where);
    assert.deepEqual(
      [at('result.push(join(root, name));'), at('total += 30;'), `old:${migrateOld}`, at("expect(resolvePaths('/r', ['a']))")].map((where) => {
        const m = marker(where);
        return m && [m.kind, m.section, m.text];
      }),
      [
        ['section', '4', 'Explained in section 4 ↗ · function resolvePaths'],
        ['section', '5', 'Explained in section 5 ↗ · method flush'],
        ['outside', null, 'Left out of the explanation · function migrate'],
        ['section', '4', "Explained in section 4 ↗ · describe('resolvePaths')"],
      ],
      'Each unit is marked with where it is explained'
    );
    assert.equal(marker(`old:${migrateOld}`)?.jump, null, 'Left-out code has no section to go to');
    assert.ok(markers.filter((m) => m.kind === 'section').every((m) => m.tab !== null && m.tab >= 0), 'The section links are keyboard reachable');
    assert.equal(marker(at('total += 30;'))?.jump, 'Explained in section 5: method flush: go to section 5');
    // Diff parity: a marker is a note between rows, never a line of the diff.
    assert.equal(
      await js<number>(`window.deepAll('[data-explained] [data-line]',document.querySelector(${JSON.stringify(markerRow)})).length`),
      0,
      'The markers add no diff lines'
    );
    // The flush marker opens section 5 at the flush change, through the Explanation's section navigation.
    await js(`window.deepAll('[data-explained] button[data-explained-jump]',document.querySelector(${JSON.stringify(markerRow)})).find(b=>b.closest('[data-explained]').dataset.section==='5').click()`);
    await wait(`(()=>{const a=document.activeElement;const g=a?.closest('.review-file-group');
      return document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='explanation'&&a?.closest('[data-explanation-section]')?.dataset.explanationSection==='5'&&(g?.dataset.filePath??'').endsWith('src/scope.ts')})()`, 500);
    await clickControl(win.webContents, 'explanation');
    await wait("!!document.querySelector('[aria-label=\"Explanation section\"]')", 500);

    // ── Viewed by parts (#564): scope.ts shows in five sections and has code left out ──
    // Section 4's checkbox marks only its part as seen: it reads as checked, the file stays unviewed, and every section's
    // checkbox says how many parts are seen. Unchecking the part takes it back.
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    const partBox = (section: number) =>
      `document.querySelector('[data-explanation-section="${section}"] .review-file-group:is([data-file-path="src/scope.ts"],[data-file-path$="/src/scope.ts"]) .review-file-viewed input')`;
    const partState = (section: number) =>
      js<{ checked: boolean; mixed: boolean; aria: string | null; parts: string | null; counts: number[] | null; rest: boolean; name: string | null }>(`(()=>{const i=${partBox(section)};const n=i.getAttribute('aria-label')??'';
        return {checked:i.checked,mixed:i.indeterminate,aria:i.getAttribute('aria-checked'),parts:i.closest('label').dataset.parts??null,
          counts:(n.match(/(\\d+) of (\\d+)/)??[]).slice(1).map(Number),rest:!!i.closest('.changes-file-actions').querySelector('button[data-open-outside]'),name:n}})()`);
    await wait(`!!${partBox(4)}`, 500);
    const unseen = await partState(4);
    console.log('Parts checkbox:', JSON.stringify(unseen));
    // The file has code no section shows: "rest in Changes" shows beside the box, to open it there.
    assert.deepEqual([unseen.checked, unseen.mixed, unseen.parts, unseen.counts, unseen.rest], [false, false, 'unseen', [0, 5], true]);
    assert.match(unseen.name ?? '', /src\/scope\.ts$/);
    await js(`${partBox(4)}.click()`);
    await wait(`${partBox(4)}.checked`, 500);
    const seenPart = await partState(4);
    // The box shows the section's own part: checked, not mixed, though the file isn't Viewed (its rest is in Changes).
    assert.deepEqual([seenPart.checked, seenPart.mixed, seenPart.aria, seenPart.parts], [true, false, null, 'seen'], 'The seen part is checked');
    assert.deepEqual([seenPart.counts, seenPart.rest], [[1, 5], true]);
    await js(`window.selectOption('[aria-label="Explanation section"]', '5')`);
    await wait(`!!${partBox(5)}`, 500);
    const otherPart = await partState(5);
    assert.deepEqual([otherPart.checked, otherPart.parts, otherPart.counts, otherPart.rest], [false, 'unseen', [1, 5], true], 'The file stays unviewed');
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    await wait(`!!${partBox(4)}`, 500);
    await js(`${partBox(4)}.click()`);
    await wait(`!${partBox(4)}.checked`, 500);
    assert.deepEqual((await partState(4)).counts, [0, 5]);
    // Section viewed marks the section's part of each of its files: scope.ts's part reads seen, and the file stays
    // unviewed (its other parts, and the code left out, are not seen). A file with one part is viewed, and the toolbar
    // counts it. Unchecking takes the section's parts back.
    const sectionBox = '[data-explanation-section="4"] .explanation-section-viewed';
    const viewedCount = "Number(document.querySelector('.explanation-file-progress').textContent.split('/')[0])";
    const viewedInSection = `new Set([...document.querySelectorAll('[data-explanation-section="4"] .review-file-viewed input')].filter(i=>i.checked&&i.closest('label').dataset.parts!=='seen').map(i=>i.closest('.review-file-group').dataset.filePath)).size`;
    const before = await js<{ count: number; files: number; state: string }>(
      `({count:${viewedCount},files:${viewedInSection},state:document.querySelector('${sectionBox}').dataset.state})`
    );
    assert.notEqual(before.state, 'all');
    await js(`document.querySelector('${sectionBox} input').click()`);
    await wait(`document.querySelector('${sectionBox}').dataset.state==='all'&&${partBox(4)}.checked`, 500);
    assert.equal((await partState(4)).parts, 'seen', 'scope.ts stays unviewed, its part seen');
    const marked = await js<{ count: number; files: number }>(`({count:${viewedCount},files:${viewedInSection}})`);
    assert.equal(marked.count - before.count, marked.files - before.files, 'The toolbar counts the files the section viewed');
    await js(`document.querySelector('${sectionBox} input').click()`);
    await wait(`document.querySelector('${sectionBox}').dataset.state==='none'&&!${partBox(4)}.checked&&${viewedCount}===${before.count - before.files}`, 500);
    assert.equal((await partState(4)).parts, 'unseen');
    // "rest in Changes" opens scope.ts in Changes at its left-out migrate change, and leaves the box as it was.
    await js(`${partBox(4)}.closest('.changes-file-actions').querySelector('button[data-open-outside]').click()`);
    await wait(
      `document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='changes'&&(()=>{const s=document.querySelector('.commit-diff-stream')?.getBoundingClientRect();const row=document.querySelector('.commit-stream-row:is([data-file="src/scope.ts"],[data-file$="/src/scope.ts"])');
        return !!s&&!!row&&window.deepAll('[data-line]',row).some(e=>{const n=Number(e.dataset.line);const r=e.getBoundingClientRect();
          return (e.dataset.lineType==='change-deletion'?n===${migrateOld}:n===${migrateNew})&&r.height>0&&r.top>=s.top&&r.bottom<=s.bottom})})()`,
      500
    );
    await clickControl(win.webContents, 'explanation');
    await wait("!!document.querySelector('[aria-label=\"Explanation section\"]')", 500);
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    await wait(`!!${partBox(4)}`, 500);
    assert.equal((await partState(4)).checked, false, 'Opening Changes does not check the box');

    // ── Viewed & next (lib/explanation-viewed-next.ts): a tick keeps the page still; Viewed & next only goes forward ──
    {
      const doc = "document.querySelector('.explanation-document')";
      const group = (section: number, file: string) =>
        `[...document.querySelectorAll('[data-explanation-section="${section}"] .review-file-group')].find(g=>g.dataset.filePath.endsWith('/${file}')&&g.dataset.fileRun==='0')`;
      const header = (section: number, file: string) => `${group(section, file)}.querySelector(':scope > .changes-file-header')`;
      const box = (section: number, file: string) => `${group(section, file)}.querySelector('.review-file-viewed input')`;
      const nextButton = (section: number, file: string) => `${group(section, file)}.querySelector('[data-viewed-next]')`;
      /** A header's top against the document's, in px. */
      const headerTop = (section: number, file: string) =>
        js<number>(`${header(section, file)}.getBoundingClientRect().top-${doc}.getBoundingClientRect().top`);
      const focusedIn = (section: number, file: string) => `${group(section, file)}.contains(document.activeElement)&&document.activeElement.matches('[data-viewed-next]')`;
      /** Its block's top is at the document's top, or the document is as far down as it goes. */
      const landed = (section: number, file: string) =>
        `(()=>{const d=${doc};const top=${group(section, file)}.getBoundingClientRect().top-d.getBoundingClientRect().top;return Math.abs(top)<=2||(d.scrollTop+d.clientHeight>=d.scrollHeight-2&&top>=0&&top<d.clientHeight)})()`;
      const dump = () =>
        js<string>(
          `JSON.stringify({scrollTop:${doc}.scrollTop,active:document.activeElement?.closest('.review-file-group')?.dataset.filePath+'@'+document.activeElement?.closest('[data-explanation-section]')?.dataset.explanationSection,blocks:[...document.querySelectorAll('[data-explanation-section] .review-file-group')].map(g=>[g.closest('[data-explanation-section]').dataset.explanationSection,g.dataset.filePath.split('/').pop(),g.dataset.fileRun,g.querySelector('.review-file-viewed input')?.checked,Math.round(g.getBoundingClientRect().top-${doc}.getBoundingClientRect().top)])})`
        );
      const waitState = (expression: string) =>
        wait(expression, 500).catch(async (error: unknown) => {
          throw Error(`${error instanceof Error ? error.message : String(error)}\nState: ${await dump()}`);
        });
      const press = (key: string, shiftKey = false) =>
        js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},shiftKey:${shiftKey},bubbles:true,cancelable:true}))`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await waitState(`!!${group(4, 'scope.ts')}&&!!${group(4, 'imports.ts')}&&!${box(4, 'scope.ts')}.checked&&!${box(4, 'imports.ts')}.checked`);

      // Ticking Viewed never moves the page: read part way down scope.ts's block, its header pinned at the top, the
      // block folds and the header stays where it was.
      await js(`(()=>{const d=${doc};const g=${group(4, 'scope.ts')};d.scrollTop+=g.getBoundingClientRect().top-d.getBoundingClientRect().top+Math.min(200,g.offsetHeight/2)})()`);
      await waitState(`${group(4, 'scope.ts')}.getBoundingClientRect().top<${doc}.getBoundingClientRect().top-40`);
      const pinned = await headerTop(4, 'scope.ts');
      await js(`${box(4, 'scope.ts')}.click()`);
      await waitState(`${box(4, 'scope.ts')}.checked&&${group(4, 'scope.ts')}.querySelector(':scope > .review-file-content').hidden`);
      assert.ok(Math.abs((await headerTop(4, 'scope.ts')) - pinned) <= 2, `Ticking Viewed keeps the header in place: ${pinned} → ${await headerTop(4, 'scope.ts')}`);
      await js(`${box(4, 'scope.ts')}.click()`);
      await waitState(`!${box(4, 'scope.ts')}.checked&&!${group(4, 'scope.ts')}.querySelector(':scope > .review-file-content').hidden`);
      assert.ok(Math.abs((await headerTop(4, 'scope.ts')) - pinned) <= 2, `Unticking keeps it in place too: ${pinned} → ${await headerTop(4, 'scope.ts')}`);

      // Viewed & next marks section 4's part of scope.ts seen, and goes on to the next unread block, imports.ts, below.
      await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await js(`(()=>{const b=${nextButton(4, 'scope.ts')};b.focus();b.click()})()`);
      await waitState(`${box(4, 'scope.ts')}.checked&&${focusedIn(4, 'imports.ts')}`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await waitState(landed(4, 'imports.ts'));
      // V does the same from there: imports.ts viewed, on to section 5's part of scope.ts.
      await press('v');
      await waitState(`${box(4, 'imports.ts')}.checked&&${focusedIn(5, 'scope.ts')}`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await waitState(landed(5, 'scope.ts'));
      // The last unread block: nothing after it, so it stays. It does not go back up: the block says how many earlier
      // parts are unread, and Go to first goes there only when chosen.
      const lastTop = await headerTop(5, 'scope.ts');
      const lastScroll = await js<number>(`${doc}.scrollTop`);
      const lastHeight = await js<number>(`${doc}.scrollHeight`);
      await press('v');
      await waitState(`${box(5, 'scope.ts')}.checked&&!!${group(5, 'scope.ts')}.querySelector('.viewed-end-notice [data-go-first]')`);
      await waitSettled(win.webContents, 'explanation-navigation');
      assert.ok(Number(await js(`${group(5, 'scope.ts')}.querySelector('.viewed-end-notice').dataset.earlier`)) > 0, 'Earlier parts are unread');
      // The block folds at the document's end, so the document is shorter and can scroll back only by what it lost:
      // the header stays, or comes down by no more than that, and stays in view.
      const end = await js<{ top: number; scrollTop: number; height: number; view: number }>(
        `({top:${header(5, 'scope.ts')}.getBoundingClientRect().top-${doc}.getBoundingClientRect().top,scrollTop:${doc}.scrollTop,height:${doc}.scrollHeight,view:${doc}.clientHeight})`
      );
      const lost = Math.max(0, lastHeight - end.height);
      assert.ok(end.top >= lastTop - 2 && end.top <= lastTop + lost + 2 && end.top < end.view, `At the end, the block stays where it was: ${lastTop} → ${end.top} (${lost}px shorter) ${await dump()}`);
      assert.ok(end.scrollTop >= lastScroll - lost - 2, `At the end, the page does not move up: ${lastScroll} → ${end.scrollTop}`);
      assert.equal(await js(focusedIn(5, 'scope.ts')), true, 'Focus stays on the block');
      // Go to first: the first unread block, in an earlier section.
      await js(`${group(5, 'scope.ts')}.querySelector('.viewed-end-notice [data-go-first]').click()`);
      await waitState(`!document.querySelector('.viewed-end-notice')&&Number(document.activeElement?.closest('[data-explanation-section]')?.dataset.explanationSection)<5&&document.activeElement.matches('[data-viewed-next]')`);
      await waitSettled(win.webContents, 'explanation-navigation');
      // Shift+V takes each back, newest first, and returns to its block.
      await press('V', true);
      await waitState(`!${box(5, 'scope.ts')}.checked`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await press('V', true);
      await waitState(`!${box(4, 'imports.ts')}.checked`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await press('V', true);
      await waitState(`!${box(4, 'scope.ts')}.checked`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await js('document.activeElement?.blur()');
    }

    // ── Reduce noise: the overview lists the hunk left out as noise, and its entry opens Changes at its lines ──
    await js(`window.selectOption('[aria-label="Explanation section"]', '0')`);
    await wait("!!document.querySelector('.explanation-introduction .explanation-left-out summary')");
    assert.equal(await js("document.querySelector('.explanation-left-out summary').textContent.trim()"), '1 change left out as noise');
    await js("document.querySelector('.explanation-left-out summary').click()");
    await wait("!!document.querySelector('.explanation-left-out li button')");
    const leftOut = await js<{ location: string; reason: string }>(
      "(()=>{const b=document.querySelector('.explanation-left-out li button');return {location:b.querySelector('.explanation-left-out-location').textContent,reason:b.querySelector('.explanation-left-out-reason').textContent}})()"
    );
    const range = /src\/scope\.ts:(\d+)(?:-(\d+))?$/.exec(leftOut.location);
    assert.ok(range, `The entry names the file and its lines: ${leftOut.location}`);
    assert.equal(leftOut.reason, 'import only');
    const first = Number(range[1]);
    const last = range[2] ? Number(range[2]) : first;
    await js("document.querySelector('.explanation-left-out li button').click()");
    // Changes opens the PR's file (a stack member's, here) and scrolls its left-out lines into view.
    const leftOutRow = '.commit-stream-row:is([data-file="src/scope.ts"],[data-file$="/src/scope.ts"])';
    await wait(
      `(()=>{const s=document.querySelector('.commit-diff-stream')?.getBoundingClientRect();const row=document.querySelector(${JSON.stringify(leftOutRow)});
        return !!s&&!!row&&window.deepAll('[data-line]',row).some(e=>{const n=Number(e.dataset.line);const r=e.getBoundingClientRect();
          return n>=${first}&&n<=${last}&&e.dataset.lineType!=='change-deletion'&&r.height>0&&r.top>=s.top&&r.bottom<=s.bottom})})()`,
      500
    );
    assert.equal(await js("document.querySelector('.pr-overview-tabs [data-state=active]')?.textContent"), 'Changes');

    // ── The Conflicts view (#445 items 8 and 11): the same file with a conflict in flush(), in Changes' diff ──
    // Its diff is ChangesDiff under DiffFileHeader through useDiffFileModel, with no diff chrome of its own: the hunk
    // header is built of the same parts, reaches the method, takes the same palette, shows the method whole and pins
    // under the file header, as in Changes and the topic.
    await js(`(()=>{
      const s=${JSON.stringify(parityConflict())};
      window.paritySession=s;
      window.electronAPI.conflictResolution=async req=>{
        if(req.kind==='open')return {session:structuredClone(s)};
        if(req.kind==='save'){const f=s.files.find(f=>f.path===req.path);f.result=req.contents;f.resolved=req.resolved;}
        s.version++;return {session:structuredClone(s)};
      };
      window.dispatchEvent(new CustomEvent('gnosis-resolve-conflicts',{detail:s.url}));
    })()`);
    // Open the same full diff a reviewer reaches from the default result and branch excerpts.
    await wait("!!document.querySelector('.conflict-results .changes-file-header [data-conflict-layout=result]')");
    await js("document.querySelector('[data-conflict-layout=result]').click()");
    const conflictDiff = '.conflict-workspace .conflict-compare-diff[data-compare=pr]';
    await wait(`!!document.querySelector(${JSON.stringify(conflictDiff)})&&window.headers(document.querySelector(${JSON.stringify(conflictDiff)})).filter(h=>h.crumbs).length>=1`, 500);
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(conflictDiff)}+' .changes-file-header')`), true, 'The Conflicts view uses the code-tier file header');
    assert.equal(
      await js("document.querySelectorAll('.conflict-workspace :is(.conflict-result-diff,.conflict-diff-columns,.conflict-modes,.review-context-hunk,.diff-context-gap)').length"),
      0,
      'No Conflicts-only diff chrome, and no Review result or Edit result mode'
    );
    const conflictHeaders = await steady<Header[]>(`window.headers(document.querySelector(${JSON.stringify(conflictDiff)}))`);
    console.log('Conflicts headers:', JSON.stringify(conflictHeaders));
    const flushHeader = conflictHeaders.find((h) => /StoreBridge › .*flush/.test(h.crumbs));
    assert.ok(flushHeader, `The conflict's hunk header reaches the method: ${JSON.stringify(conflictHeaders)}`);
    const changesTwin = changes.find((h) => h.crumbs === flushHeader.crumbs);
    assert.ok(changesTwin, `Changes shows the same breadcrumb: ${flushHeader.crumbs}`);
    assert.deepEqual(flushHeader.parts, changesTwin.parts, 'The hunk header is built of the same parts as in Changes');
    assert.equal(flushHeader.show, changesTwin.show, 'The same definition action');
    assert.deepEqual(await js<Palette>(`window.palette(document.querySelector(${JSON.stringify(conflictDiff)}))`), changesPalette, 'The Conflicts view takes Changes’ code-tier palette');
    // The conflict's card sits under its lines, inside the diff, with Edit (#445 item 11).
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(conflictDiff)}+' .conflict-diff-cards .conflict-block[data-state=open] [data-conflict-edit]')`), true);
    await capture('conflicts-unpinned', region('.conflict-scroll', 0, 420));
    // Show whole function, then the hunk header pins under the file header while the view scrolls.
    await js(`document.querySelector(${JSON.stringify(conflictDiff)}+' [data-show-definition]').click()`);
    await wait(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(conflictDiff)})).some(e=>e.textContent.includes('flush(): number {'))`, 500);
    assert.ok(
      await js<boolean>(`window.deepAll('[data-line]',document.querySelector(${JSON.stringify(conflictDiff)})).filter(e=>/total \\+= \\d+;/.test(e.textContent)).length>=59`),
      'The whole method shows'
    );
    await js(`(()=>{const s=document.querySelector('.conflict-scroll');const l=window.deepAll('[data-line]',document.querySelector(${JSON.stringify(conflictDiff)})).find(e=>e.textContent.includes('total += 40;'));s.scrollTop+=l.getBoundingClientRect().top-s.getBoundingClientRect().top-200})()`);
    try {
      await wait(`!!document.querySelector(${JSON.stringify(conflictDiff)}+' .diff-gap[data-hunk-header][data-stuck]')`);
    } catch (error) {
      const state = await js<string>(`(()=>{const s=document.querySelector('.conflict-scroll');const g=document.querySelector(${JSON.stringify(conflictDiff)});const f=g.querySelector('.changes-file-header').getBoundingClientRect();const h=g.querySelector('.diff-gap[data-hunk-header]')?.getBoundingClientRect();
        return JSON.stringify({top:s.scrollTop,height:s.scrollHeight,client:s.clientHeight,scroller:s.getBoundingClientRect().top,file:[f.top,f.bottom],hunk:h&&[h.top,h.bottom],headers:g.querySelectorAll('.diff-gap[data-hunk-header]').length,pos:getComputedStyle(g.querySelector('.changes-file-header')).position})})()`);
      throw new Error(`Not pinned: ${state}`, { cause: error });
    }
    const conflictPinned = await steady<{ file: number; hunk: number }>(`(()=>{const g=document.querySelector(${JSON.stringify(conflictDiff)});
      return {file:Math.round(g.querySelector('.changes-file-header').getBoundingClientRect().bottom),hunk:Math.round((b=>b.getBoundingClientRect().top+parseFloat(getComputedStyle(b).borderTopWidth))(g.querySelector('.diff-gap[data-stuck]')))}})()`);
    assert.ok(Math.abs(conflictPinned.hunk - conflictPinned.file + 1) <= 1, `The hunk header pins right under the file header: ${JSON.stringify(conflictPinned)}`);
    await capture('conflicts-pinned', region('.conflict-scroll', 0, 260));
    await js("[...document.querySelectorAll('.conflict-heading button')].find(b=>b.textContent.trim()==='Close').click()");
    await wait("!document.querySelector('.conflict-workspace')");

    // ── Section symbols: the line under a section's prose lists its outlines' symbols, modified first ──
    // `?explanation-symbols` adds an added file of many definitions and a deleted file to the first topic.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&explanation-parity&explanation-symbols`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const symbolLine = '[data-explanation-section="1"] .section-symbols';
    // Every block of the section has its outline: no file is left unread.
    await wait(`!!document.querySelector(${JSON.stringify(symbolLine)})&&!document.querySelector(${JSON.stringify(symbolLine)}+' .section-symbols-unread')`, 500);
    const names = await steady<string[]>(`[...document.querySelectorAll(${JSON.stringify(symbolLine)}+' .section-symbol-go')].map(b=>b.textContent)`);
    assert.deepEqual(
      names,
      ['resolvePaths', 'StoreBridge.flush', 'CommandBus', 'createBus', 'drainQueue', 'retryCommand'],
      'Modified symbols first, then added, folded after six'
    );
    assert.equal(await js(`document.querySelector(${JSON.stringify(symbolLine)}+' .section-symbols-more').textContent`), '+7 more');
    await js(`document.querySelector(${JSON.stringify(symbolLine)}+' .section-symbols-more').click()`);
    await wait(`[...document.querySelectorAll(${JSON.stringify(symbolLine)}+' .section-symbol-go')].some(b=>b.textContent==='runDirect')`);
    // A removed symbol lands on its old line, in the deleted file's block.
    await js(`[...document.querySelectorAll(${JSON.stringify(symbolLine)}+' .section-symbol-go')].find(b=>b.textContent==='runDirect').click()`);
    await wait(
      `window.deepAll('[data-line][data-here]',document.querySelector('[data-explanation-section="1"] .review-file-group[data-file-path$="/src/legacy-dispatch.ts"]')??document.createElement('div')).some(e=>e.textContent.includes('export function runDirect'))`,
      500
    );
    // ── Symbol notes (lib/symbol-notes.ts): a short note right above each changed symbol, alike in both surfaces ──
    // `?symbol-notes` saves a note on resolvePaths and a skipped flush method. Section 1 shows both functions' changes:
    // resolvePaths has its note above its code, flush has none. Inline explanations hides and shows them; Changes shows
    // the same note in the same place.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&explanation-parity&symbol-notes`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];
      // Each symbol note in root: its name, text and where it sits against the lines of resolvePaths.
      window.symbolNotes=root=>window.deepAll('.diff-symbol-note',root).map(n=>{const r=n.getBoundingClientRect();
        const line=t=>window.deepAll('[data-line]',root).find(e=>e.textContent.includes(t)&&e.dataset.lineType!=='change-deletion'&&e.getBoundingClientRect().height>0)?.getBoundingClientRect();
        const changed=line('name.trim()');const signature=line('export function resolvePaths(');
        return {name:n.getAttribute('aria-label'),text:n.textContent.replace(/\\s+/g,' ').trim(),height:Math.round(r.height),
          aboveChange:!!changed&&r.bottom<=changed.top+1,aboveSignature:!signature||r.bottom<=signature.top+1}});
      void 0`);
    // On a timeout, what the diff holds: CI-only failures need the state, not a guess (#635).
    const notesDump = (root: string) => async (error: unknown) => {
      console.log('Symbol notes state:', JSON.stringify(await js(`({notes:window.symbolNotes(document.querySelector(${JSON.stringify(root)})??document.body),rows:window.deepAll('[data-line]',document.querySelector(${JSON.stringify(root)})??document.body).length,toggle:document.querySelector('.inline-explanations-toggle input')?.checked??null})`)));
      throw error;
    };
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const noteTopic = '[data-explanation-section="1"] .review-file-group';
    const topicNotes = `window.symbolNotes(document.querySelector(${JSON.stringify(noteTopic)}))`;
    await wait(`${topicNotes}.some(n=>n.name==='Note on resolvePaths'&&n.height>0)`, 500).catch(notesDump(noteTopic));
    const explanationNotes = await steady<{ name: string; text: string; aboveChange: boolean; aboveSignature: boolean }[]>(topicNotes);
    console.log('Explanation symbol notes:', JSON.stringify(explanationNotes));
    assert.deepEqual(explanationNotes.map((n) => n.name), ['Note on resolvePaths'], 'A skipped symbol has no note');
    const [explanationNote] = explanationNotes;
    assert.equal(explanationNote.text, 'Joins each name onto root and returns the paths sorted.Changed: Trims each name before joining it.');
    assert.ok(explanationNote.aboveChange && explanationNote.aboveSignature, 'The note sits above resolvePaths, before its code');
    assert.equal(await js(`window.deepAll('.diff-symbol-note [data-line]',document.querySelector(${JSON.stringify(noteTopic)})).length`), 0, 'A note adds no diff lines');
    // An explanation saved before symbol notes keeps its line notes: this one still shows below its line.
    await wait(`[...document.querySelectorAll(${JSON.stringify(noteTopic)}+' .inline-code-explanation')].some(e=>e.textContent.includes('Doubling only the 30th step'))`);
    await js(`(()=>{const s=document.querySelector('.explanation-document');const n=window.deepAll('.diff-symbol-note',document.querySelector(${JSON.stringify(noteTopic)}))[0];s.scrollTop+=n.getBoundingClientRect().top-s.getBoundingClientRect().top-120})()`);
    await capture('explanation-symbol-note', region('.explanation-document', 0, 360));
    // A note is only its text: no icon, no name, no collapse toggle.
    assert.equal(await js(`window.deepAll('.diff-symbol-note [aria-expanded]',document.querySelector(${JSON.stringify(noteTopic)})).length`), 0, 'A note has no collapse toggle');
    // Inline explanations hides every note, and shows them again.
    await js("document.querySelector('.inline-explanations-toggle input').click()");
    await wait(`${topicNotes}.length===0&&!document.querySelector(${JSON.stringify(noteTopic)}+' .inline-code-explanation')`).catch(notesDump(noteTopic));
    assert.equal(await js('window.electronAPI.loadPreferences().then(p => p.showInlineExplanations)'), false);
    await js("document.querySelector('.inline-explanations-toggle input').click()");
    await wait(`${topicNotes}.length===1`).catch(notesDump(noteTopic));
    // Changes: the stack's scope.ts, opened from section 4's gap over the code outside the explanation.
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    const outsideButton = `document.querySelector('[data-explanation-section="4"] button[data-hidden-target="outside"]')`;
    await wait(`!!${outsideButton}`, 500);
    await js(`${outsideButton}.click()`);
    await wait("document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='changes'", 500);
    const noteRow = '.commit-stream-row:is([data-file="src/scope.ts"],[data-file$="/src/scope.ts"])';
    const changesNotes = `window.symbolNotes(document.querySelector(${JSON.stringify(noteRow)}))`;
    await wait(`!!document.querySelector(${JSON.stringify(noteRow)})&&${changesNotes}.some(n=>n.name==='Note on resolvePaths')`, 500).catch(notesDump(noteRow));
    const changesNoteList = await steady<{ name: string; text: string; aboveChange: boolean; aboveSignature: boolean }[]>(changesNotes);
    console.log('Changes symbol notes:', JSON.stringify(changesNoteList));
    assert.deepEqual(changesNoteList.map((n) => n.name), ['Note on resolvePaths'], 'Changes skips the same symbol');
    assert.equal(changesNoteList[0].text, explanationNote.text, 'Changes shows the same note');
    assert.ok(changesNoteList[0].aboveChange && changesNoteList[0].aboveSignature, 'Changes places it above resolvePaths too');
    await js("document.querySelector('.explanation-document')?.scrollTo(0,0)");

    // ── Since you viewed (lib/since-viewed.ts), as Changes shows it (tests/pr-changes-browser.ts) ──
    // scope.ts was viewed at an earlier push, registered before the explanation registers the one it shows: its topic
    // marks the line changed since, notes the line removed since, and its header's label goes to the first of them.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&explanation-parity`);
    await waitForWorkbenchQueue(win.webContents);
    await js(`window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0`);
    const sinceLine = await js<number>(`(async()=>{const queue=await window.electronAPI.workbenchQueue();
      const urls=queue.items.flatMap(i=>i.subject.members.map(m=>m.url));
      return (await import('/tests/fixtures/since-viewed.ts')).installSinceViewedTopic([...new Set(urls)])})()`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const sinceTopic = '[data-explanation-section="1"] .review-file-group';
    const sinceRows = `window.deepAll('[data-line][data-since-line]',document.querySelector(${JSON.stringify(sinceTopic)})).map(e=>Number(e.dataset.line))`;
    await wait(`${sinceRows}.length>0`, 500);
    assert.deepEqual(await js(sinceRows), [sinceLine], 'The topic marks the line changed since the viewed revision');
    assert.equal(
      await js(`window.deepAll('[data-line][data-since-line]',document.querySelector(${JSON.stringify(sinceTopic)}))[0].getAttribute('aria-description')`),
      'Changed since you viewed.'
    );
    await wait(`document.querySelector(${JSON.stringify(sinceTopic)}+' [data-since-removed]')?.textContent==='1 line removed since you viewed'`);
    await js("document.querySelector('.explanation-document').scrollTop=0");
    await js(`document.querySelector(${JSON.stringify(sinceTopic)}+' button.diff-gap-since').click()`);
    await waitSettled(win.webContents, 'changes-jump');
    assert.equal(
      await js<boolean>(`(()=>{const row=window.deepAll('[data-line="${sinceLine}"][data-since-line]',document.querySelector(${JSON.stringify(sinceTopic)}))[0];
        const s=document.querySelector('.explanation-document').getBoundingClientRect();const r=row.getBoundingClientRect();return r.top>=s.top&&r.bottom<=s.top+s.height/2})()`),
      true,
      'The topic’s Changed since you viewed goes to the changed line'
    );
    await capture('explanation-since-viewed', region('.explanation-document', 0, 460));

    // ── Defined terms (lib/explanation-terms.ts): a dotted term opens its definition on focus, hover or click ──
    // `?explanation-studio` marks two defined terms in the first topic and one undefined term, which reads as text.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&explanation-parity&explanation-studio`);
    await waitForWorkbenchQueue(win.webContents);
    // A new page counts its own inputs.
    await js(`window.__inputs=0;for(const type of ['pointerup','keyup'])addEventListener(type,()=>window.__inputs++,true)`);
    sent = 0;
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const prose = '[data-explanation-section="1"] .slide-prose';
    await wait(`document.querySelectorAll(${JSON.stringify(prose + ' .explanation-term')}).length===2`);
    const termText = await js<{ text: string; terms: string[] }>(`({text:document.querySelector(${JSON.stringify(prose)}).textContent,
      terms:[...document.querySelectorAll(${JSON.stringify(prose + ' .explanation-term')})].map(b=>b.dataset.term+':'+b.textContent)})`);
    assert.deepEqual(termText.terms, ['path-name:name', 'flush-total:Flush total']);
    assert.match(termText.text, /A missing term the explanation does not define/, 'An undefined term reads as plain text');
    assert.doesNotMatch(termText.text, /\[\[|\]\]/, 'No marker shows');
    const press = async (key: string, shift = false) => {
      sent++;
      const modifiers: ('shift')[] = shift ? ['shift'] : [];
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
      if (key === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
      await handled();
    };
    // On a timeout, where focus is, which definitions are open, and Base UI's focus guards: CI-only failures need the state.
    const focusDump = async (error: unknown) => {
      console.log('Term focus state:', JSON.stringify(await js(`(()=>{const a=document.activeElement;return {active:a?a.tagName+'.'+a.className+(a.dataset?.term?'['+a.dataset.term+']':''):null,
        open:[...document.querySelectorAll('.explanation-term-popup')].map(p=>p.dataset.term),
        expanded:[...document.querySelectorAll('.explanation-term')].map(t=>t.dataset.term+':'+t.getAttribute('aria-expanded')),
        guards:[...document.querySelectorAll('[data-base-ui-focus-guard]')].map(g=>g.tagName+':'+g.getAttribute('tabindex'))}})()`)));
      throw error;
    };
    const term = `${prose} .explanation-term[data-term="path-name"]`;
    const popup = '.explanation-term-popup[data-term="path-name"]';
    // Tab from the section's title reaches the term, and keyboard focus shows its definition.
    await js(`(()=>{const h=document.querySelector('[data-explanation-section="1"] h2');h.tabIndex=-1;h.focus()})()`);
    await press('Tab');
    await wait(`document.activeElement===document.querySelector(${JSON.stringify(term)})`);
    await wait(`!!document.querySelector(${JSON.stringify(popup)})`);
    const aria = await js<{ expanded: string | null; popup: string | null; controls: boolean; role: string | null; name: string }>(`(()=>{const t=document.querySelector(${JSON.stringify(term)});const p=document.querySelector(${JSON.stringify(popup)});
      return {expanded:t.getAttribute('aria-expanded'),popup:t.getAttribute('aria-haspopup'),controls:t.getAttribute('aria-controls')===p.id,role:p.getAttribute('role'),
        name:document.getElementById(p.getAttribute('aria-labelledby'))?.textContent??''}})()`);
    assert.deepEqual(aria, { expanded: 'true', popup: 'dialog', controls: true, role: 'dialog', name: 'Path name' }, 'The term names its definition dialog');
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(popup)}).textContent`), /One segment that resolvePaths joins/);
    // Escape closes it and keeps focus on the term.
    await press('Escape');
    await wait(`!document.querySelector(${JSON.stringify(popup)})&&document.activeElement===document.querySelector(${JSON.stringify(term)})`);
    assert.equal(await js(`document.querySelector(${JSON.stringify(term)}).getAttribute('aria-expanded')`), 'false');
    // Tab from an open term moves into its definition, and Tab on from there closes it at the next term.
    await press('Enter');
    await wait(`!!document.querySelector(${JSON.stringify(popup)})`);
    await press('Tab');
    await wait(`!!document.activeElement?.closest(${JSON.stringify(popup)})`).catch(focusDump);
    assert.equal(await js(`document.activeElement.matches('.explanation-term-close')`), true, 'Tab lands on the definition, not the page');
    await press('Tab');
    await wait(`!document.querySelector(${JSON.stringify(popup)})&&document.activeElement?.dataset.term==='flush-total'`);
    await press('Escape');
    await wait(`!document.querySelector('.explanation-term-popup')`);
    await js(`document.querySelector(${JSON.stringify(term)}).focus()`);
    await press('Escape');
    await wait(`!document.querySelector('.explanation-term-popup')&&document.activeElement===document.querySelector(${JSON.stringify(term)})`);
    // Enter opens it again; the down arrow moves into it; Close returns focus to the term.
    await press('Enter');
    await wait(`!!document.querySelector(${JSON.stringify(popup)})`);
    // Electron names the key Down (an accelerator name); "ArrowDown" sends no key at all.
    await press('Down');
    await wait(`document.activeElement?.matches(${JSON.stringify(popup + ' .explanation-term-close')})`).catch(focusDump);
    await press('Enter');
    await wait(`!document.querySelector(${JSON.stringify(popup)})&&document.activeElement===document.querySelector(${JSON.stringify(term)})`);
    // A term defined in another section links there.
    await js(`document.querySelector(${JSON.stringify(prose + ' .explanation-term[data-term="flush-total"]')}).click()`);
    const termSection = '.explanation-term-popup[data-term="flush-total"] .explanation-term-section';
    await wait(`!!document.querySelector(${JSON.stringify(termSection)})`);
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(termSection)}).textContent`), /^Defined in section 2: /);
    await js(`document.querySelector(${JSON.stringify(termSection)}).click()`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(`document.querySelector('[aria-label="Explanation section"]').getAttribute('title')===${JSON.stringify('Read the flush, then its import, then the paths')}`);
    // Section 2 ends with the cross-check's mark: a label and what the code shows.
    await wait(`document.querySelector('[data-explanation-section="2"] .narrative-check')?.textContent==='Unconfirmed The import does not change the flush order.'`);
    // An explanation saved before shapes (lib/explanation-shape.ts) reads as General and shows no shape line.
    assert.equal(await js(`document.querySelectorAll('[data-explanation-shape]').length`), 0, 'No shape line before shapes');
    // The overview's foot says what the explanation explains and how it was made, from saved data only.
    assert.match(
      await js<string>(`document.querySelector('.explanation-introduction .explanation-provenance')?.textContent??''`),
      /^Explains head 1f3a9c2 against base 9e8d7c6 · Opus 5\.5 · .*2026/
    );
    // The overview's glossary lists both terms by name.
    assert.deepEqual(
      await js(`[...document.querySelectorAll('.explanation-introduction .explanation-glossary dt')].map(e=>e.textContent)`),
      ['Flush total', 'Path name']
    );

    // ── Details (Slide.details): collapsed under the prose; opened, an excerpt renders through the shared diff ──
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    const detailsBox = '[data-explanation-section="1"] .explanation-details';
    await wait(`!!document.querySelector(${JSON.stringify(detailsBox)})`);
    assert.deepEqual(
      await js(`(()=>{const d=document.querySelector(${JSON.stringify(detailsBox)});return {open:d.open,summary:d.querySelector('summary').textContent,body:!!d.querySelector('.slide-prose')}})()`),
      { open: false, summary: 'More detail', body: false },
      'Details start collapsed, with nothing rendered inside'
    );
    await js(`(()=>{const s=document.querySelector(${JSON.stringify(detailsBox + ' > summary')});s.scrollIntoView({block:'center'});s.click()})()`);
    const detailRows = `[...document.querySelectorAll(${JSON.stringify(detailsBox + ' .explanation-excerpt')})].map(e=>[...(e.querySelector('diffs-container')?.shadowRoot?.querySelectorAll('[data-code] [data-line]')??[])].map(l=>l.textContent.trim()))`;
    await wait(`document.querySelector(${JSON.stringify(detailsBox)}).open&&(${detailRows}).length===1&&(${detailRows})[0].length>0`);
    assert.ok((await js<string[][]>(detailRows))[0].some((row) => row.includes('total += 30 * 2;')), 'The excerpt shows the PR line');
    assert.equal(await js(`document.querySelectorAll(${JSON.stringify(detailsBox + ' .explanation-excerpt .changes-file-header')}).length`), 1, 'Through the shared file header');
    assert.match(await js<string>(`document.querySelector(${JSON.stringify(detailsBox)}).textContent`), /Only the 30th step doubles; the Flush total grows by 30\./);
    await js(`document.querySelector(${JSON.stringify(detailsBox + ' > summary')}).click()`);
    await wait(`!document.querySelector(${JSON.stringify(detailsBox)}).open&&!document.querySelector(${JSON.stringify(detailsBox + ' .slide-prose')})`);

    // ── One section (lib/explanation-shape.ts): no separate Change overview, for any shape, General included ──
    // The section is the first stop: the overview's context follows its prose, and the picker starts at it.
    const openExplanation = async (query: string) => {
      await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&syntax-scope&explanation-parity&explanation-studio${query}`);
      await waitForWorkbenchQueue(win.webContents);
      await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
      await wait("!!document.querySelector('.briefing-panel')");
      await clickControl(win.webContents, 'openExplanation');
      await wait("!!document.querySelector('.explanation-reader [data-explanation-section=\"1\"]')");
    };
    const shapeLine = (root: string) => js<string>(`document.querySelector(${JSON.stringify(root + ' [data-explanation-shape]')})?.textContent??''`);
    await openExplanation('&single-section&shape=general');
    const single = await js<{ intro: boolean; sections: string[]; context: string; previous: boolean; picker: string }>(`({
      intro:!!document.querySelector('.explanation-introduction'),
      sections:[...document.querySelectorAll('.explanation-document [data-explanation-section]')].map(e=>e.dataset.explanationSection),
      context:document.querySelector('[data-explanation-section="1"] .explanation-single-context')?.textContent??'',
      previous:document.querySelector('button[aria-label="Previous section"]').disabled,
      picker:document.querySelector('[aria-label="Explanation section"]').getAttribute('title')})`);
    assert.equal(single.intro, false, 'No separate Change overview, though the shape is General');
    assert.deepEqual(single.sections, ['1'], 'One section, numbered 1');
    assert.match(single.context, /How to use this explanation/, "The overview's context follows the section's prose");
    assert.match(single.context, /^This stack introduces a bounded command queue/, 'The summary leads the context when the section does not already say it');
    assert.equal(single.previous, true, 'Nothing before the only section');
    assert.match(single.picker, /Trim names and double the flush step/, 'The picker starts at the section');
    // General, detected: the shape line says nothing matched, beside the provenance line.
    assert.equal(
      await shapeLine('[data-explanation-section="1"] .explanation-single-context'),
      'General — No specific shape matched, so this uses the general explanation. · Change'
    );
    // With no overview, the provenance line follows the section's context.
    assert.match(
      await js<string>(`document.querySelector('[data-explanation-section="1"] .explanation-single-context .explanation-provenance')?.textContent??''`),
      /^Explains head 1f3a9c2 against base 9e8d7c6 · Opus 5\.5 · /
    );
    assert.equal(
      await js(`document.querySelector('.explanation-single-context [data-explanation-shape]').nextElementSibling?.classList.contains('explanation-provenance')`),
      true,
      'The shape line sits right above the provenance line'
    );
    await capture('explanation-shape-general', region('.explanation-document', 0, 900));

    // ── The shape line in the overview: a detected shape with its reasons, in full ──
    await openExplanation('&shape=detected');
    await wait("!!document.querySelector('.explanation-introduction [data-explanation-shape]')");
    assert.equal(
      await shapeLine('.explanation-introduction'),
      'Bugfix · also concurrency — Detected: resolvePaths joined untrimmed names, so " a" made a wrong path; it now trims each name first. Also concurrency: StoreBridge.flush now runs its steps under the queue lock. · Change'
    );
    // Muted ink, no badge: the line takes the provenance line's colour and has no background.
    assert.deepEqual(
      await js(`(()=>{const l=getComputedStyle(document.querySelector('.explanation-introduction [data-explanation-shape]'));const p=getComputedStyle(document.querySelector('.explanation-introduction .explanation-provenance'));return [l.color===p.color,l.backgroundColor]})()`),
      [true, 'rgba(0, 0, 0, 0)']
    );
    await capture('explanation-shape-detected', region('.explanation-document', 0, 700));
    // Change opens the explanation's options with Shape focused.
    await js(`(()=>{const s=window.electronAPI.getExplanationSetup;window.electronAPI.getExplanationSetup=async r=>{window.setupRequest=r;return s(r)}})()`);
    await click('Change the explanation shape');
    await wait(`document.activeElement?.getAttribute('aria-label')==='Explanation shape'`);
    assert.equal(await js('window.setupRequest.previousReviewId'), 'workbench-review', 'The options are this explanation’s');
    assert.equal(await js(`document.activeElement.textContent`), 'Detect', 'A detected shape leaves the setting on Detect');
    await click('Cancel');
    await wait("!document.querySelector('.explanation-setup-dialog')");

    // ── Set by you: the line says so, and Regenerate offers the same shape again ──
    await openExplanation('&shape=user');
    await wait("!!document.querySelector('.explanation-introduction [data-explanation-shape]')");
    assert.equal(await shapeLine('.explanation-introduction'), 'Bugfix — Set by you · Change');
    await click('Change the explanation shape');
    await wait(`document.activeElement?.getAttribute('aria-label')==='Explanation shape'`);
    assert.equal(await js(`document.activeElement.textContent`), 'Bugfix', 'Regenerate keeps a shape the reader set');
    await click('Cancel');
    await wait("!document.querySelector('.explanation-setup-dialog')");

    // ── Saved by #691: "small-fix" reads as bugfix, detected earlier, with no reason ──
    await openExplanation('&shape=earlier');
    await wait("!!document.querySelector('.explanation-introduction [data-explanation-shape]')");
    assert.equal(await shapeLine('.explanation-introduction'), 'Bugfix — Detected earlier. · Change');
    assert.deepEqual(errors, []);
    if (shots) await sideBySide();
    console.log('Explanation parity checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
