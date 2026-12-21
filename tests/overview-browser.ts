import { controls } from './workbench-controls';
/**
 * Overview (#390), the morning page: the briefing and "Since yesterday", Next up (cheapest first, one action each),
 * Waiting on you and Waiting on others (people, blockers, stacks as chains, Remind), and Needs a decision (Close PR,
 * Snooze). Covers the sections and their words, each PR listed once and every heading equal to its rows, check
 * states and the PR preview on every PR line, the layout full width at 1440 and 1920 and one column at 760, keyboard
 * movement (one tab stop per section, j/k, Enter, A, Z, Shift+F10), descriptions and the live region, Remind and Close
 * through confirmations with their failures, renders on sync ticks, the tab count, status that starts unknown and
 * fills, a stale sync with one indicator, the sidebar's Overview going to the tab that shows it, the user's real
 * shapes (screenshots 32, 34, 36, 37 and 39), and a light day. Synthetic data only (tests/fixtures/overview.ts).
 *
 * Screenshot 39 at its real volume (real7, about 50 rows): every briefing number is a link to the rows it counts and
 * equals them; no merge nobody reviewed is a Next up row; stacks are one line each until expanded, a step Next up
 * lists is a pointer there, and chain rows say repo#number; one status line; no "green" or "restack"; the fixed row
 * columns are measured.
 *
 * Every PR line leads with its state icon and shows its check state and how long it has waited, in one column that
 * lines up down a section; comment counts show above 0; action buttons carry an icon by type (a write has one, an
 * open has none); a stack header's merge says what it goes ahead without. Every PR line and stack header has the same
 * "…" row menu in one column, and a stack chain shows every PR of its stack in full, linking to the section that also
 * lists one.
 *
 * Screenshots go to .impeccable/review/overview-typeset/, light and dark: the default day at 1280, 1440×1000 and 760, the screenshot-32 shape
 * at 1440×1000, 1920×1080 and 760 wide, its stacks at 1440×1000, the screenshot-34 chains at 1440 and 760, the screenshot-36 shape at
 * 1440×1000, the screenshot-37 shape at 1440×1000 and 760, the screenshot-39 volume at 1440×1000 and 760 with a stack
 * expanded, a light day, and the PR preview.
 */
import { captureStill, loadWorkbenchPage, waitFor, waitSettled, screenshotsEnabled, settleStill } from './workbench-ready';
import { assertPerf, perfBudget } from './perf-budget';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const P = '.workspace-panel[data-workspace-active=true]';
const url = (repo: string, n: number) => `https://github.com/${repo}/pull/${n}`;
const row = (id: string) => `${P} [data-overview-row="${id}"]`;
const BRIEFING = 'lena and owen are waiting on your replies, and 6 PRs and 1 updated PR are waiting on your review. 2 approved PRs can merge, 1 more can merge without review, 1 has failing checks, and 2 have conflicts. 2 PRs need a decision.';
const SINCE = 'Since yesterday: 3 merged · 2 new review requests · owen and lena replied · checks failed on 1, passed on 2';

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  let step = 'start';
  const dir = path.resolve('.impeccable/review/overview-typeset');
  fs.mkdirSync(dir, { recursive: true });
  // Mismatches in words and layout are collected per step, so one run reports all of them.
  const misses: string[] = [];
  const soft = (actual: unknown, expected: unknown, message = '') => {
    try {
      assert.deepEqual(actual, expected);
    } catch {
      misses.push(`[${step}] ${message}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`);
    }
  };
  const softOk = (value: unknown, message: string) => { if (!value) misses.push(`[${step}] ${message}`); };
  const settle = () => {
    if (misses.length) throw Error(`Mismatches:\n${misses.join('\n')}`);
  };
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(dir, name + '.png'), (await captureStill(win)).toPNG());
  };
  const wait = async (code: string, tries = 200) => {
    try {
      await waitFor(win.webContents, code, { timeoutMs: Math.max(15_000, tries * 50) });
    } catch (error) {
      await capture(`failure-${step}`).catch(() => undefined);
      throw Error(`In "${step}": ${(error as Error).message}\n${misses.join('\n')}\n${await js<string>(`(document.querySelector('${P}')?.innerText ?? document.body.innerText).slice(0, 3000)`)}`);
    }
  };
  const both = async (name: string) => {
    await js("document.documentElement.classList.remove('dark')");
    await capture(`${name}-light`);
    await js("document.documentElement.classList.add('dark')");
    await capture(`${name}-dark`);
    await js("document.documentElement.classList.remove('dark')");
  };
  // The window has its new size, and the page has heard of it and settled after it (lib/resize-activity.ts).
  const resize = async (width: number, height = 800) => {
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
      await new Promise((r) => setTimeout(r, 40)); // timing-ok: poll
    }
  };
  const cdp = win.webContents.debugger;
  const attach = () => { if (!cdp.isAttached()) cdp.attach('1.3'); };
  const key = async (name: string, modifiers = 0) => {
    attach();
    const code = name.length === 1 ? `Key${name.toUpperCase()}` : name;
    const vk = name.length === 1 ? name.toUpperCase().charCodeAt(0) : ({ Enter: 13, ArrowDown: 40, ArrowUp: 38, Escape: 27, Tab: 9, Home: 36, End: 35, F10: 121 } as Record<string, number>)[name];
    await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, modifiers, ...(name.length === 1 ? { text: name } : name === 'Enter' ? { text: '\r' } : {}), windowsVirtualKeyCode: vk });
    // The page has handled both by the time each command returns.
    await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, modifiers, windowsVirtualKeyCode: vk });
  };
  const hover = async (selector: string) => {
    attach();
    const box = await js<{ x: number; y: number }>(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-b.clientHeight/2;const r=e.getBoundingClientRect();return {x:r.left+Math.min(40,r.width/2),y:r.top+r.height/2}})()`);
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  };
  const unhover = async () => {
    attach();
    // Two moves: Radix closes a hoverable tooltip once the pointer moves outside the path to its content.
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
  };
  const click = async (selector: string) => {
    await wait(`!!document.querySelector(${JSON.stringify(selector)})`);
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  // Workbench snapshot reads, counted as they start and end, so a check can wait until the queue it changed (a sync tick,
  // setSync) has been read again and shown: the store commits a read as it ends, and the page renders it at once.
  const countSnapshots = () =>
    js(`if(!window.__snapshots){window.__snapshots={started:0,running:0};for(const name of ['workbenchSnapshot','workbenchSnapshotDelta']){const read=window.electronAPI[name];if(!read)continue;
      window.electronAPI[name]=(...args)=>{window.__snapshots.started++;window.__snapshots.running++;const p=Promise.resolve(read(...args));p.finally(()=>window.__snapshots.running--).catch(()=>{});return p}}}void 0`);
  /** Runs `change` in the page, then waits until the queue has been read again after it and every read has ended. */
  const afterSnapshot = async (change: string) => {
    await countSnapshots();
    const before = await js<number>('window.__snapshots.started');
    await js(change);
    await wait(`window.__snapshots.started>${before}&&window.__snapshots.running===0`);
    // The store publishes the read in a transition: the page has committed it (src/pages/HomePage.tsx).
    await waitSettled(win.webContents, 'queue-shown');
  };
  /**
   * A PR preview that the pointer or focus would open has opened, or never will: no preview waits for its delay
   * (PR_PREVIEW_DELAY, the 'pr-preview' settled key in components/EntityBadge.tsx), or none is mounted. Before it, a move with no movement
   * at (x, y), as Chromium sends under a still pointer, is delivered and handled (CDP input is acknowledged once the
   * page has handled it), so a preview it would start is counted.
   */
  const previewsSettled = async (x: number, y: number) => {
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    // A hidden Overview (the PR opened in another tab) unmounts its previews' effects, so nothing may be registered:
    // with no preview trigger mounted, none can open.
    // Only a hidden Overview may have none registered; a shown one has its rows' previews.
    if (!(await js<boolean>('!!window.__gnosisSettled')))
      throw new Error("waitSettled('pr-preview'): the page did not install the settled registry");
    await waitFor(
      win.webContents,
      `(()=>{const r=window.__gnosisSettled;const ov=document.querySelector('${section('next')}');const hidden=!ov||!ov.getClientRects().length;
        return (hidden&&!r.checks.get('pr-preview')?.size)||r.settled('pr-preview')===true})()`,
      { label: 'no PR preview waiting for its delay', dump: "String(window.__gnosisSettled.settled('pr-preview'))" }
    );
  };
  const sidebar = (key: 'overview' | 'queue') => `${P} ${controls[key]}`;
  const section = (name: string) => `${P} .morning-section[data-section="${name}"]`;
  const count = (name: string) => js<string>(`document.querySelector('${section(name)} [data-section-count]').textContent`);
  const ids = (name: string) => js<string[]>(`[...document.querySelectorAll('${section(name)} [data-overview-row]')].map(b=>b.dataset.overviewRow)`);
  // Number, title, repository, detail, comments, check, status, age and a header's count, as each row shows them.
  const parts = `r=>[r.querySelector('.morning-number')?.textContent, r.querySelector('.morning-title-text')?.textContent, r.querySelector('.morning-repo')?.textContent, r.querySelector('.morning-detail')?.textContent, r.querySelector('.morning-comments')?.textContent, r.querySelector('.morning-checks')?.textContent, r.querySelector('.morning-status')?.textContent, r.querySelector('.morning-age')?.textContent, r.querySelector('.morning-meta')?.textContent].filter(Boolean).join(' | ')`;
  const texts = (name: string) => js<string[]>(`[...document.querySelectorAll('${section(name)} .morning-row')].map(${parts})`);
  const rowText = (id: string) => js<string>(`(()=>{const r=document.querySelector('${P} [data-overview-row-item="${id}"]');return r?(${parts})(r):''})()`);
  // A section heading equals the sum of what its top rows say they hold: "2 PRs · …", "1 running", "4 PRs in 2 stacks", "1 failing check, 1 conflict".
  const rowSum = (name: string) => js<number>(`[...document.querySelectorAll('${section(name)} .morning-row:not(.is-nested) .morning-detail')].reduce((t,d)=>{const x=d.textContent;const why=[...x.matchAll(/([0-9]+) (failing check|conflict|needs? to move)/g)];return t+(why.length?why.reduce((n,m)=>n+Number(m[1]),0):Number(x.match(/^[0-9]+/)?.[0] ?? 1))},0)`);
  // Every PR the page lists outside stack chains, from each row's data-overview-prs: no PR twice. A chain shows its
  // whole stack, so its lines are exempt; each is a full line, and one another section lists links there.
  const listed = () => js<string[]>(`[...document.querySelectorAll('${P} [data-overview-prs]')].filter(r=>!r.closest('.morning-chain')).flatMap(r=>r.dataset.overviewPrs.split(' ').filter(Boolean))`);
  const noneTwice = async () => {
    const all = await listed();
    softOk(all.length > 0, 'PR lines carry data-overview-prs');
    soft(all.filter((value, i) => all.indexOf(value) !== i), [], 'no PR appears twice on the page outside chains');
    const chain = await js<{ id: string; title: string; prs: string; also: string | null; listed: string[] }[]>(`[...document.querySelectorAll('${P} .morning-chain > li:not(.is-gap)')].map(r=>{const a=r.querySelector('[data-overview-also]');const prs=r.dataset.overviewPrs ?? '';return {id:r.dataset.overviewRowItem ?? r.textContent,title:r.querySelector('.morning-title-text')?.textContent ?? (r === r.parentElement.firstElementChild ? r.closest('[data-overview-stack]').querySelector('.morning-stack-head .morning-title-text')?.textContent ?? '' : ''),prs,also:a?.dataset.overviewAlso ?? null,listed:a?[...document.querySelectorAll('${P} .morning-section[data-section="'+a.dataset.overviewAlso+'"] [data-overview-prs]')].map(e=>e.dataset.overviewPrs).filter(v=>v.split(' ').includes(prs)):[]}})`);
    for (const entry of chain) {
      // A base whose title names the stack shows its number alone: the header above it carries the title.
      softOk(entry.title.trim() && entry.prs, `${entry.id}: every chain line is a full line with a title, or the base of a stack its title names`);
      if (entry.also) softOk(entry.listed.length === 1, `${entry.id}: its "${entry.also}" link points at the row that lists it there`);
    }
    softOk(!(await js<boolean>(`!!document.querySelector('${P} [data-overview-chain-ref], ${P} .morning-chain-where') || [...document.querySelectorAll('${P} .morning-chain')].some(c=>/\bin (Next up|To decide|Waiting on you|another section)\b/.test(c.textContent))`)), 'no "in Next up" placeholders in chains');
  };
  // Every PR line shows a check state, and says it in its description.
  const checksEverywhere = async () => {
    const rows = await js<{ id: string; check: string | null; description: string }[]>(`[...document.querySelectorAll('${P} [data-overview-prs]')].map(r=>({id:r.dataset.overviewRowItem,check:r.querySelector('[data-overview-check]')?.textContent ?? null,description:r.querySelector('[data-overview-description]')?.textContent ?? ''}))`);
    for (const entry of rows) {
      softOk(entry.check, `${entry.id} shows a check state`);
      softOk(/checks? (passing|running|failed|failing|not read yet)|no checks/.test(entry.description), `${entry.id} says its check state: ${entry.description}`);
    }
  };
  // Every PR line leads with its icon (its GitHub state; a row for several PRs of a stack, the stack icon) and shows its
  // check state and how long it has waited, with the source in the tooltip; its description says the wait.
  const linesComplete = async () => {
    const rows = await js<{ id: string; icon: string | null; state: string | null; prs: number; check: boolean; age: string | null; title: string; description: string }[]>(`[...document.querySelectorAll('${P} [data-overview-prs]')].map(r=>{const a=r.querySelector('[data-overview-age]');return {id:r.dataset.overviewRowItem,icon:r.querySelector('[data-overview-icon]')?.dataset.overviewIcon ?? null,state:r.querySelector('[data-pr-state]')?.dataset.prState ?? null,prs:r.dataset.overviewPrs.split(' ').length,check:!!r.querySelector('[data-overview-check]'),age:a?.textContent ?? null,title:a?.title ?? '',description:r.querySelector('[data-overview-description]')?.textContent ?? ''}})`);
    softOk(rows.length > 0, 'there are PR lines');
    for (const entry of rows) {
      softOk(entry.prs > 1 ? entry.icon === 'stack' : entry.icon === 'pr' && !!entry.state, `${entry.id} leads with its icon: ${entry.icon} ${entry.state}`);
      softOk(entry.check, `${entry.id} shows a check state`);
      softOk(entry.age && /^(now|\d+ [mhdw])$/.test(entry.age), `${entry.id} shows its age: ${entry.age}`);
      softOk(/^Waiting since /.test(entry.title), `${entry.id} names the age's source: ${entry.title}`);
      softOk(/waiting (just now|\d+ (minute|hour|day|week)s?)/.test(entry.description), `${entry.id} says its wait: ${entry.description}`);
    }
  };
  // Every PR line, chain lines and Needs a decision included, has the row menu's "…" trigger, and the triggers form
  // one column down the page. Stack headers have it too.
  const menusEverywhere = async (label: string) => {
    const rows = await js<{ id: string; right: number | null }[]>(`[...document.querySelectorAll('${P} [data-overview-prs], ${P} .morning-stack-head')].map(r=>{const t=r.querySelector('.morning-actions .entry-menu-trigger');return {id:r.dataset.overviewRowItem,right:t?Math.round(t.getBoundingClientRect().right):null}})`);
    softOk(rows.length > 0, `${label}: there are PR lines`);
    for (const entry of rows) softOk(entry.right !== null, `${label}: ${entry.id} has the row menu`);
    const rights = [...new Set(rows.map((entry) => entry.right).filter((value) => value !== null))];
    softOk(rights.length === 1, `${label}: the row menus form one column: ${JSON.stringify(rights)}`);
  };
  // Shift+F10 on a line opens its menu; the items, in order.
  const menuItems = async (selector: string) => {
    await js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await key('F10', 8);
    await wait("!!document.querySelector('[role=menuitem]')");
    const items = await js<string[]>("[...document.querySelectorAll('[role=menuitem]')].map(b=>b.textContent)");
    await key('Escape');
    await wait("!document.querySelector('[role=menuitem]')");
    return items;
  };
  // No time estimates anywhere on the page: no "~5 min" or "1 h+" on a row, no total in a heading, none in a tooltip,
  // label or description, and no effort column.
  const noEffort = async (label: string) => {
    const found = await js<string[]>(`(()=>{const o=document.querySelector('${P} .overview');const texts=[o.textContent,...[...o.querySelectorAll('[title],[aria-label],[aria-description]')].flatMap(e=>[e.getAttribute('title'),e.getAttribute('aria-label'),e.getAttribute('aria-description')])].filter(Boolean);return texts.filter(t=>/\\bmin\\b|\\d h\\+|estimated time|about \\d+ minutes?|an hour or more/i.test(t)).map(t=>t.slice(0,120))})()`);
    soft(found, [], `${label}: no effort text on the page`);
    softOk(!(await js<boolean>(`!!document.querySelector('${P} .morning-effort, ${P} .morning-section-summary, ${P} [data-overview-effort]')`)), `${label}: no effort column or total`);
  };
  // Ages line up: one right edge per section.
  const agesAligned = async (label: string) => {
    const edges = await js<[string, number[]][]>(`[...document.querySelectorAll('${P} .morning-section')].map(s=>[s.dataset.section,[...new Set([...s.querySelectorAll('[data-overview-age]')].filter(e=>e.getClientRects().length).map(e=>Math.round(e.getBoundingClientRect().right)))]])`);
    for (const [name, rights] of edges) softOk(rights.length <= 1, `${label}: ${name} ages share one right edge: ${JSON.stringify(rights)}`);
    const all = [...new Set(edges.flatMap(([, rights]) => rights))];
    softOk(all.length <= 1, `${label}: ages line up across sections: ${JSON.stringify(edges)}`);
  };
  // Action buttons carry an icon by type: a write (Merge, Rerun failed, Nudge, Close PR, Snooze) has its icon, an
  // action that only opens (Review, Re-review, Reply, Fix, Open, Open #N) has none.
  const WRITES = ['Merge', 'Rerun failed', 'Remind', 'Close PR', 'Snooze'];
  const OPENS = ['Review', 'Re-review', 'Reply', 'Fix', 'Open'];
  const buttonIcons = async () => {
    const buttons = await js<{ label: string; icons: string[] }[]>(`[...document.querySelectorAll('${P} .morning-actions button')].filter(b=>!b.classList.contains('entry-menu-trigger')).map(b=>({label:(b.textContent.trim() || b.getAttribute('aria-label') || '').replace(/ #\\d+$/,''),icons:[...b.querySelectorAll('svg')].map(s=>[...s.classList].find(c=>c.startsWith('lucide-')) ?? '')}))`);
    const byType = new Map<string, Set<string>>();
    for (const { label, icons } of buttons) byType.set(label, (byType.get(label) ?? new Set()).add(icons.join(',')));
    for (const [label, shapes] of byType) {
      softOk(shapes.size === 1, `every ${label} button has the same icon: ${[...shapes].join(' / ')}`);
      if (WRITES.includes(label)) softOk([...shapes].every((shape) => shape.length > 0), `${label} carries its icon`);
      if (OPENS.includes(label)) softOk([...shapes].every((shape) => shape === ''), `${label} carries no icon`);
    }
    return byType;
  };
  // Every top-level row names its repository in plain text.
  const everyGroupHasRepo = () => js<boolean>(`[...document.querySelectorAll('${P} .morning-row:not(.is-nested), ${P} .morning-stack-head')].every(r=>{const e=r.querySelector('.morning-repo');return !!e && e.textContent.trim().length>0 && e.getBoundingClientRect().width>0})`);
  const focusedRow = () => js<string | null>("document.activeElement?.getAttribute('data-overview-row') ?? null");
  const briefing = () => js<string>(`document.querySelector('${P} [data-overview-briefing]')?.textContent ?? ''`);
  const writes = () => js<{ kind: string; url: string; comment?: string }[]>('window.fixtureOverview.writes');
  const tabCount = () => js<number>('document.querySelectorAll(".workspace-tab").length');
  const noSideways = () => js<boolean>(`(()=>{const b=document.querySelector('${P} .overview-body');return b.scrollWidth <= b.clientWidth + 1})()`);
  const boxes = () => js<[string, number, number, number][]>(`[...document.querySelectorAll('${P} .morning-section')].map(s=>{const r=s.getBoundingClientRect();return [s.dataset.section, Math.round(r.left), Math.round(r.top), Math.round(r.width)]})`);
  // Full width, one above the other: Next up, Waiting on you, Waiting on others, Needs a decision, on one left edge.
  const stacked = async (label: string) => {
    const b = await boxes();
    soft(b.map(([name]) => name), ['next', 'you', 'others', 'decide'], `${label}: reading order`);
    softOk(b.every(([, left, , width]) => left === b[0][1] && Math.abs(width - b[0][3]) <= 1), `${label}: one column, full width: ${JSON.stringify(b)}`);
    softOk(b.every(([, , top], i) => i === 0 || top > b[i - 1][2]), `${label}: top to bottom: ${JSON.stringify(b)}`);
    softOk(await js(`(()=>{const b=document.querySelector('${P} .overview-body');return b.scrollWidth <= b.clientWidth})()`), `${label}: nothing scrolls sideways`);
  };
  // The action column fits its longest label: no action button starts left of the cell before it (the age, or a
  // header's count), and every row's column starts on one edge. Next up's "Re-review" is the longest label the
  // fixture shows; in the user's screenshot the age "3 d" sat under it.
  const actionsClear = async (label: string) => {
    soft(await js(`[...document.querySelectorAll('${section('next')} [data-quick-action]')].some(b=>b.textContent==='Re-review')`), true, `${label}: the longest label is on the page`);
    const covered = await js<string[]>(`[...document.querySelectorAll('${P} .morning-actions')].flatMap(a=>{const before=a.previousElementSibling;if(!before)return [];const edge=before.getBoundingClientRect().right;return [...a.querySelectorAll('button')].filter(b=>b.getClientRects().length&&b.getBoundingClientRect().left<edge-0.5).map(b=>a.closest('[data-overview-row-item]').dataset.overviewRowItem+': '+(b.textContent||b.getAttribute('aria-label')))})`);
    soft(covered, [], `${label}: no action button covers the cell before it`);
    const lefts = await js<number[]>(`[...new Set([...document.querySelectorAll('${P} .morning-actions')].map(a=>Math.round(a.getBoundingClientRect().left)))]`);
    softOk(lefts.length === 1, `${label}: the action columns start on one edge: ${JSON.stringify(lefts)}`);
  };
  // Nothing that must stay readable is cut: numbers, check states, status words and a stack's next step.
  const uncut = async (label: string) => {
    const cut = await js<string[]>(`[...document.querySelectorAll('${P} .morning-number, ${P} .morning-checks, ${P} .morning-status, ${P} .morning-stack-head .morning-detail')].filter(e=>e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e=>e.textContent)`);
    soft(cut, [], `${label}: numbers, checks, statuses and steps are never truncated`);
  };
  const description = (selector: string) => js<string | null>(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});const d=b&&document.getElementById(b.getAttribute('aria-describedby'));return d&&b.closest('[data-overview-row-item]').contains(d)?d.textContent:null})()`);
  const dismissToasts = () => js(`document.querySelectorAll('.app-toast [aria-label="Dismiss notification"]').forEach(b=>b.click())`);
  const typeComment = (text: string) =>
    js(`(()=>{const t=document.querySelector('[data-overview-dialog="close"] textarea');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const tooltip = `document.querySelector('[data-slot=tooltip-content].entity-badge-tooltip.pr-badge-tooltip')`;
  // Stacks are one line until expanded: open every stack shown, so its chain's lines are on the page.
  const expandStacks = async () => {
    await js(`[...document.querySelectorAll('${P} .morning-stack-head [data-overview-row][aria-expanded="false"]')].forEach(b=>b.click())`);
    await wait(`!document.querySelector('${P} .morning-stack-head [data-overview-row][aria-expanded="false"]')`);
  };
  const collapseStacks = async () => {
    await js(`[...document.querySelectorAll('${P} .morning-stack-head [data-overview-row][aria-expanded="true"]')].forEach(b=>b.click())`);
    await wait(`!document.querySelector('${P} .morning-stack-head [data-overview-row][aria-expanded="true"]')`);
  };
  // The fixed columns of a row: everything on its line but the title button (the title's room), in px.
  const firstTab = async () => {
    await js("document.querySelector('.workspace-tab-select').click()");
    await wait(`!!document.querySelector('${P} .overview') && getComputedStyle(document.querySelector('${P} .overview')).display !== 'none'`);
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview`);

    step = 'default';
    // The Overview opens by default, as the home destination.
    await wait(`!!document.querySelector('${P} .morning [data-overview-row]')`, 600);
    assert.equal(await js(`document.querySelector('${sidebar('overview')}')?.getAttribute('aria-current')`), 'page');
    assert.equal(await js(`document.querySelector('${P} .overview h1')?.textContent`), 'Overview');

    step = 'briefing';
    await wait(`document.querySelector('${P} [data-overview-briefing]')?.textContent === ${JSON.stringify(BRIEFING)}`);
    await wait(`document.querySelector('${P} [data-overview-since]')?.textContent === ${JSON.stringify(SINCE)}`);

    step = 'sections';
    await wait(`document.querySelectorAll('${section('next')} .morning-row').length === 5 && !document.querySelector('${P} [data-overview-check="unknown"]')`);
    soft(await js(`[...document.querySelectorAll('${P} section.morning-section')].map(s=>document.getElementById(s.getAttribute('aria-labelledby')).firstChild.textContent)`),
      ['Next up', 'Waiting on you', 'Waiting on others', 'To decide']);
    await stacked('1280');
    // Next up: people blocked on you first (the explained review, the re-review, the reply, then the larger reviews),
    // cheapest first; the approved merges and the one nobody reviewed wait on the quiet line.
    soft(await texts('next'), [
      '#321 | Stream build logs to the dashboard | engine | 25 lines · explanation ready | passing | 5 d',
      '#312 | Document the plugin loading order | engine | owen: “Could we keep the old loading order behind a flag until…” | 1 | passing | 3 h',
      '#322 | Add a dry-run flag to the release script | cli | 71 lines | passing | 4 d',
      // Its size since your review is not known (no compare read): it ranks as a mid-sized re-review.
      '#324 | Replace the legacy config parser | engine | updated since your review | passing | 3 d',
      '#323 | Batch telemetry writes per request | web | 117 lines | passing | 3 d',
    ], 'Next up');
    await noEffort('sample');
    soft(await js(`[...document.querySelectorAll('${section('next')} [data-quick-action]')].map(b=>b.textContent)`), ['Review', 'Reply', 'Review', 'Re-review', 'Review']);
    soft(await js(`document.querySelector('${section('next')} [data-overview-more-unreviewed]')?.textContent`), '1 ready to merge without review · 2 more approved and ready to merge', 'merges no row lists are counted on the quiet line');
    // Waiting on you: by person, oldest wait first; a few PRs are listed inline, number first. A PR in Next up is not here.
    soft(await texts('you'), [
      'lena | web | 1 PR · oldest 4 d | passing',
      '#311 | Move session refresh into the auth worker | passing | 4 d',
      'ivar | cli | 1 PR · oldest 2 d | passing',
      '#325 | Show lockfile drift in CI output | passing | 2 d',
      'maya | web | 1 PR · oldest 2 d | passing',
      '#326 | Tighten the retry budget for webhooks | passing | 2 d',
      'sam | engine | 1 PR · oldest 1 d | passing',
      '#327 | Index workspace symbols lazily | passing | 1 d',
    ], 'Waiting on you');
    soft(await count('you'), '4');
    soft(await rowSum('you'), 4, 'Waiting on you: heading = rows');
    // The PRs waiting on you that Next up lists, by name, as a link.
    soft(await js(`document.querySelector('${section('you')} [data-overview-you-elsewhere]')?.textContent`), 'Shown in Next up: #321, #312 and 3 more.');
    // Waiting on others: lena with Remind, Checks, the stacks as one line each, and you.
    soft(await texts('others'), [
      'lena | cli | 1 PR · 4 d | passing',
      '#341 | Print a summary after install | passing | 4 d',
      'Checks | engine | 1 running',
      '#342 | Profile cold starts in CI | running | 6 h',
      'Waiting for earlier PRs in a stack to merge | 2 repos | 4 PRs in 2 stacks',
      'Split the scheduler into phases | engine | 2 PRs · #331 has failing checks',
      'Extract the billing form state | web | 2 PRs · #306 waits on review from lena',
      'You | web | 1 conflict',
      '#333 | Upgrade the router to v7 | Conflicts | passing | 9 h',
    ], 'Waiting on others');
    soft(await js(`document.querySelectorAll('${P} .morning-chain').length`), 0, 'stacks are one line until expanded');
    soft(await count('others'), '7');
    soft(await rowSum('others'), 7, 'Waiting on others: heading = rows');
    soft(await js(`[...document.querySelectorAll('${section('others')} [data-quick-action]')].map(b=>b.textContent)`), ['Remind', 'Open #331', 'Remind', 'All 1', 'Open']);
    soft(await texts('decide'), ['#305 | Inline the hot path in the resolver | engine | No activity | passing | 8 d', '#304 | Rename the config loader flags | cli | No activity | passing | 7 d']);
    softOk(await everyGroupHasRepo(), 'every group names its repository');
    await noneTwice();
    await checksEverywhere();
    await linesComplete();
    await agesAligned('1280');
    // The one PR with a comment shows the queue row's badge; PRs with none show nothing.
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-comments]')].map(e=>[e.closest('[data-overview-row-item]').dataset.overviewRowItem, e.textContent, e.title])`), [
      [`next|answer|${url('klang/engine', 312)}`, '1', '1 comment, including inline review comments'],
    ], 'comment counts above 0 only');
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-age-source]')].find(e=>e.closest('[data-overview-row-item="next|review|${url('klang/engine', 321)}"]'))?.title.split(',')[0]`), 'Waiting since the PR was opened', 'the age names its source');
    // People lead with their avatar, stacks with the stack icon, CI with the Checks icon.
    soft(await js(`['others|person:lena','others|ci','others|stacks','others|stacks|stack:acme/web#306','others|you'].map(id=>document.querySelector('${P} [data-overview-row-item="'+id+'"] [data-overview-icon]')?.dataset.overviewIcon)`), ['person', 'ci', 'stack', 'stack', 'person']);
    // The tab title shows Triage's open steps, the sidebar's Triage badge (#690): one count of work, never two.
    await wait("(()=>{const badge=document.querySelector('[data-sidebar-triage] .nav-count')?.textContent;return !!badge&&badge!=='0'&&document.querySelector('.workspace-tab .workspace-tab-count')?.textContent==='('+badge+')'})()");
    // One freshness line in the header: every status current and the change signals answering, so "Up to date", quiet,
    // with no spinner. The section titles carry the count inline.
    await wait(`/^Up to date · (just now|\\d+m ago)$/.test(document.querySelector('${P} [data-overview-status-line]')?.textContent ?? '')`);
    soft(await js(`document.querySelectorAll('${P} [data-overview-status-line] .is-refreshing, ${P} [data-overview-status-line] svg').length`), 0, 'up to date shows no spinner');
    soft(await js(`document.querySelector('${P} [data-overview-freshness]')?.dataset.overviewFreshness`), 'up-to-date');
    soft(await js(`document.querySelector('${section('next')} h2').textContent`), 'Next up5', 'the count is inline in the heading');
    soft(await js(`document.querySelector('${P} [data-overview-briefing]').getAttribute('role')`), null, 'the briefing is not a status region');
    // Each briefing number is a link to the rows it counts.
    soft(await js(`[...document.querySelectorAll('${P} [data-briefing-count]')].map(b=>[b.dataset.briefingCount, b.textContent])`), [
      ['replies', 'your replies'], ['reviews', '6 PRs'], ['rereviews', '1 updated PR'], ['approved', '2 approved PRs'], ['unreviewed', '1 more'], ['failing', '1'], ['conflicts', '2'], ['decide', '2 PRs'],
    ]);
    await js(`document.activeElement?.blur()`);
    await both('default-1280');
    await actionsClear('1280');
    await resize(1440, 1000);
    await both('default-1440x1000');
    await actionsClear('1440');
    await resize(760, 1000);
    await both('default-760');
    await actionsClear('760');
    await resize(1280);
    settle();

    step = 'harden';
    assert.deepEqual(await js(`[...document.querySelectorAll('${P} [aria-describedby="overview-keyboard-help"]')].map(e=>e.className)`), ['overview']);
    assert.equal(await js(`document.querySelectorAll('${P} [data-overview-row][tabindex="0"]').length`), 4, 'one roving tab stop per section');
    assert.equal(await js(`[...document.querySelectorAll('${P} .morning-actions button')].every(b=>b.tabIndex===-1)`), true, 'actions and menus are out of the tab order');
    soft(await description(row(`next|review|${url('klang/engine', 321)}`)), 'Review, 25 lines · explanation ready, engine #321, checks passing, waiting 5 days');
    soft(await description(row(`next|answer|${url('klang/engine', 312)}`)), 'Reply, owen: “Could we keep the old loading order behind a flag until…”, engine #312, checks passing, 1 comment, waiting 3 hours');
    soft(await description(row('others|person:lena')), 'lena, cli, 1 PR · 4 days, checks passing. R reminds lena');
    soft(await description(row('others|stacks|stack:acme/web#306')), 'Stack Extract the billing form state · web · 2 PRs · #306 waits on review from lena. Collapsed. R reminds lena');
    // Enter (or a click) expands a stack to its chain.
    await js(`document.querySelector('${row('others|stacks|stack:acme/web#306')}').focus()`);
    await key('Enter');
    await wait(`!!document.querySelector('${row(`others|stacks|stack:acme/web#306|${url('acme/web', 307)}`)}')`);
    soft(await description(row(`others|stacks|stack:acme/web#306|${url('acme/web', 307)}`)), '#307, waiting, after #306, checks passing, waiting 9 hours');
    soft(await description(row(`others|you|${url('acme/web', 333)}`)), '#333, conflicts, checks passing, waiting 9 hours');
    soft(await description(row('decide|merge|' + url('klang/engine', 305))), 'No activity, engine #305, checks passing, waiting 8 days. C closes, Z snoozes');
    soft(await js(`document.querySelector('${P} [data-overview-stack="stack:acme/web#306"] .morning-chain').getAttribute('aria-label')`), 'Stack Extract the billing form state · web · 2 PRs · #306 waits on review from lena');
    await js(`document.querySelector('${row('others|stacks|stack:acme/web#306')}').click()`);
    await wait(`!document.querySelector('${P} [data-overview-stack="stack:acme/web#306"] .morning-chain')`);
    // Waiting on others' tab stop goes back to its first row.
    await js(`document.querySelector('${row('others|person:lena')}').focus(); document.activeElement.blur()`);
    assert.equal(await js(`document.querySelector('${P} [data-overview-announcement]').getAttribute('aria-live')`), 'polite');
    assert.equal(await js(`document.querySelector('${P} [data-overview-announcement]').textContent`), '');
    // Quiet actions are ghost buttons at full contrast, never faded (#690): faded, they read as disabled.
    soft(await js(`getComputedStyle(document.querySelector('${section('decide')} .morning-actions')).opacity`), '1', 'decisions show their actions at full contrast');
    soft(await js(`getComputedStyle(document.querySelector('${section('others')} [data-overview-row-item="others|you|${url('acme/web', 333)}"] [data-reveal]')).opacity`), '1', 'a You row shows its action at full contrast');
    settle();

    step = 'renders';
    // A sync tick that changes nothing renders no row.
    // The tick has been read and shown once the queue it announced has been read again.
    await js('window.__countRenders = true; window.__overviewRowRenders = 0; window.__overviewRenderedRows = []');
    await afterSnapshot('window.dispatchEvent(new Event("fixture-workbench-change"))');
    assert.equal(await js('window.__overviewRowRenders'), 0, `unchanged rows do not render again: ${await js<string>('JSON.stringify(window.__overviewRenderedRows)')}`);
    await js('window.__countRenders = false');

    step = 'preview';
    // A PR title previews the PR with the PR badge's tooltip: on keyboard focus after the badge's delay, and on hover.
    const first = row(`next|review|${url('klang/engine', 321)}`);
    // When the preview opens is timed in the page, from the focus: a busy runner's late script cannot pass for an early preview.
    await js(`(()=>{window.__previewAt=undefined;const seen=()=>{if(window.__previewAt===undefined&&${tooltip})window.__previewAt=performance.now()};
      window.__previewWatch?.disconnect();window.__previewWatch=new MutationObserver(seen);window.__previewWatch.observe(document.body,{childList:true,subtree:true});
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab'}));window.__focusAt=performance.now();document.querySelector('${first}').focus();seen();window.__openAtFocus=!!${tooltip}})()`);
    await wait(`${tooltip}?.textContent.includes('klang/engine #321') && !!${tooltip}.querySelector('.pr-badge-preview')`);
    const preview = await js<{ atFocus: boolean; after: number }>('(()=>{window.__previewWatch.disconnect();return {atFocus:window.__openAtFocus,after:Math.round(window.__previewAt-window.__focusAt)}})()');
    assert.equal(preview.atFocus, false, 'focus waits before the preview opens: none is open when focus has moved');
    // Timed in the page from the focus, and timers never run early: a busy runner can only make this longer.
    assert.ok(preview.after >= 120, `focus waits before the preview opens (${preview.after} ms)`);
    assertPerf('overview: PR preview after keyboard focus', preview.after, perfBudget(1000));
    assert.equal(await js(`document.querySelector('[role=tooltip]')?.textContent.includes('klang/engine #321')`), true, 'the same tooltip role as elsewhere');
    await capture('preview-focus-light');
    await key('Escape');
    await wait(`!${tooltip}`);
    await js('document.activeElement?.blur()');
    await hover(`${row(`others|person:lena|${url('klang/cli', 341)}`)} .morning-title-text`);
    await wait(`${tooltip}?.textContent.includes('klang/cli #341')`);
    await both('preview-hover');
    // Scrolling dismisses it.
    await js(`document.querySelector('${P} .overview-body').scrollTop += 40`);
    await wait(`!${tooltip}`);
    await unhover();
    // Hover a title until its preview opens, then press the row's action button: the PR opens in another tab under the
    // still pointer. Chromium then sends a move with no movement, and a PR row of the new page used to open its preview
    // in the window's top-left. No preview may open without real pointer movement.
    {
      const item = row(`next|review|${url('klang/engine', 321)}`);
      await hover(`${item} .morning-title-text`);
      await wait(`${tooltip}?.textContent.includes('klang/engine #321')`);
      const box = await js<{ x: number; y: number }>(`(()=>{const it=document.querySelector(${JSON.stringify(item)}).closest('[data-overview-row-item]');const b=it.querySelector('.morning-actions button:not([aria-label^="Actions for"])');const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      // The PR has opened in another tab, and a preview that a move with no movement under the still pointer would open
      // has had its delay.
      await wait(`(()=>{const ov=document.querySelector('${section('next')}');return !ov||!ov.getClientRects().length})()`);
      await previewsSettled(box.x, box.y);
      assert.equal(await js(`!!${tooltip}`), false, 'no PR preview opens under the still pointer once the PR opens: ' + (await js<string>(`(()=>{const t=${tooltip};const tabs=[...document.querySelectorAll('.workspace-tab-select')].map(b=>(b.getAttribute('aria-selected')==='true'?'*':'')+b.textContent.trim().slice(0,30));const ov=document.querySelector('${section('next')}');return JSON.stringify({text:t?.textContent.slice(0,60),state:t?.getAttribute('data-state'),rect:t?JSON.stringify(t.getBoundingClientRect()):null,tabs,overviewShown:!!ov&&ov.getClientRects().length>0,trigger:document.querySelector('[data-state=delayed-open],[data-state=instant-open]')?.outerHTML.slice(0,160)})})()`)));
      await unhover();
      await js("document.querySelector('.workspace-tab-select').click()");
      await wait(`!!document.querySelector('${section('next')}')&&document.querySelector('${section('next')}').getClientRects().length>0`);
      // A preview the return's focus or pointer would open has had its delay.
      await previewsSettled(box.x, box.y);
      assert.equal(await js(`!!${tooltip}`), false, 'no PR preview left over on returning to the Overview');
    }

    step = 'keyboard';
    // j/k move within a section; Tab moves to the next section.
    await js('document.activeElement?.blur()');
    const next = await ids('next');
    await key('j');
    assert.equal(await focusedRow(), next[0]);
    await key('j');
    await key('j');
    assert.equal(await focusedRow(), next[2]);
    await key('End');
    assert.equal(await focusedRow(), next.at(-1));
    await key('j');
    assert.equal(await focusedRow(), next.at(-1), 'j stays within the section');
    await key('Tab');
    assert.equal(await focusedRow(), 'you|person:lena', 'Tab reaches the next section');
    await key('j');
    assert.equal(await focusedRow(), `you|person:lena|${url('acme/web', 311)}`, 'a person’s PRs follow it, inline');
    await key('Tab', 8);
    assert.equal(await focusedRow(), next.at(-1), 'Shift+Tab returns to the section’s last focused row');
    await key('Tab');
    await key('Tab');
    // Waiting on you's pointer to Next up is a link of its own, between the sections.
    assert.equal(await js(`document.activeElement?.dataset.overviewPointer ?? null`), 'next', 'the pointer is a link in the tab order');
    await key('Tab');
    assert.equal(await focusedRow(), 'others|person:lena');
    await wait(`!${tooltip}`, 40).catch(() => undefined);
    await both('keyboard-focus');

    step = 'nudge-failure';
    await js('window.fixtureOverview.failNext()');
    // Remind is R, as in Triage: A never reminds or closes (#690).
    await key('r');
    await wait(`!!document.querySelector('[data-overview-dialog="nudge"] [data-overview-confirm]')`);
    await js(`document.querySelector('[data-overview-dialog="nudge"] [data-overview-confirm]').click()`);
    await wait(`[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes('Could not remind lena') && t.textContent.includes('GitHub refused the request. Try again, or ask for the review on GitHub.'))`);
    assert.equal(await js(`document.querySelector('${P} [data-overview-row-item="others|person:lena"] [data-quick-action]')?.textContent`), 'Remind');
    await dismissToasts();

    step = 'nudge';
    await js(`document.querySelector('${row('others|person:lena')}').focus()`);
    const nudgesBefore = (await writes()).filter((w) => w.kind.startsWith('nudge')).length;
    await key('r');
    await wait(`!!document.querySelector('[data-overview-dialog="nudge"] [data-overview-confirm]')`);
    assert.equal(await js(`document.querySelector('[data-overview-dialog="nudge"] h2')?.textContent`), 'Remind lena?');
    assert.match(await js<string>(`document.querySelector('[data-overview-dialog="nudge"]').textContent`), /request lena’s review again on PR #341/);
    assert.equal((await writes()).filter((w) => w.kind.startsWith('nudge')).length, nudgesBefore, 'opening the confirmation writes nothing');
    await js(`document.querySelector('[data-overview-dialog="nudge"] [data-overview-confirm]').click()`);
    await wait(`!document.querySelector('[data-overview-dialog="nudge"]')`);
    await wait(`document.querySelector('${P} [data-overview-row-item="others|person:lena"] .morning-done')?.textContent === 'Reminded'`);
    assert.deepEqual((await writes()).filter((w) => w.kind === 'nudge:lena').map((w) => w.url).slice(-1), [url('klang/cli', 341)]);
    await wait(`[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes('Reminded lena to review 1 PR'))`);
    await dismissToasts();
    // A stack whose base waits on a reviewer nudges from its header.
    await js(`document.querySelector('${P} [data-overview-row-item="others|stacks|stack:acme/web#306"] [data-quick-action]').click()`);
    await wait(`document.querySelector('[data-overview-dialog="nudge"] h2')?.textContent === 'Remind lena?' && document.querySelector('[data-overview-dialog="nudge"]').textContent.includes('PR #306')`);
    await key('Escape');
    await wait(`!document.querySelector('[data-overview-dialog="nudge"]')`);

    step = 'close';
    const decide305 = `decide|merge|${url('klang/engine', 305)}`;
    await js(`document.querySelector('${row(decide305)}').focus()`);
    // Close PR is C, as in Triage; A approves there, so it never closes here.
    assert.equal(await js(`document.querySelector('${section('decide')} [data-overview-row-item="${decide305}"] [data-quick-action]')?.getAttribute('aria-keyshortcuts')`), 'C');
    await key('c');
    await wait(`!!document.querySelector('[data-overview-dialog="close"] [data-overview-confirm]:not([disabled])')`);
    assert.equal(await js(`document.querySelector('[data-overview-dialog="close"] h2').textContent`), 'Close #305?');
    assert.match(await js<string>(`document.querySelector('[data-overview-dialog="close"]').textContent`), /reopen it later/);
    await typeComment('Superseded by the new resolver.');
    await both('close-confirmation');
    await js('window.fixtureOverview.failNext()');
    await js(`document.querySelector('[data-overview-dialog="close"] [data-overview-confirm]').click()`);
    await wait(`[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes('Could not close #305') && t.textContent.includes('GitHub refused the request. The PR is still open. Try again, or close it on GitHub.'))`);
    await wait(`!!document.querySelector('${row(decide305)}')`);
    await dismissToasts();
    await js(`document.querySelector('${section('decide')} [data-overview-row-item="${decide305}"] [data-quick-action]').click()`);
    await wait(`!!document.querySelector('[data-overview-dialog="close"] [data-overview-confirm]:not([disabled])')`);
    await typeComment('Superseded by the new resolver.');
    await js(`document.querySelector('[data-overview-dialog="close"] [data-overview-confirm]').click()`);
    await wait(`!document.querySelector('${row(decide305)}')`, 10);
    await wait(`[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes('Closed #305'))`);
    assert.deepEqual((await writes()).filter((w) => w.kind === 'close'), [
      { kind: 'close', url: url('klang/engine', 305), comment: 'Superseded by the new resolver.' },
      { kind: 'close', url: url('klang/engine', 305), comment: 'Superseded by the new resolver.' },
    ]);
    await dismissToasts();
    await js('window.fixtureOverview.restore()');
    await wait(`document.querySelectorAll('${section('next')} .morning-row').length === 5`);

    step = 'inspect-row';
    const reply = row(`next|answer|${url('klang/engine', 312)}`);
    const beforePreview = await tabCount();
    await js(`document.querySelector('${reply}').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))`);
    await wait(`document.querySelector('${P} [data-inspected-pr]')?.dataset.inspectedPr === '${url('klang/engine', 312)}'`);
    assert.equal(await tabCount(), beforePreview, 'a pointer click previews in place');
    await click(`${P} [aria-label="Close inspector"]`);
    await wait(`document.querySelector('${P} [aria-label="Toggle PR inspector"]')?.getAttribute('aria-expanded') === 'false'`);
    assert.equal(await focusedRow(), `next|answer|${url('klang/engine', 312)}`);
    await click(`${P} [aria-label="Toggle PR inspector"]`);
    await wait(`!!document.querySelector('${P} [data-inspected-pr]')`);

    step = 'open-row';
    const tabs = await tabCount();
    await js(`document.querySelector('${row(`next|answer|${url('klang/engine', 312)}`)}').click()`);
    await wait(`!!document.querySelector('${P} ${controls.conversation}[aria-selected=true]')`, 400);
    assert.equal(await tabCount(), tabs + 1);
    await firstTab();

    step = 'new-tab-action';
    // Cmd-click on a row's action opens the place a plain click goes in a background tab: a review lands on Changes.
    const tabIds = () => js<string[]>("[...document.querySelectorAll('.workspace-tab')].map(t=>t.dataset.tabId)");
    const beforeAction = await tabIds();
    await js(`document.querySelector('${P} [data-overview-row-item="next|review|${url('klang/engine', 321)}"] [data-quick-action]').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0,metaKey:true}))`);
    await wait(`document.querySelectorAll('.workspace-tab').length===${beforeAction.length + 1}`);
    assert.equal(await js(`getComputedStyle(document.querySelector('${P} .overview')).display !== 'none'`), true, 'the Overview stays in front');
    const added = (await tabIds()).find((id) => !beforeAction.includes(id));
    assert.ok(added, 'one new tab');
    await js(`document.querySelector('.workspace-tab[data-tab-id="${added}"] .workspace-tab-select').click()`);
    await wait(`!!document.querySelector('${P} ${controls.changes}[aria-selected=true]')`, 400);
    await firstTab();
    // A stack's step action (Review first, Open #N) does the same: Cmd-click opens its PR in a background tab.
    const stepAction = `${P} .morning-stack-head button[data-quick-action][aria-keyshortcuts=A]:not([data-overview-next-step]):not([data-merge-action])`;
    await wait(`!!document.querySelector('${stepAction}')`);
    const beforeStep = await tabIds();
    await js(`document.querySelector('${stepAction}').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0,metaKey:true}))`);
    await wait(`document.querySelectorAll('.workspace-tab').length===${beforeStep.length + 1}`);
    assert.equal(await js(`getComputedStyle(document.querySelector('${P} .overview')).display !== 'none'`), true, 'the Overview stays in front');
    const stepTab = (await tabIds()).find((id) => !beforeStep.includes(id));
    await js(`document.querySelector('.workspace-tab[data-tab-id="${stepTab}"] .workspace-tab-select').click()`);
    await wait(`!!document.querySelector('${P} [role=tab][data-pr-tab][aria-selected=true]')`, 400);
    await firstTab();

    step = 'menu';
    // Opening #312 landed on its Conversation page (#418), which reads the PR as Summary did, so its menu has nothing
    // left to mark read.
    await wait("window.fixtureOverview.writes.some(w=>w.kind==='mark-read' && w.url.endsWith('/312'))");
    await js(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&b.getAttribute('aria-label')==='Actions for PR #312');b.focus();b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))})()`);
    await wait("!![...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent==='Mark as read')");
    assert.ok(await js("(()=>{const i=[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent==='Mark as read');return i.hasAttribute('data-disabled')||i.getAttribute('aria-disabled')==='true'})()"), 'A PR read on its Conversation page has nothing to mark read');
    await key('Escape');
    await wait("!document.querySelector('[role=menuitem]')");
    const line322 = row(`you|person:ivar|${url('klang/cli', 325)}`);
    await js(`document.querySelector('${line322}').focus()`);
    await key('F10', 8);
    await wait("[...document.querySelectorAll('[role=menuitem]')].some(b=>b.textContent==='Snooze PR…')");
    await key('Escape');
    await wait("!document.querySelector('[role=menuitem]')");
    await js(`document.querySelector('${line322}').focus()`);
    await key('z');
    await wait("!!document.querySelector('.snooze-picker .snooze-option')");
    await js("document.querySelector('.snooze-picker .snooze-option').click()");
    await wait(`!document.querySelector('${line322}')`);

    step = 'open-lane';
    await js(`document.querySelector('${P} [data-overview-row-item="others|you"] [data-quick-action]').click()`);
    await wait(`getComputedStyle(document.querySelector('${P} .overview')).display === 'none' && document.activeElement?.closest('[data-queue-group]')?.dataset.queueGroup === 'action:fix'`);
    assert.equal(await js(`document.querySelector('${P} [data-queue-group-by]').dataset.queueGroupBy`), 'action');
    await click(sidebar('overview'));
    await wait(`getComputedStyle(document.querySelector('${P} .overview')).display !== 'none' && !!document.querySelector('${P} [data-overview-row]')`);

    step = 'live-update';
    await js(`document.querySelector('${row('you|person:sam')}').focus()`);
    const focused = await focusedRow();
    await js("window.fixtureOverview.rename(323, 'Batch every telemetry write per request'); window.fixtureOverview.addFailing()");
    await wait(`(document.querySelector('${section('others')} [data-overview-row-item="others|you"] .morning-detail')?.textContent ?? '') === '1 failing check, 1 conflict'`);
    await wait(`(document.querySelector('${P} [data-overview-row-item="next|review|${url('acme/web', 323)}"] .morning-title-text')?.textContent ?? '') === 'Batch every telemetry write per request'`);
    assert.equal(await focusedRow(), focused, 'focus stays on the row');
    await wait(`document.querySelector('${P} [data-overview-announcement]').textContent.includes('Waiting on others')`);

    step = 'light-day';
    await js('document.activeElement?.blur(); window.fixtureOverview.restore(); window.fixtureOverview.only([311, 321, 323, 302])');
    await wait(`document.querySelectorAll('${section('decide')} .morning-empty').length === 1 && document.querySelectorAll('${section('next')} .morning-row').length === 4`);
    assert.equal(await briefing(), 'lena is waiting on your reply, and 2 PRs are waiting on your review. 1 approved PR can merge.');
    soft(await texts('next'), [
      '#321 | Stream build logs to the dashboard | engine | 25 lines · explanation ready | passing | 5 d',
      '#323 | Batch every telemetry write per request | web | 117 lines | passing | 3 d',
      '#311 | Move session refresh into the auth worker | web | lena requested changes | passing | 4 d',
      '#302 | Retry flaky uploads with jitter | cli | approved by sam and 1 other | passing | 5 h',
    ], 'light day');
    // Waiting on you is empty because Next up lists its three PRs, and says which, as a link.
    soft(await js(`document.querySelector('${section('you')} .morning-empty')?.textContent`), 'Shown in Next up: #321, #323 and #311.');
    // A light day still says what changed since yesterday, or that nothing did.
    softOk((await js<string>(`document.querySelector('${P} [data-overview-since]')?.textContent ?? ''`)).length > 0, 'the Since line is always there once a visit is known');
    soft(await js(`document.querySelector('${section('decide')} .morning-empty')?.textContent`), 'Nothing to decide. None of your PRs has been stuck for over a week.');
    await dismissToasts();
    await wait("!document.querySelector('.app-toast')");
    await both('light-day-1280');
    await resize(760);
    await both('light-day-760');
    await resize(1280);
    settle();

    step = 'real-4';
    // Screenshot 32: 7 review requests, 6 unreviewed merges all large or stacked, stacks whose base can merge without
    // review, and four decisions that also fail or conflict. Next up is full of the reviews; the merges wait on the
    // quiet line.
    await resize(1440, 1000);
    await js('document.activeElement?.blur(); window.fixtureOverview.real4()');
    await wait(`document.querySelector('${P} [data-overview-briefing]')?.textContent.startsWith('7 PRs (3 in one stack) are waiting on your review.') && document.querySelectorAll('${section('next')} .morning-row').length === 5 && !document.querySelector('${P} [data-overview-check="unknown"]')`);
    await collapseStacks();
    soft((await texts('next')).map((text) => text.split(' | ')[0]), ['#36990', '#394', '#391', '#392', '#393'], 'Next up, screenshot 32: people blocked on you first');
    soft(await js(`[...document.querySelectorAll('${section('next')} [data-quick-action]')].map(b=>b.textContent)`), ['Review', 'Review', 'Review', 'Review', 'Review'], 'no merge nobody reviewed is a row');
    soft(await js(`document.querySelector('${section('next')} [data-overview-more-unreviewed]')?.textContent`), '6 ready to merge without review');
    await noEffort('screenshot 32');
    soft(await count('you'), '0');
    soft((await texts('decide')).map((text) => text.split(' | ')[0]).sort(), ['#36948', '#380', '#700', '#701']);
    soft(await count('decide'), '4');
    // Waiting on others: plucked, Checks, the stacks one line each, and you; the decisions are not listed again.
    soft((await texts('others')).filter((text) => !text.startsWith('#')), [
      'plucked | seed | 1 PR · 10 d | passing',
      'Checks | seed | 1 running',
      'Waiting for earlier PRs in a stack to merge | 3 repos | 15 PRs in 4 stacks',
      'STACK: EPIC | seed-launcher | 4 PRs · Merge #376 (no review); 3 PRs wait on it',
      'feat: add the market and create its first listings | seed | 3 PRs · Merge #35392 (no review); 2 PRs wait on it',
      'fix: keep Steam and Epic store orders in step | service-payment-bridge | 4 PRs · Merge #383 (no review); 3 PRs wait on it',
      'Launcher i18n | seed-launcher | 5 PRs · #380 has conflicts',
      'You | 3 repos | 2 failing checks, 1 conflict, 1 needs to move',
    ], 'Waiting on others, screenshot 32');
    // A stack header whose base nobody reviewed opens it instead of merging.
    soft(await js(`[...document.querySelectorAll('${P} .morning-stack-head [data-quick-action]')].map(b=>b.textContent)`), ['Open #376', 'Open #35392', 'Open #383', 'Open #380']);
    soft(await rowSum('others'), Number(await count('others')), 'Waiting on others: heading = rows');
    // Expanded, a base Needs a decision lists is still a full line in its chain, and ends in a quiet link there.
    await expandStacks();
    soft(await js(`[...document.querySelectorAll('${P} .morning-chain [data-overview-also]')].map(a=>[a.closest('[data-overview-row-item]').querySelector('.morning-number').textContent, a.textContent, a.getAttribute('aria-label'), [...a.querySelector('svg').classList].find(c=>c.startsWith('lucide-'))])`), [
      ['seed-launcher#380', 'To decide', 'Also listed in To decide', 'lucide-arrow-down'],
    ], 'chain lines listed elsewhere link there');
    // A on a chain line follows its link: #380 goes down to Needs a decision.
    const i18n380 = `others|stacks|stack:klang/seed-launcher#380|${url('klang/seed-launcher', 380)}`;
    await js(`document.querySelector('${row(i18n380)}').focus()`);
    await key('a');
    await wait(`document.activeElement?.closest('${section('decide')}') !== null && document.activeElement?.closest('[data-overview-prs]')?.dataset.overviewPrs === '${url('klang/seed-launcher', 380)}'`);
    softOk(await js<boolean>(`(()=>{const r=document.activeElement.getBoundingClientRect();const b=document.querySelector('${P} .overview-body').getBoundingClientRect();return r.top>=b.top&&r.bottom<=b.bottom})()`), 'the row it links to is scrolled into view');
    // The same "…" menu on every PR line, in one column; Shift+F10 opens it on a chain line and a decision alike.
    await menusEverywhere('real4 1440');
    // Every menu has the queue's star toggle, so a PR can be starred from the Overview.
    const PR_MENU = (n: number) => ['Open', 'Snooze PR…', 'Mark as read', `Star PR #${n}`, 'Copy link', 'Copy repository', 'Copy PR number', 'Open on GitHub'];
    soft(await menuItems(row(`others|stacks|stack:klang/service-payment-bridge#383|${url('klang/service-payment-bridge', 384)}`)), PR_MENU(384), 'Shift+F10 on a chain line');
    soft(await menuItems(`${section('decide')} [data-overview-prs="${url('klang/seed-launcher', 380)}"] [data-overview-row]`), PR_MENU(380), 'Shift+F10 on a Needs a decision line');
    soft(await menuItems(row('others|stacks|stack:klang/service-payment-bridge#383')), ['Open', 'Snooze stack…', 'Mark as read', 'Star all PRs in this stack'], 'Shift+F10 on a stack header');
    await noneTwice();
    await checksEverywhere();
    await linesComplete();
    await agesAligned('real4 1440');
    await stacked('1440');
    await uncut('1440');
    await js(`document.activeElement?.blur(); document.querySelector('${P} .overview-body').scrollTop = 0`);
    await dismissToasts();
    await both('real4-1440x1000');
    await js(`(()=>{const e=document.querySelector('${P} [data-overview-row="others|stacks"]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-60})()`);
    await both('stacks-real4-1440x1000');
    // A hovered chain line shows its "…" menu in the same column as every other line's. The pointer rests on its age,
    // away from the title's PR preview.
    const [hx, hy] = await js<[number, number]>(`(()=>{const r=document.querySelector('${P} [data-overview-row-item="others|stacks|stack:klang/service-payment-bridge#383|${url('klang/service-payment-bridge', 384)}"] .morning-age').getBoundingClientRect();return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]})()`);
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx, y: hy });
    await both('stacks-real4-menu-1440x1000');
    await unhover();
    await resize(1920, 1080);
    {
      // Wide: the list fills the left pane and the selected PR stays alongside it.
      await wait(`!!document.querySelector('${P} .overview-inspector')`);
      const wide = await js<boolean>(`(()=>{
        const list=document.querySelector('${P} .overview-body').getBoundingClientRect();
        const preview=document.querySelector('${P} .overview-inspector').getBoundingClientRect();
        return list.width>preview.width && preview.width>0 && list.right<=preview.left+1 && Math.abs(list.top-preview.top)<1;
      })()`);
      softOk(wide, 'the inspector sits beside the list at 1920');
    }
    await stacked('1920');
    await uncut('1920');
    await both('real4-1920x1080');
    await resize(760, 1000);
    await stacked('760');
    await uncut('760');
    softOk(await everyGroupHasRepo(), 'the repository stays at 760');
    await both('real4-760');
    // The PR preview over the screenshot-32 page.
    await resize(1440, 1000);
    await hover(`${row(`others|stacks|stack:klang/seed#35392|${url('klang/seed', 35392)}`)} .morning-number`);
    await wait(`${tooltip}?.textContent.includes('klang/seed #35392')`);
    await both('real4-preview-1440');
    await js(`document.querySelector('${P} .overview-body').scrollTop += 40`);
    await wait(`!${tooltip}`);
    await unhover();
    await collapseStacks();
    settle();

    step = 'stacks-5';
    // Screenshot 34: five stacks, one line each. The four most actionable first, then "1 more stack"; expanded, a
    // chain over five PRs shows its first three, "+2 more", and its last. Three repositories: chain rows say repo#number.
    await js('document.activeElement?.blur(); window.fixtureOverview.stacks5()');
    await wait(`!!document.querySelector('${P} [data-overview-stack="stack:klang/seed-launcher#379"]') && document.querySelectorAll('${P} [data-overview-stack]').length === 4 && !document.querySelector('${P} [data-overview-check="unknown"]')`);
    await collapseStacks();
    soft(await js(`[...document.querySelectorAll('${P} .morning-stack-head')].map(${parts})`), [
      'feat: add the market and create its first listings | seed | 3 PRs · Merge #35392 (no review); 2 PRs wait on it',
      'fix: keep Steam and Epic store orders in step | service-payment-bridge | 4 PRs · Merge #383 (no review); 3 PRs wait on it',
      'STACK: EPIC | seed-launcher | 2 PRs · #376 has conflicts',
      'Launcher i18n | seed-launcher | 6 PRs · #379 waits on review from lena',
    ], 'stack headers, one line each, most actionable first');
    soft(await js(`document.querySelectorAll('${P} .morning-chain').length`), 0, 'no chain until a stack is expanded');
    soft(await js(`document.querySelector('${P} [data-overview-row="others|stacks|more"]')?.textContent`), '1 more stack');
    const i18n = 'others|stacks|stack:klang/seed-launcher#379';
    await click(row(i18n));
    await wait(`!!document.querySelector('${P} [data-overview-stack="stack:klang/seed-launcher#379"] .morning-chain')`);
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-stack="stack:klang/seed-launcher#379"] .morning-chain > li')].map(${parts})`), [
      'seed-launcher#379 | feat: move the launcher’s text into translation keys (i18n 1/3) | passing | First | 6 d',
      'seed-launcher#380 | feat: translate the settings page (i18n 2/3) | passing | Waiting | 5 h',
      'seed-launcher#381 | feat: translate the store page (i18n 3/3) | passing | Waiting | 4 h',
      '',
      'seed-launcher#384 | feat: pick the language from the system | passing | Waiting | 1 h',
    ], 'a long chain: three, +2 more, the last');
    soft(await js(`document.querySelector('${P} [data-overview-row="${i18n}|more"]')?.textContent`), '+2 more PRs in this stack', 'the name includes the visible words');
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-row-item="${i18n}"] [data-quick-action]')].map(b=>b.textContent)`), ['Remind']);
    soft(await description(row(`${i18n}|${url('klang/seed-launcher', 380)}`)), '#380, waiting, after #379, checks passing, waiting 5 hours');
    softOk(!(await js<boolean>(`[...document.querySelectorAll('${P} .morning-chain .morning-status')].some(e=>e.textContent==='Ready')`)), 'no chain says Ready');
    softOk(!(await js<boolean>(`!!document.querySelector('${section('others')} .morning-row.depth-2 .morning-chevron')`)), 'no chevrons inside a stack');
    await noneTwice();
    await checksEverywhere();
    await stacked('stacks 1440');
    await uncut('stacks 1440');
    await js(`document.activeElement?.blur(); (()=>{const e=document.querySelector('${P} [data-overview-stack]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-80})()`);
    await both('stacks5-1440');
    // The fifth stack, waiting on checks, and the whole long chain.
    await click(row('others|stacks|more'));
    await click(row(`${i18n}|more`));
    await wait(`document.querySelectorAll('${P} [data-overview-stack]').length === 5`);
    await expandStacks();
    soft(await rowText(`others|stacks|stack:klang/seed#36948|${url('klang/seed', 36948)}`), 'seed#36948 | running | First | 1 m', 'an unnamed stack is called by its base: the base shows its number alone');
    soft(await js(`document.querySelector('${P} [data-overview-row-item="others|stacks|stack:klang/seed#36948"] .morning-detail')?.textContent`), '2 PRs · #36948 is waiting on checks');
    soft(await js(`document.querySelectorAll('${P} [data-overview-stack="stack:klang/seed-launcher#379"] .morning-chain > li').length`), 6);
    await js(`document.activeElement?.blur(); (()=>{const e=document.querySelector('${P} [data-overview-stack]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-80})()`);
    await both('stacks5-all-1440');
    await resize(760, 1000);
    await uncut('stacks 760');
    softOk(await noSideways(), 'no sideways scrolling at 760');
    await js(`(()=>{const e=document.querySelector('${P} [data-overview-stack]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-80})()`);
    await both('stacks5-760');
    // Collapsed as a whole: one row.
    await click(row('others|stacks'));
    await wait(`document.querySelectorAll('${P} [data-overview-stack]').length === 0`);
    await click(row('others|stacks'));
    await collapseStacks();
    await resize(1280);
    settle();

    step = 'real-5';
    // Screenshot 36: a stack whose base can merge without review and whose other PRs need your re-review, a lone
    // re-review, six large merges nobody reviewed, and every review in Next up. No merge nobody reviewed is a row.
    await resize(1440, 1000);
    await js('document.activeElement?.blur(); window.fixtureOverview.real5()');
    await wait(`!!document.querySelector('${P} [data-overview-stack="stack:klang/seed-launcher#376"]') && document.querySelectorAll('${section('next')} .morning-row').length === 3 && !document.querySelector('${P} [data-overview-check="unknown"]')`);
    await collapseStacks();
    soft(await briefing(), '1 PR and 7 updated PRs (6 in one stack) are waiting on your review. 8 PRs can merge without review.');
    // The heading is the rows; the stack row says "6 PRs" and leads with its first PR's number.
    soft(await count('next'), '3', 'Next up: heading = rows');
    soft(await texts('next'), [
      '#37601 | feat: add the market and create_seedling mcp tools to seed-api | seed | 6 PRs · +42 lines since your review · then merge #35392 | passing | 5 h',
      '#377 | feat: block launches until the player accepts the terms in the launcher | seed-launcher | +42 lines since your review | passing | 5 h',
      '#36990 | feat: throttle the chat presence updates | seed | 117 lines | passing | 6 d',
    ], 'Next up, screenshot 36');
    soft(await js(`[...document.querySelectorAll('${section('next')} [data-quick-action]')].map(b=>b.textContent)`), ['Re-review', 'Re-review', 'Review'], 'no Merge row for a PR nobody reviewed');
    soft(await js(`document.querySelector('${section('next')} [data-overview-more-unreviewed]')?.textContent`), '8 ready to merge without review');
    // Waiting on you: empty because Next up lists all eight, and it says which rows hold them.
    soft(await count('you'), '0');
    soft(await js(`document.querySelector('${section('you')} .morning-empty')?.textContent`), 'Shown in Next up: #37601’s stack (6 PRs), #377 and #36990.');
    // The stack's next step is its re-review, a Next up row: its line points there, with no action of its own.
    const market = 'others|stacks|stack:klang/seed#35392';
    soft(await rowText(market), 'feat: add the market and create_seedling mcp tools to seed-api | seed | 3 PRs');
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-row-item="${market}"] [data-quick-action]')].map(b=>b.textContent)`), ['next step in Next up']);
    await click(`${P} [data-overview-row-item="${market}"] [data-overview-next-step]`);
    await wait(`document.activeElement?.closest('${section('next')}') !== null && document.activeElement?.closest('[data-overview-prs]')?.dataset.overviewPrs.split(' ').length === 6`);
    await expandStacks();
    // Two repositories on the page: chain rows say repo#number. The market stack is named by its base's title, so
    // the base's line shows its number alone.
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-stack="stack:klang/seed#35392"] .morning-chain > li')].map(${parts})`), [
      'seed#35392 | passing | First | 1 h',
      'seed#37378 | chore: keep the small types of one responsibility in one file across seed-api | passing | Waiting | 1 h',
      'seed#37578 | feat: one seed-api event pipeline with pluggable kinds and a my_events pull tool | passing | Waiting | 1 h',
    ], 'the chain: Next, then Waiting');
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-stack="stack:klang/seed-launcher#376"] .morning-chain > li')].map(${parts})`), [
      'seed-launcher#376 | refactor: model the store distribution channel instead of Steam-only flags | passing | First | 2 h',
      'seed-launcher#382 | fix: quit a store-launched launcher when its last window closes | passing | Waiting | 2 h',
      'seed-launcher#378 | feat: log in with Epic on Epic Games Store launches (L3) | passing | Waiting | 2 h',
      'seed-launcher#385 | feat: import Epic purchases after an Epic login, before play (L3b) | passing | Waiting | 2 h',
    ], 'EPIC: its base a full line, the rest Waiting');
    soft(await description(row(`${market}|${url('klang/seed', 37378)}`)), '#37378, waiting, after #35392, checks passing, waiting 1 hour');
    soft(await rowSum('others'), Number(await count('others')), 'Waiting on others: heading = rows');
    await noneTwice();
    await checksEverywhere();
    await stacked('real5 1440');
    await uncut('real5 1440');
    // The tab shows Triage's open steps, as the sidebar's Triage badge does (#690).
    await wait("(()=>{const badge=document.querySelector('[data-sidebar-triage] .nav-count')?.textContent;return !!badge&&badge!=='0'&&document.querySelector('.workspace-tab .workspace-tab-count')?.textContent==='('+badge+')'})()");
    await js(`document.activeElement?.blur(); document.querySelector('${P} .overview-body').scrollTop = 0`);
    await dismissToasts();
    await both('real5-1440x1000');
    await js(`(()=>{const e=document.querySelector('${P} [data-overview-stack]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-80})()`);
    await both('real5-stacks-1440x1000');
    await collapseStacks();
    await resize(1280);
    settle();

    step = 'real-6';
    // Screenshot 37: icons, comments and ages on every PR line; a stack header's merge says what it lacks; conflicts
    // carry the conflict icon; the Next up detail stays readable at 1440 and the title gives way first.
    await resize(1440, 1000);
    await js('document.activeElement?.blur(); window.fixtureOverview.real6()');
    await wait(`!!document.querySelector('${P} [data-overview-stack="stack:klang/seed-launcher#376"]') && document.querySelectorAll('${section('next')} .morning-row').length === 5 && !document.querySelector('${P} [data-overview-check="unknown"]')`);
    await collapseStacks();
    soft(await count('next'), '5', 'Next up: heading = rows');
    soft((await texts('next')).map((text) => text.split(' | ')[0]), ['#37286', '#377', '#35391', '#36990', '#385'], 'Next up, screenshot 37: re-reviews, then fixes; no merge nobody reviewed');
    // The draft rebase leads with the draft icon; the re-review of six PRs with the stack icon; #385's conflicts with
    // the conflict icon.
    soft(await js(`[...document.querySelectorAll('${section('next')} .morning-row')].map(r=>[r.querySelector('.morning-number')?.textContent, r.querySelector('[data-overview-icon]')?.dataset.overviewIcon, r.querySelector('[data-pr-state]')?.dataset.prState ?? null]).sort()`), [
      ['#35391', 'pr', 'draft'], ['#36990', 'pr', 'open'], ['#37286', 'stack', null], ['#377', 'pr', 'open'], ['#385', 'pr', 'conflicting'],
    ], 'Next up icons: state, draft, stack, conflicts');
    soft(await js(`[...document.querySelectorAll('${section('next')} .morning-detail')].map(e=>e.textContent)[2]`), 'needs to move onto main after #35390 merged', 'rebasing in plain words');
    // The title takes the row's room at 1440: titles are whole, and a detail that does not fit truncates first.
    soft(await js<string[]>(`[...document.querySelectorAll('${section('next')} .morning-title-text')].filter(e=>e.scrollWidth > e.clientWidth + 1).map(e=>e.textContent)`), [], 'Next up titles are not cut at 1440');
    softOk(await js<boolean>(`[...document.querySelectorAll('${section('next')} .morning-detail')].some(e=>e.textContent.endsWith('then merge #35392'))`), 'the re-review says what follows it');
    // Comments: the queue row's badge, above 0 only, and in the description.
    const comments = await js<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll('${P} [data-overview-comments]')].map(e=>[e.closest('[data-overview-row-item]').querySelector('.morning-number')?.textContent ?? e.closest('[data-overview-row-item]').dataset.overviewRowItem, e.textContent]))`);
    soft(comments['#377'], '12', 'the lone re-review has 12 comments');
    softOk(!(await js<boolean>(`[...document.querySelectorAll('${P} [data-overview-comments]')].some(e=>e.textContent==='0')`)), 'no badge reads 0');
    softOk(!(await js<boolean>(`[...document.querySelectorAll('${P} .morning-comments:not([data-overview-comments])')].some(e=>e.textContent.trim()||e.querySelector('svg'))`)), 'a PR with no comments shows nothing');
    soft(await description(row(`next|review|${url('klang/seed-launcher', 377)}`)), 'Re-review, +42 lines since your review, seed-launcher #377, checks passing, 12 comments, waiting 5 hours');
    // EPIC: no checks and nobody reviewed it; its header and its Merge button say so, as Next up words it.
    const epic = 'others|stacks|stack:klang/seed-launcher#376';
    soft(await js(`document.querySelector('${P} [data-overview-row-item="${epic}"] .morning-detail')?.textContent`), '4 PRs · Merge #376 (no review, no checks); 3 PRs wait on it');
    // Its button opens #376: no Merge for a base nobody reviewed or without checks.
    soft(await js(`[document.querySelector('${P} [data-overview-row-item="${epic}"] [data-quick-action]')?.textContent, document.querySelector('${P} [data-overview-row-item="${epic}"] [data-quick-action]')?.title]`), ['Open #376', 'Open #376, refactor: model the store distribution channel instead of Steam-only checks (no review, no checks) · A']);
    soft(await js(`document.querySelector('${P} [data-overview-row-item="others|stacks|stack:klang/service-payment-bridge#383"] .morning-detail')?.textContent`), '4 PRs · Merge #383 (no review); 3 PRs wait on it');
    await expandStacks();
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-comments]')].filter(e=>e.closest('.morning-chain')).map(e=>[e.closest('[data-overview-row-item]').querySelector('.morning-number').textContent, e.textContent]).find(([n])=>n==='service-payment-bridge#383')?.[1]`), '3', '#383 shows its 3 comments in its chain');
    soft(await js(`document.querySelector('${P} [data-overview-row-item="${epic}"] [data-overview-icon]')?.dataset.overviewIcon`), 'stack');
    // Conflicts: the later chain PR keeps its Conflicts status, with the app's conflict icon; so do the i18n header and
    // the decision for its base.
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-status="conflicts"]')].map(e=>[e.closest('[data-overview-row-item]').querySelector('.morning-number').textContent, e.textContent, !!e.querySelector('svg.lucide-git-merge-conflict')])`), [['service-payment-bridge#385', 'Conflicts', true]]);
    softOk(await js<boolean>(`!!document.querySelector('${P} [data-overview-row-item="others|stacks|stack:klang/seed-launcher#379"] .morning-detail svg.lucide-git-merge-conflict')`), 'the i18n header names its conflicts with the icon');
    softOk(await js<boolean>(`[...document.querySelectorAll('${section('decide')} .morning-row')].some(r=>r.querySelector('.morning-number')?.textContent==='#379' && !!r.querySelector('.morning-detail svg.lucide-git-merge-conflict'))`), 'the decision for #379 shows its conflicts');
    // Needs a decision: the reason in words, the age in its column.
    soft((await texts('decide')).slice(0, 2), ['#371 | fix: build the Icon Composer app icon on the mac runner | seed-launcher | Failing checks | 2 failed | 13 d', '#35316 | perf: keep unity’s terrain heights as 16-bit integers in the polygon navmesh | seed | No activity | 2 | passing | 13 d']);
    await linesComplete();
    await agesAligned('real6 1440');
    await noneTwice();
    await checksEverywhere();
    await stacked('real6 1440');
    await uncut('real6 1440');
    // Button icons by type, over every row the page shows now.
    const icons = await buttonIcons();
    for (const label of ['Re-review', 'Open', 'Remind', 'Close PR', 'Rerun']) softOk(icons.has(label), `the page shows a ${label} button`);
    soft(await js(`[...document.querySelectorAll('${P} .morning-actions button')].filter(b=>b.textContent.trim()==='Merge').length`), 0, 'nobody reviewed these merges: no Merge button anywhere');
    await js(`document.activeElement?.blur(); document.querySelector('${P} .overview-body').scrollTop = 0`);
    await dismissToasts();
    await both('real6-1440x1000');
    await js(`(()=>{const e=document.querySelector('${P} [data-overview-stack]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-80})()`);
    await both('real6-stacks-1440x1000');
    await js(`(()=>{const e=document.querySelector('${section('decide')}');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-200})()`);
    await both('real6-decide-1440x1000');
    await resize(760, 1000);
    await stacked('real6 760');
    await uncut('real6 760');
    softOk(await noSideways(), 'no sideways scrolling at 760');
    await linesComplete();
    await js(`document.querySelector('${P} .overview-body').scrollTop = 0`);
    await both('real6-760');
    await js(`(()=>{const e=document.querySelector('${P} [data-overview-stack]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-80})()`);
    await both('real6-stacks-760');
    await collapseStacks();
    await resize(1280);
    settle();

    step = 'real-7';
    // Screenshot 39 at its real volume, about 50 rows. Every briefing number equals the rows it links to; no merge
    // nobody reviewed is a row; stacks are one line each; the dots mark real changes only.
    await resize(1440, 1000);
    await js('document.activeElement?.blur(); window.fixtureOverview.real7()');
    await wait(`!!document.querySelector('${P} [data-overview-stack="stack:klang/service-payment-bridge#383"]') && document.querySelectorAll('${section('next')} .morning-row').length === 5 && !document.querySelector('${P} [data-overview-check="unknown"]')`);
    await collapseStacks();
    // The last visit sees this day: hide the Overview and show it again.
    await click(sidebar('queue'));
    await wait(`getComputedStyle(document.querySelector('${P} .overview')).display === 'none'`);
    await click(sidebar('overview'));
    await wait(`getComputedStyle(document.querySelector('${P} .overview')).display !== 'none' && !!document.querySelector('${P} [data-overview-row]')`);
    soft(await briefing(), '7 updated PRs (6 in one stack) are waiting on your review. 10 PRs can merge without review, 14 have failing checks, 4 have conflicts, and 1 needs to move. 7 PRs need a decision.');
    soft((await texts('next')).map((text) => text.split(' | ')[0]), ['#377', '#37286', '#35391', '#36100', '#36999'], 'Next up: the re-reviews, then fixes');
    soft(await js(`[...document.querySelectorAll('${section('next')} [data-quick-action]')].map(b=>b.textContent)`), ['Re-review', 'Re-review', 'Fix', 'Rerun', 'Rerun'], 'no merge nobody reviewed is a row');
    soft(await js(`document.querySelector('${section('next')} [data-overview-more-unreviewed]')?.textContent`), '10 ready to merge without review');
    soft(await js(`document.querySelector('${section('you')} .morning-empty')?.textContent`), 'Shown in Next up: #377 and #37286’s stack (6 PRs).');
    // Each briefing number links to the rows it counts, and equals them: the PRs those rows list, or the quiet line's number.
    const counts = await js<{ key: string; count: number }[]>(`[...document.querySelectorAll('${P} [data-briefing-count]')].map(b=>({key:b.dataset.briefingCount,count:Number(b.dataset.count)}))`);
    soft(counts.map((entry) => `${entry.key} ${entry.count}`), ['rereviews 7', 'unreviewed 10', 'failing 14', 'conflicts 4', 'rebase 1', 'decide 7']);
    for (const { key: name, count: expected } of counts) {
      await js(`document.querySelectorAll('${P} [data-overview-highlight]').forEach(e=>e.removeAttribute('data-overview-highlight')); document.activeElement?.blur()`);
      await js(`document.querySelector('${P} [data-briefing-count="${name}"]').click()`);
      // The rows are marked together, in one frame after the groups open, and focus goes to the first (OverviewPage).
      await wait(`document.querySelectorAll('${P} [data-overview-highlight]').length > 0 && !!document.activeElement?.closest('[data-overview-row-item]')`);
      const shown = await js<{ prs: number; line: number }>(`(()=>{const rows=[...document.querySelectorAll('${P} [data-overview-highlight]')];const prs=new Set(rows.flatMap(r=>(r.dataset.overviewPrs ?? '').split(' ').filter(Boolean)));const q=rows.find(r=>r.hasAttribute('data-overview-more-unreviewed'));return {prs:prs.size,line:q?Number(q.textContent.match(/^\\d+/)?.[0] ?? 0):0}})()`);
      soft(shown.prs + shown.line, expected, `briefing "${name}" = the rows it links to`);
    }
    await collapseStacks();
    await js(`document.activeElement?.blur(); document.querySelector('${P} .overview-body').scrollTop = 0`);
    // The pointer under Waiting on you focuses the rows it names.
    await click(`${section('you')} [data-overview-pointer="next"]`);
    await wait(`document.activeElement?.closest('${section('next')}') !== null`);
    // Stacks: one line each, the step and one action; a base nobody reviewed opens rather than merges.
    soft(await js(`document.querySelectorAll('${P} .morning-chain').length`), 0, 'stacks are one line until expanded');
    // All six stacks (a briefing link may have shown the last two already).
    await js(`document.querySelector('${P} [data-overview-row="others|stacks|more"]')?.click()`);
    await wait(`document.querySelectorAll('${P} [data-overview-stack]').length === 6`);
    soft(await js(`[...document.querySelectorAll('${P} .morning-stack-head')].map(${parts})`), [
      'fix: keep a construction’s blocking objects when their recheck fails | seed | 2 PRs · Merge #36948 (no review); 1 PR waits on it',
      'STACK: EPIC | seed-launcher | 4 PRs · Merge #376 (no review, no checks); 3 PRs wait on it',
      'fix: keep Steam and Epic orders out of Adyen refunds and paid-order effects | service-payment-bridge | 4 PRs · Merge #383 (no review); 3 PRs wait on it',
      'feat: move the launcher’s text into translation keys (i18n 1/3) | seed-launcher | 5 PRs · #379 has conflicts',
      'Wallet | seed | 2 PRs',
      'feat: show the player’s language in the account menu | web-seed-portal | 3 PRs · #1960 waits on review from lena',
    ]);
    // A base nobody reviewed opens rather than merges; Wallet's step is a Next up row, so it points there.
    soft(await js(`[...document.querySelectorAll('${P} .morning-stack-head [data-quick-action]')].map(b=>b.textContent)`), ['Open #36948', 'Open #376', 'Open #383', 'Open #379', 'next step in Next up', 'Remind']);
    // Wallet's next step is a Next up row: the line points there, with no second action.
    const wallet = 'others|stacks|stack:klang/seed#36100';
    soft(await rowText(wallet), 'Wallet | seed | 2 PRs');
    soft(await js(`[...document.querySelectorAll('${P} [data-overview-row-item="${wallet}"] [data-quick-action]')].map(b=>b.textContent)`), ['next step in Next up']);
    // Expanded: chain rows say repo#number, so #384 and #385 in two repositories are never ambiguous; an unnamed
    // stack's base shows its number alone.
    await expandStacks();
    const numbers = await js<string[]>(`[...document.querySelectorAll('${P} .morning-chain .morning-number')].map(e=>e.textContent)`);
    softOk(numbers.includes('service-payment-bridge#384') && numbers.includes('seed-launcher#384'), `#384 names its repository: ${numbers.join(', ')}`);
    soft(await js(`document.querySelector('${P} [data-overview-row-item="others|stacks|stack:klang/seed-launcher#379|${url('klang/seed-launcher', 379)}"] .morning-title-text')`), null, 'the base of a stack named by its title shows its number alone');
    await agesAligned('real7 1440');
    await noneTwice();
    await checksEverywhere();
    await linesComplete();
    await menusEverywhere('real7 1440');
    await stacked('real7 1440');
    await uncut('real7 1440');
    // Dots: none for a day the last visit saw; a new review request is one.
    soft(await js(`document.querySelectorAll('${P} .overview .pr-unread-dot').length`), 0, 'no dots for a day the last visit saw');
    await js('window.fixtureOverview.requestReview()');
    await wait(`!!document.querySelector('${row(`next|review|${url('klang/seed', 36997)}`)}')`);
    soft(await js(`[...document.querySelectorAll('${P} .overview .pr-unread-dot')].map(d=>d.closest('[data-overview-row-item]').dataset.overviewRowItem)`), [`next|review|${url('klang/seed', 36997)}`], 'one dot: the new review request');
    await collapseStacks();
    // A clean page for the screenshots: no marked rows, no PR preview left open by a focused row.
    await js(`document.querySelectorAll('${P} [data-overview-highlight]').forEach(e=>e.removeAttribute('data-overview-highlight'))`);
    await key('Escape');
    await js(`document.activeElement?.blur(); document.querySelector('${P} .overview-body').scrollTop = 0`);
    await unhover();
    await wait(`!document.querySelector('[data-slot=tooltip-content]')`);
    await dismissToasts();
    await both('real7-1440x1000');
    await js(`(()=>{const e=document.querySelector('${section('others')}');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-40})()`);
    await both('real7-others-1440x1000');
    await click(row('others|stacks|stack:klang/service-payment-bridge#383'));
    await wait(`!!document.querySelector('${P} [data-overview-stack="stack:klang/service-payment-bridge#383"] .morning-chain')`);
    await js(`document.activeElement?.blur(); (()=>{const e=document.querySelector('${P} [data-overview-stack="stack:klang/service-payment-bridge#383"]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-160})()`);
    await both('real7-stack-expanded-1440x1000');
    await js(`(()=>{const e=document.querySelector('${section('decide')}');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-120})()`);
    await both('real7-decide-1440x1000');
    await resize(760, 1000);
    await stacked('real7 760');
    await uncut('real7 760');
    softOk(await noSideways(), 'no sideways scrolling at 760');
    await js(`document.querySelector('${P} .overview-body').scrollTop = 0`);
    await both('real7-760');
    await js(`(()=>{const e=document.querySelector('${P} [data-overview-stack="stack:klang/service-payment-bridge#383"]');const b=e.closest('.overview-body');b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-120})()`);
    await both('real7-stack-expanded-760');
    await collapseStacks();
    await resize(1280);
    settle();

    step = 'one-overview';
    // The sidebar's Overview goes to the tab already showing it, rather than making a second one. Cmd-click still
    // opens a new tab, as it does for every sidebar entry.
    const tabsBefore = await tabCount();
    const selectedTab = `[...document.querySelectorAll('.workspace-tab')].findIndex(t=>t.querySelector('.workspace-tab-select[aria-selected=true]'))`;
    const overviewTab = await js<number>(selectedTab);
    await js(`document.querySelector('${sidebar('queue')}').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true,shiftKey:true}))`);
    await wait(`document.querySelectorAll('.workspace-tab').length === ${tabsBefore + 1} && ${selectedTab} !== ${overviewTab} && !!document.querySelector('${sidebar('overview')}')`);
    const queueTab = await js<number>(selectedTab);
    await click(sidebar('overview'));
    await wait(`${selectedTab} === ${overviewTab} && !!document.querySelector('${P} .overview [data-overview-row]')`);
    assert.equal(await tabCount(), tabsBefore + 1, 'no second Overview tab');
    await js(`document.querySelectorAll('.workspace-tab')[${queueTab}].querySelector('.workspace-tab-close').click()`);
    await wait(`document.querySelectorAll('.workspace-tab').length === ${tabsBefore} && ${selectedTab} >= 0 && !!document.querySelector('${P} .overview [data-overview-row]')`);

    step = 'new-tab-queue';
    // One Overview at a time by default: "+" beside the Overview opens the review queue, not a second Overview.
    const overviewShown = `(()=>{const o=document.querySelector('${P} .overview');return !!o && o.getClientRects().length > 0})()`;
    const overviewCurrent = `(document.querySelector('${sidebar('overview')}')?.getAttribute('aria-current') === 'page')`;
    const tabTitles = `[...document.querySelectorAll('.workspace-tab .workspace-tab-title')].map(t=>t.textContent.trim())`;
    const homeTab = await js<number>(selectedTab);
    await js(`document.querySelector('[aria-label="New tab"]').click()`);
    await wait(`document.querySelectorAll('.workspace-tab').length === ${tabsBefore + 1} && ${selectedTab} === ${tabsBefore} && !!document.querySelector('${sidebar('queue')}')`);
    await wait(`document.querySelector('${sidebar('queue')}')?.getAttribute('aria-current') === 'page'`);
    assert.equal(await js(overviewShown), false, 'the new tab shows the review queue');
    assert.equal(await js(overviewCurrent), false, 'the sidebar marks the review queue, not the Overview');
    await wait(`${tabTitles}.filter(t=>t==='Overview').length === 1`);
    // The sidebar's Overview goes back to the one Overview tab.
    await click(sidebar('overview'));
    await wait(`${selectedTab} === ${homeTab} && ${overviewShown}`);
    assert.equal(await tabCount(), tabsBefore + 1, 'no second Overview tab');
    await js(`document.querySelectorAll('.workspace-tab')[${tabsBefore}].querySelector('.workspace-tab-close').click()`);
    await wait(`document.querySelectorAll('.workspace-tab').length === ${tabsBefore}`);

    step = 'restore-one-overview';
    // Three plain queues saved before the Overview existed (no `overview` field) restore as one Overview, the active
    // tab, and two review queues. Each tab's title and sidebar follow what it shows.
    const plainHome = { account: '', filters: {}, savedView: false, savedQuery: '', viewId: null, muted: false, tab: 'summary', selected: null, scroll: 0 };
    const legacy = ['legacy-a', 'legacy-b', 'legacy-c'].map((id) => ({ id, title: 'Review queue', label: 'Queue', detail: '', section: 'queue', home: plainHome }));
    await js(`sessionStorage.setItem('fixture-workspace-tabs', ${JSON.stringify(JSON.stringify({ version: 1, active: 'legacy-b', tabs: legacy }))})`);
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview`);
    await wait(`document.querySelectorAll('.workspace-tab').length === 3 && ${selectedTab} === 1`, 600);
    await wait(`${overviewShown} && ${overviewCurrent}`, 600);
    const shows: boolean[] = [];
    for (const index of [0, 2, 1]) {
      await js(`document.querySelectorAll('.workspace-tab-select')[${index}].click()`);
      await wait(`${selectedTab} === ${index} && !!document.querySelector('${sidebar('queue')}') && (${overviewShown} === ${overviewCurrent})`, 600);
      // A late default lands with the queue it follows: read what the tab shows once the newest queue has rendered.
      await waitSettled(win.webContents, 'queue-shown');
      shows[index] = await js<boolean>(overviewShown);
      soft(await js(overviewCurrent), shows[index], `tab ${index}: the sidebar marks what the tab shows`);
    }
    soft(shows, [false, true, false], 'exactly one restored tab shows the Overview: the active one');
    await wait(`${tabTitles}.filter(t=>t==='Overview').length === 1`);
    soft(await js(`[...document.querySelectorAll('.workspace-tab-select')].filter(b=>b.getAttribute('aria-label').startsWith('Overview')).length`), 1, 'one tab title reads Overview');
    // From a queue tab, the sidebar's Overview switches to the restored Overview.
    await js(`document.querySelectorAll('.workspace-tab-select')[2].click()`);
    await wait(`${selectedTab} === 2 && !${overviewShown}`);
    await click(sidebar('overview'));
    await wait(`${selectedTab} === 1 && ${overviewShown}`);
    assert.equal(await tabCount(), 3, 'the sidebar switches tabs rather than making an Overview');
    settle();

    step = 'status-arrives';
    // GitHub has not answered yet: no saved status, and status reads wait. The Overview asks for every lane candidate
    // itself and says it is checking; rows that need status arrive with the answers, and focus stays put.
    await js('sessionStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview&overview-status=held`);
    // "Checking status of N PRs" while the reads have just started; "Status not checked for N PRs yet" once they take long.
    const statusPending = `${P} [data-overview-freshness="checking-status"], ${P} [data-overview-freshness="status-missing"]`;
    await wait(`!!document.querySelector('${statusPending}')`, 600);
    const own = [301, 302, 303, 304, 305, 306, 307, 311, 312, 331, 332, 333, 341, 342];
    const expected = [...own, ...Array.from({ length: 7 }, (_, i) => 321 + i)].map((n) => `/pull/${n}`);
    await wait(`(()=>{const r=window.fixtureOverview.requested();return ${JSON.stringify(expected)}.every(n=>r.some(u=>u.endsWith(n)))})()`);
    const checkingCount = `Number(document.querySelector('${statusPending}')?.textContent.match(/\\d+/)?.[0] ?? 0)`;
    await wait(`${checkingCount} === window.fixtureOverview.requested().length`);
    assert.match(await js<string>(`document.querySelector('${statusPending}').textContent`), /^(Checking status of \d+ PRs|Status not checked for \d+ PRs yet)$/);
    assert.equal(await js(`document.querySelectorAll('${P} [data-overview-status-line] .is-refreshing').length`), 0, 'status reads are not a spinner');
    // Review requests need no status; merges wait for it. Unknown checks read "checking…".
    assert.equal(await js(`[...document.querySelectorAll('${section('next')} [data-quick-action]')].filter(b=>b.textContent==='Merge').length`), 0);
    assert.ok(await js(`[...document.querySelectorAll('${P} [data-overview-check="unknown"]')].some(e=>e.textContent==='checking…')`), 'unknown checks say checking…');
    await js('window.fixtureOverview.real()');
    await wait(`${checkingCount} > 21`);
    const review321 = `next|review|${url('klang/engine', 321)}`;
    await wait(`!!document.querySelector('${row(review321)}')`);
    await js(`document.querySelector('${row(review321)}').focus()`);
    await capture('real-checking-1280-light');
    await js('window.fixtureOverview.answerStatus()');
    await wait(`!document.querySelector('${statusPending}')`);
    await wait(`document.querySelector('${P} [data-overview-freshness]')?.dataset.overviewFreshness === 'up-to-date'`);
    await wait(`document.querySelectorAll('${section('next')} .morning-row').length === 5 && [...document.querySelectorAll('${section('next')} [data-quick-action]')].filter(b=>b.textContent==='Merge').length === 2`);
    assert.equal(await focusedRow(), review321, 'focus stays while rows arrive');
    await js('document.activeElement?.blur()');
    await capture('real-filled-1280-light');
    // Merge is the PR header's split button (#542): a short confirmation opens beside it; the chevron picks a method.
    const mergeButton = `[...document.querySelectorAll('${section('next')} [data-quick-action]')].find(b=>b.textContent==='Merge')`;
    assert.ok(await js(`!!${mergeButton}.closest('.pr-merge-split')?.querySelector('[aria-label="Merge method"]')`), 'Merge has its method chevron');
    const writesBefore = (await writes()).length;
    await js(`${mergeButton}.click()`);
    await wait(`!!document.querySelector('.pr-merge-confirm [aria-label="Merge method"]')`);
    await capture('merge-confirm-1280-light');
    await js("[...document.querySelectorAll('.pr-merge-confirm button')].find(b=>b.textContent==='Cancel').click()");
    await wait("!document.querySelector('.pr-merge-confirm')");
    assert.equal((await writes()).length, writesBefore, 'Opening the confirmation writes nothing');
    // The chevron lists the repository's own methods: one it does not allow stays disabled, never swapped for another.
    await js(`${mergeButton}.closest('.pr-merge-split').querySelector('[aria-label="Merge method"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))`);
    const methodItem = (label: string) => `[...document.querySelectorAll('.pr-method-menu [role=menuitemradio]')].find(e=>e.textContent.startsWith(${JSON.stringify(label)}))`;
    await wait(`!!${methodItem('Squash and merge')} && !${methodItem('Squash and merge')}.hasAttribute('data-disabled')`);
    assert.ok(await js(`${methodItem('Rebase and merge')}.hasAttribute('data-disabled') && ${methodItem('Rebase and merge')}.textContent.includes('Not allowed')`), 'Rebase is not allowed in this repository');
    await js(`${methodItem('Create a merge commit')}.click()`);
    await wait(`document.querySelector('.pr-merge-confirm [name=merge-method]:checked')?.value==='MERGE'`);
    await js("[...document.querySelectorAll('.pr-merge-confirm button')].find(b=>b.textContent==='Cancel').click()");
    await wait("!document.querySelector('.pr-merge-confirm')");
    assert.equal((await writes()).length, writesBefore, 'Choosing a method writes nothing');

    step = 'freshness';
    const statusLine = `document.querySelector('${P} [data-overview-status-line]')`;
    const freshnessKind = `document.querySelector('${P} [data-overview-freshness]')?.dataset.overviewFreshness`;
    const spinners = `document.querySelectorAll('${P} [data-overview-status-line] .is-refreshing').length`;
    // An old PR list with no pass running is a problem with a fix. (The page no longer asks main for a sync on its own;
    // this fixture's home screen polls the queue every 4 s, so the request count says nothing here.)
    await js('window.fixtureOverview.setSync(2 * 3600000)');
    await wait(`${freshnessKind} === 'list-stale'`);
    // The status clock ticks on its own schedule, so the hours are not pinned.
    softOk(/^PR list last fully refreshed \dh ago$/.test(await js<string>(`document.querySelector('${P} [data-overview-freshness]').textContent`)), 'the old PR list says how old');
    soft(await js(`document.querySelector('${P} [data-overview-freshness-action]')?.textContent`), 'Refresh');
    // A long background pass: up to date, with a quiet progress note, never "Updating…" or a spinner.
    await js("window.fixtureOverview.setSync(14 * 60000, 'checking', { progress: { done: 120, total: 273 } })");
    await wait(`document.querySelector('${P} [data-overview-progress]')?.textContent === 'Refreshing PR list · 120 of 273'`);
    soft(await js(freshnessKind), 'up-to-date', 'a slow pass leaves the page up to date');
    soft(await js(spinners), 0, 'the background pass shows no spinner');
    softOk(!(await js<string>(`${statusLine}.textContent`)).includes('Updating'), 'never "Updating…"');
    softOk((await js<string>(`document.querySelector('${P} [data-overview-progress]').title`)).includes('re-reads every PR in the background'), 'the note explains itself');
    await js("window.fixtureOverview.setSync(14 * 60000, 'checking')");
    await wait(`document.querySelector('${P} [data-overview-progress]')?.textContent === 'Refreshing PR list…'`);
    await capture('freshness-background-1280-light');
    // The reader's refresh: a spinner at once, until the pass's first results, then the progress note.
    await js('window.fixtureOverview.setSync(60000)');
    await wait(`${freshnessKind} === 'up-to-date' && !document.querySelector('${P} [data-overview-progress]')`);
    const asked = (await js<boolean[]>('window.fixtureOverview.discoveries')).length;
    await click(`${P} [aria-label="Refresh overview"]`);
    await wait(`${spinners} === 1 && ${statusLine}.textContent === 'Refreshing…'`);
    softOk(await js<boolean>(`window.fixtureOverview.discoveries.slice(${asked}).includes(true)`), 'Refresh forces a pass');
    // The pass's progress has been read and shown: the spinner is still there.
    await afterSnapshot("window.fixtureOverview.setSync(60000, 'checking', { requested: true, progress: { done: 0, total: 273 } })");
    soft(await js(spinners), 1, 'the spinner stays until the first results');
    await js("window.fixtureOverview.setSync(60000, 'checking', { requested: true, progress: { done: 5, total: 273 } })");
    await wait(`${spinners} === 0 && document.querySelector('${P} [data-overview-progress]')?.textContent === 'Refreshing PR list · 5 of 273'`);
    // Rate limit and offline name the problem; offline offers Retry.
    await js(`window.fixtureOverview.setSync(60000, 'paused', { retryAt: Date.now() + 20 * 60000 })`);
    await wait(`${freshnessKind} === 'rate-limited'`);
    softOk((await js<string>(`${statusLine}.textContent`)).startsWith('GitHub rate limit · showing saved data until '), 'the rate limit says until when');
    await js(`window.fixtureOverview.setSync(60000, 'error', { reason: 'unreachable' })`);
    await wait(`${freshnessKind} === 'offline'`);
    soft(await js(`document.querySelector('${P} [data-overview-freshness]').textContent`), 'Could not reach GitHub · showing saved data');
    soft(await js(`document.querySelector('${P} [data-overview-freshness-action]')?.textContent`), 'Retry');
    const retries = (await js<boolean[]>('window.fixtureOverview.discoveries')).length;
    await click(`${P} [data-overview-freshness-action="retry"]`);
    await wait(`window.fixtureOverview.discoveries.slice(${retries}).includes(true)`);
    await js('window.fixtureOverview.setSync(60000)');
    await wait(`${freshnessKind} === 'up-to-date'`);
    settle();

    step = 'team-requests-note';
    // Team review requests on, and a sign-in GitHub reports without read:org: GitHub hides the organization's teams,
    // so Waiting on you says the team requests may be incomplete. Once, quietly, with Sign in again and Not now.
    await js('sessionStorage.clear();localStorage.clear()');
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?overview&team-requests`);
    await wait(`!!document.querySelector('${P} .morning [data-overview-row]')`, 600);
    const teamNote = `${section('you')} [data-team-requests-note="overview"]`;
    soft(await js(`!!document.querySelector('${teamNote}')`), false, 'a sign-in with read:org gets no note');
    await js("window.setFixtureGitHubScopes(['repo','workflow'])");
    await wait(`!!document.querySelector('${teamNote}')`);
    soft(
      await js(`document.querySelector('${teamNote} p').textContent`),
      'Team review requests may be incomplete: Gnosis can’t read your organization’s teams. Sign in again to allow it.'
    );
    soft(await js(`document.querySelectorAll('${P} [data-team-requests-note]').length`), 1, 'one note on the Overview');
    soft(await js(`[...document.querySelectorAll('${teamNote} button')].map(b=>b.textContent.trim())`), ['Sign in again', 'Not now']);
    await capture('team-requests-note-1280-light');
    await click(`${teamNote} button:last-child`);
    await wait(`!document.querySelector('${teamNote}')`);
    soft(await js("localStorage.getItem('gnosis:github-scope-prompt-dismissed:oddur:team-requests:overview')"), '["read:org"]', 'Not now is kept per surface');
    await js("window.setFixtureGitHubScopes(['repo','read:org','workflow'])");
    settle();

    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    if (misses.length) console.error(`Mismatches:\n${misses.join('\n')}`);
    await capture(`failure-${step}`).catch(() => undefined);
    win.destroy();
    app.exit(1);
  }
});
