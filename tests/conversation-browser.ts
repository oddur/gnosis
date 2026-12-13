import { loadWorkbenchPage, waitForWorkbenchQueue, waitSettled, captureStill, screenshotsEnabled } from './workbench-ready';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
app.disableHardwareAcceleration();

/**
 * The Conversation page (#418): Summary and Feedback as one page. A band with merge readiness above the timeline and a
 * pinned details column; the description leads the timeline; at 1280×800 the first feedback starts above the fold;
 * below 1100px the details become a strip. With GNOSIS_FEEDBACK_INLINE_SHOTS set, screenshots print as
 * `FISHOT <name> <base64 PNG>` lines.
 */
const shots = process.env.GNOSIS_FEEDBACK_INLINE_SHOTS;
/** With GNOSIS_SUMMARY_SHOTS set, the suite only captures a richer Summary page (pushes over several days, reviews, a
 * bot, comments) at 1440 and 1024px in both themes, printed as `SUMSHOT <name> <base64 PNG>` lines, and exits. */
const summaryShots = process.env.GNOSIS_SUMMARY_SHOTS;
void app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: true, webPreferences: { backgroundThrottling: false } });
  const errors: string[] = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' && !message.includes('ResizeObserver')) errors.push(message);
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wait = async (code: string) => {
    for (let n = 0; n < 300; n++) {
      if (await js(code)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(40);
    }
    throw Error(`Timeout: ${code}\n${errors.join('\n')}\n${await js<string>('document.body.innerText.slice(-3000)')}`);
  };
  const click = (label: string) =>
    js(`(()=>{const b=[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
  /**
   * Resizes the window (and zooms the page) and waits until the page has the size the window got. The size is read
   * again on every poll: on X11 the window takes it later, and Electron first reports the old one, so a size read once
   * could be the old size and pass at once. There (Linux CI, no window manager) the window gets the size asked for; a
   * Windows or macOS screen may clamp it, and Electron reports the clamped size at once.
   */
  const sized = async (width: number, height: number, zoom = 1) => {
    win.setContentSize(width, height);
    if (win.webContents.getZoomFactor() !== zoom) win.webContents.setZoomFactor(zoom);
    for (let i = 0; ; i++) {
      const [w, h] = win.getContentSize();
      const taken = process.platform !== 'linux' || (w === width && h === height);
      if (taken && (await js<boolean>(`Math.abs(innerWidth-${w / zoom})<=1&&Math.abs(innerHeight-${h / zoom})<=1`))) return;
      if (i >= 400) throw Error(`The page did not take ${width}×${height} at ${zoom}x: window ${w}×${h}, page ${await js<string>('innerWidth+"×"+innerHeight')}`);
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  /** `sized`, then the timeline has measured its rows. */
  const resize = async (width: number, height: number) => {
    await sized(width, height);
    await timeline();
  };
  /** The timeline has measured the rows on screen; a page without one has nothing to wait for. */
  const timeline = async () => {
    if (await js('!!document.querySelector(".feedback-timeline")')) await waitSettled(win.webContents, 'feedback-timeline');
  };
  const capture = async (name: string, sizes: [number, number][], prepare?: () => Promise<unknown>) => {
    if (!shots && !screenshotsEnabled()) return;
    for (const [width, height] of sizes) {
      await resize(width, height);
      await prepare?.();
      await timeline();
      for (const dark of [false, true]) {
        await js(`document.documentElement.classList.toggle('dark',${dark})`);
        await timeline();
        const title = `${name}-${width}x${height}-${dark ? 'dark' : 'light'}`;
        // The compositor can still be showing the previous theme after computed styles change.
        // Check a plain area of the tab strip before saving this frame.
        let frame = await captureStill(win);
        for (let attempt = 0; ; attempt++) {
          const { width } = frame.getSize();
          const pixel = frame.crop({ x: Math.floor(width / 2), y: 4, width: 1, height: 1 }).toBitmap();
          if ((pixel[1] < 128) === dark) break;
          if (attempt === 30) throw Error(`The ${title} theme did not paint`);
          await sleep(40); // timing-ok: poll for the requested theme
          frame = await win.webContents.capturePage();
        }
        const png = frame.toPNG();
        if (shots) console.log(`FISHOT ${title} ${png.toString('base64')}`);
        if (screenshotsEnabled()) {
          const dir = path.resolve('.impeccable/review/conversation');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, `${title}.png`), png);
        }
      }
    }
    await js("document.documentElement.classList.remove('dark')");
    await resize(1280, 800);
  };
  const all: [number, number][] = [[1280, 800], [1600, 900], [760, 800]];
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&checks&summary-sidebar`);
    await waitForWorkbenchQueue(win.webContents);
    // A single PR with a short conversation: a review, a code thread and a PR comment.
    await js(String.raw`(async()=>{
      const q=await window.electronAPI.workbenchQueue();
      const single=q.items.find(i=>i.subject.kind==='pr'&&i.subject.title.includes('Fix reconnect'));const m=single.subject.members[0];window.singleUrl=m.url;
      const at=minutes=>new Date(Date.parse('2026-11-12T09:00:00Z')+minutes*60000).toISOString();
      const c=(id,login,minutes,body,extra={})=>({id,body,author:{login,avatarUrl:''},createdAt:at(minutes),updatedAt:at(minutes),url:m.url+'#'+id,...extra});
      const data={headSha:m.headSha,baseSha:m.baseSha,checkedAt:Date.now(),threads:[{id:'t-1',path:'src/transport.ts',line:12,startLine:null,diffSide:'RIGHT',isResolved:false,isOutdated:false,viewerCanResolve:true,viewerCanUnresolve:false,
        comments:[c('tc1','maya',10,'Shutdown can race the reconnect timer. Can the timer check the closed flag first?',{diffHunk:'@@ -10,2 +10,3 @@\n const timer = setTimeout(reconnect, delay);\n const closed = false;\n+if (closed) return;'})]}],
        feedback:{comments:[c('pc1','sam',30,'Can you add the shutdown order to the description?')],reviews:[{...c('r1','maya',12,'One race remains in shutdown.'),state:'CHANGES_REQUESTED',submittedAt:at(12)}],requestedReviewers:['sam'],viewerCanUpdate:true,state:'OPEN',
        events:[{kind:'commit',id:'k1',at:at(-30),sha:'a1b2c3d4e5f6',message:'Guard the reconnect timer',author:'oddur'}]}};
      if(${JSON.stringify(!!summaryShots)}){
        const day=d=>-d*1440;
        data.feedback.events=[
          {kind:'commit',id:'k0',at:at(day(12)),sha:'9f8e7d6c5b4a',message:'Keep queued messages in the outbox',author:'oddur'},
          {kind:'commit',id:'k0b',at:at(day(12)+5),sha:'1a2b3c4d5e6f',message:'Replay the outbox after reconnecting',author:'oddur'},
          {kind:'review-requested',id:'rr1',at:at(day(12)+9),actor:'oddur',reviewer:'maya'},
          {kind:'commit',id:'k1',at:at(-30),sha:'a1b2c3d4e5f6',message:'Guard the reconnect timer',author:'oddur'},
          {kind:'commit',id:'k2',at:at(-25),sha:'b2c3d4e5f6a7',message:'test: cover a slow reconnect',author:'oddur'},
          {kind:'force-push',id:'fp1',at:at(40),actor:'oddur',before:'a1b2c3d4e5f6',after:'c3d4e5f6a7b8'}];
        data.feedback.comments.push(c('pc0','lena',day(11),'Does the outbox survive an app restart, or only a transport swap? A restart would need the queue on disk.'));
        data.feedback.comments.push(c('bot1','ci-reporter[bot]',day(11)+30,'Coverage: 84.2% (+0.4%)',{author:{login:'ci-reporter[bot]',avatarUrl:'',__typename:'Bot'}}));
        data.feedback.reviews.push({...c('r0','lena',day(10),'The approach reads well. Two small notes on naming.'),state:'COMMENTED',submittedAt:at(day(10))});
      }
      window.electronAPI.getCachedReviewThreads=async url=>url===m.url?structuredClone(data):undefined;
      const read=window.electronAPI.getReviewThreads;
      window.electronAPI.getReviewThreads=async (url,...rest)=>url===m.url?structuredClone(data):read(url,...rest);
    })()`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await wait("!!document.querySelector('.feedback-entry[data-feedback-id=\"t-1\"]') || !!document.querySelector('.feedback-entry[data-entry-type=description]')");
    await wait("[...document.querySelectorAll('.pr-overview-tabs [role=tab] .pr-tab-label')].map(t=>t.dataset.label).join()==='Conversation,Changes,Commits,Checks,Explanation,Local notes'");
    if (summaryShots) {
      await wait("!!document.querySelector('.conversation-sidebar') && !!document.querySelector('.feedback-entry[data-entry-type=day]')");
      const settle = async (width: number, height: number) => {
        win.setContentSize(width, height);
        await wait(`innerWidth===${width}`);
        await js('document.fonts.ready');
        await wait("document.querySelector('img[alt=\"Reconnect flow\"]')?.naturalWidth>0");
      };
      const pageScroll = (to: string) => js(`(()=>{const p=document.querySelector('[data-feedback-scroller]');p.scrollTop=0;p.scrollTop=${to}})()`);
      const timelineTop = "document.querySelector('.feedback-toolbar').getBoundingClientRect().top-document.querySelector('[data-feedback-scroller]').getBoundingClientRect().top-8";
      // The type in use per region: size, weight and a sample, so a pass can compare tiers in numbers too.
      const audit = String.raw`(()=>{const regions=[['header','.pr-overview-header, .pr-overview-heading'],['tabs','.pr-overview-tabs'],['band','.conversation-band'],['description','.conversation-description'],['bar','.feedback-toolbar'],['timeline','.feedback-timeline'],['sidebar','.conversation-sidebar']];
        const out={};for(const el of document.querySelectorAll('body *')){if(!el.checkVisibility())continue;const text=[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).join(' ').trim();if(!text)continue;
          const region=regions.find(([,s])=>el.closest(s));if(!region)continue;const cs=getComputedStyle(el);const key=region[0]+' '+cs.fontSize+' '+cs.fontWeight;(out[key]??=new Set()).add(text.slice(0,28));}
        return Object.entries(out).map(([k,v])=>k+' :: '+[...v].slice(0,6).join(' | ')).sort().join('\n')})()`;
      for (const [width, height] of [[1440, 900], [1024, 768]]) {
        await settle(width, height);
        if (width === 1440) {
          await pageScroll(timelineTop);
          await waitSettled(win.webContents, 'feedback-timeline');
          console.log(`SUMTYPE\n${await js<string>(audit)}`);
        }
        for (const dark of [false, true]) {
          // Wait for the page to re-theme: the toolbar's computed background changes when the theme does.
          const surface = "getComputedStyle(document.querySelector('.feedback-toolbar')).backgroundColor";
          const before = await js<string>(surface);
          const switching = await js<boolean>(`document.documentElement.classList.contains('dark')!==${dark}`);
          await js(`document.documentElement.classList.toggle('dark',${dark})`);
          if (switching) await wait(`${surface}!==${JSON.stringify(before)}`);
          for (const [part, to] of [['top', '0'], ['timeline', timelineTop]] as const) {
            await pageScroll(to);
            await waitSettled(win.webContents, 'feedback-timeline');
            console.log(`SUMSHOT ${part}-${width}-${dark ? 'dark' : 'light'} ${(await win.webContents.capturePage()).toPNG().toString('base64')}`);
          }
        }
      }
      app.exit(errors.filter((e) => !e.includes('favicon')).length ? 1 : 0);
      return;
    }
    await wait("!!document.querySelector('.conversation-sidebar') && !!document.querySelector('.feedback-entry[data-feedback-id]')");
    // The description leads, and the first feedback starts above the fold of a 1280×800 laptop.
    const first = await js<{ type: string; feedbackTop: number; height: number; parts: unknown }>(`(()=>{const rows=[...document.querySelectorAll('.feedback-entry')].sort((a,b)=>a.dataset.index-b.dataset.index).filter(e=>e.dataset.entryType!=='day');
      const f=rows.find(e=>e.dataset.feedbackId);const r=s=>{const e=document.querySelector(s);if(!e)return null;const b=e.getBoundingClientRect();return [Math.round(b.top),Math.round(b.height)]};
      return {type:rows[0].dataset.entryType,feedbackTop:f.getBoundingClientRect().top,height:innerHeight,parts:{content:r('.pr-summary-content'),band:r('.conversation-band'),bar:r('.feedback-toolbar'),rows:rows.slice(0,4).map(e=>[e.dataset.entryType,Math.round(e.getBoundingClientRect().top),Math.round(e.getBoundingClientRect().height)])}}})()`);
    if (shots) {
      console.log(`FISHOT fold-check ${(await win.webContents.capturePage()).toPNG().toString('base64')}`);
    }
    assert.equal(first.type, 'description', 'The timeline opens with the PR-opened event');
    // The description is its own section under the timeline's bar; the opened event is one line with no body (#418).
    const description = await js<{ section: boolean; below: boolean; inTimeline: boolean; body: boolean; text: string }>(`(()=>{const d=document.querySelector('.conversation-description .pr-description'),bar=document.querySelector('.feedback-toolbar');
      const opened=[...document.querySelectorAll('.feedback-entry[data-entry-type=description]')][0];
      return {section:!!d,below:!!d&&document.querySelector('.conversation-description').getBoundingClientRect().top>=bar.getBoundingClientRect().bottom-1,inTimeline:!!document.querySelector('.feedback-timeline .pr-description'),body:!!opened?.querySelector('.timeline-content'),text:opened?.querySelector('.timeline-title')?.textContent??''}})()`);
    assert.ok(description.section && description.below && !description.inTimeline, `The description is a section under the bar: ${JSON.stringify(description)}`);
    assert.ok(!description.body && /opened this PR/.test(description.text), `The opened event is one line: ${JSON.stringify(description)}`);
    // The description shows whole (#418): the discussion follows straight after it. With a short description
    // the first feedback still starts above the fold at 1280×800; a long one pushes the timeline down instead.
    const descriptionHeight = await js<number>("document.querySelector('.conversation-description .feedback-entry-body').getBoundingClientRect().height");
    if (descriptionHeight <= 160)
      assert.ok(first.feedbackTop < first.height - 40, `A short description keeps the first feedback above the fold: ${JSON.stringify(first)}`);
    const whole = await js<{ clipped: boolean; toggle: boolean; gap: number }>(`(()=>{const body=document.querySelector('.conversation-description .feedback-entry-body');const sec=document.querySelector('.conversation-description');const bar=document.querySelector('.feedback-timeline');
      return {clipped:body.scrollHeight>body.clientHeight+1,toggle:!!document.querySelector('.feedback-description-toggle'),gap:Math.round(bar.getBoundingClientRect().top-sec.getBoundingClientRect().bottom)}})()`);
    assert.ok(!whole.clipped && !whole.toggle && whole.gap >= 0, `The whole description, then the timeline: ${JSON.stringify(whole)}`);
    assert.match(await js<string>("document.querySelector('.conversation-sidebar').textContent"), /Reviewers.*maya.*Changes requested.*sam.*Review requested/s);
    await capture('single-pr', all);
    // Files changed by kind of work: the count, one row per category with its files and lines, Skip reading on
    // generated files and lockfiles; a row opens to its files, and a file opens in Changes.
    const ACTIVE = '.workspace-panel[data-workspace-active=true]';
    const CATEGORIES = `${ACTIVE} [data-file-categories]`;
    await wait(`document.querySelectorAll('${CATEGORIES} .file-category').length===6`);
    assert.equal(await js(`document.querySelector('${CATEGORIES} h2').textContent`), '11 files changed');
    assert.deepEqual(
      await js(`[...document.querySelectorAll('${CATEGORIES} .file-category')].map(li=>[li.dataset.category,li.querySelector('.file-category-name').textContent,li.querySelector('.file-category-count').textContent,li.querySelector('.diff-stats').textContent])`),
      [
        ['implementation', 'Implementation', '4', '+4−4'],
        ['tests', 'Tests', '1', '+40−0'],
        ['agent', 'Agent guidance', '2', '+15−1'],
        ['docs', 'Documentation', '1', '+6−2'],
        ['build', 'Build & dependencies', '2', '+5−1'],
        ['generated', 'Generated & lockfiles', '1', '+1−1'],
      ],
      'Each category counts its files and lines'
    );
    assert.equal(await js(`document.querySelector('${CATEGORIES} [data-category=generated] .file-category-skip')?.textContent ?? null`), 'Skip reading');
    assert.equal(await js(`document.querySelectorAll('${CATEGORIES} .file-category-files').length`), 0, 'Categories start closed');
    await js(`document.querySelector('${CATEGORIES} [data-category=agent] .file-category-toggle').click()`);
    await wait(`document.querySelector('${CATEGORIES} [data-category=agent] .file-category-toggle').getAttribute('aria-expanded')==='true'`);
    assert.deepEqual(await js(`[...document.querySelectorAll('${CATEGORIES} [data-category=agent] .file-category-path')].map(e=>e.textContent)`), ['.cursorrules', '.claude/settings.json']);
    await js(`[...document.querySelectorAll('${CATEGORIES} [data-category=agent] .file-category-file')].find(b=>b.textContent==='.cursorrules').click()`);
    await wait(`document.querySelector('${ACTIVE} .pr-overview-tabs [data-state=active]')?.textContent==='Changes' && (()=>{const s=document.querySelector('${ACTIVE} .commit-diff-stream'),r=document.querySelector('${ACTIVE} .commit-stream-row[data-file=".cursorrules"]');if(!s||!r)return false;const a=s.getBoundingClientRect(),b=r.getBoundingClientRect();return b.top<a.bottom&&b.bottom>a.top})()`);
    await click('Conversation');
    await wait(`document.querySelector('${ACTIVE} .pr-overview-tabs [data-state=active]')?.textContent==='Conversation' && !!document.querySelector('${CATEGORIES}')`);
    // The checks block is one link into Checks, in the one checks model (#690); the branch says how far behind its base it is.
    await wait(`!!document.querySelector('${ACTIVE} [data-checks-tally]')`);
    assert.match(await js<string>(`document.querySelector('${ACTIVE} [data-checks-tally]').textContent`), /^\d+ of \d+ passed · \d+ failing/);
    assert.equal(await js(`document.querySelector('${ACTIVE} [data-checks-tally]').tagName`), 'BUTTON', 'The checks block is a link into Checks, not a list of its own');
    await wait(`document.querySelector('${ACTIVE} [data-base-freshness]')?.textContent==='Up to date with main'`);
    // Scrolled mid-timeline: the bar and the details column stay pinned.
    // Into the timeline, past the whole description, so the bar is pinned.
    await js("(()=>{const p=document.querySelector('[data-feedback-scroller]');p.scrollTop=0;p.scrollTop=document.querySelector('.feedback-timeline').getBoundingClientRect().top-p.getBoundingClientRect().top+300})()");
    await timeline();
    const pinned = await js<{ page: number; bar: number; side: number }>("(()=>{const p=document.querySelector('[data-feedback-scroller]').getBoundingClientRect().top;return {page:p,bar:document.querySelector('.feedback-toolbar').getBoundingClientRect().top,side:document.querySelector('.conversation-side').getBoundingClientRect().top}})()");
    // The details column pins only beside the timeline. A window the screen clamps below 1100px (the 1024px Windows
    // runner) shows the details as a strip above it instead, which scrolls with the page (checked at 760px below).
    const beside = await js<boolean>("(()=>{const side=document.querySelector('.conversation-sidebar').getBoundingClientRect(),main=document.querySelector('.conversation-main').getBoundingClientRect();return side.left>=main.right-1})()");
    assert.ok(Math.abs(pinned.bar - pinned.page) <= 12 && (!beside || Math.abs(pinned.side - pinned.page) <= 20), `Pinned while scrolling: ${JSON.stringify({ ...pinned, beside })}`);
    await capture('scrolled-pinned', [[1280, 800], [1600, 900]], () => js("(()=>{const p=document.querySelector('[data-feedback-scroller]');p.scrollTop=0;p.scrollTop=document.querySelector('.feedback-timeline').getBoundingClientRect().top-p.getBoundingClientRect().top+300})()"));
    // Narrow: the details become a strip above the timeline.
    await resize(760, 800);
    const strip = await js<{ position: string; above: boolean; overflow: boolean }>("(()=>{const s=document.querySelector('.conversation-side'),m=document.querySelector('.conversation-main');return {position:getComputedStyle(s).position,above:s.getBoundingClientRect().bottom<=m.getBoundingClientRect().top+1,overflow:document.documentElement.scrollWidth>innerWidth||(()=>{const p=document.querySelector('[data-feedback-scroller]');return getComputedStyle(p).overflowX!=='hidden'&&p.scrollWidth>p.clientWidth+1})()}})()");
    const wide = await js<string>("(()=>{const p=document.querySelector('[data-feedback-scroller]');const r=p.getBoundingClientRect().right;return JSON.stringify([...p.querySelectorAll('*')].filter(e=>e.getBoundingClientRect().right>r+1&&e.checkVisibility()).slice(0,6).map(e=>e.tagName+'.'+String(e.className).slice(0,50)+':'+Math.round(e.getBoundingClientRect().right)))})()");
    assert.ok(strip.position === 'static' && strip.above && !strip.overflow, `The details collapse to a strip at 760px: ${JSON.stringify(strip)} ${wide}`);
    await js("document.querySelector('[data-feedback-scroller]').scrollTop=0");
    await timeline();
    assert.ok(await js("document.querySelector('.conversation-description').getBoundingClientRect().top < innerHeight - 36"), 'The narrow strip leaves room for the description');
    await capture('narrow', [[760, 800]]);
    await resize(1280, 800);
    // Both layouts read the same PR. List previews never mount a second thread editor.
    const mode = (name: string) => `document.querySelector('.conversation-layout [aria-label="${name}"]')`;
    assert.equal(await js(`${mode('Timeline')}.getAttribute('aria-pressed')`), 'true');
    await js(`${mode('Inbox')}.click()`);
    const selected = (id: string) => `!!document.querySelector('[data-discussion="${id}"][aria-current=true]') && !!document.querySelector('.feedback-entry[data-feedback-id="${id}"]')`;
    await wait(selected('pc1'));
    await timeline();
    assert.equal(await js("document.querySelectorAll('.feedback-entry').length"), 1);
    await js("document.querySelector('.feedback-message-footer button').click()");
    await wait("!!document.querySelector('.feedback-reply-form textarea')");
    await js(`(()=>{const e=document.querySelector('.feedback-reply-form textarea');e.value='Only for Sam';e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await js("document.querySelector('[data-discussion=t-1]').click()");
    await wait(selected('t-1'));
    await timeline();
    assert.equal(await js("!!document.querySelector('.feedback-reply-form textarea')"), false);
    await wait("document.querySelector('[data-discussion=pc1]').textContent.includes('Draft')");
    await capture('inbox', [[1280, 800], [760, 800]]);
    await resize(760, 800);
    await js(`(()=>{const e=document.querySelector('.conversation-inbox select');e.value=e.options[0].value;e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await wait(`${selected('pc1')} && document.querySelector('.feedback-reply-form textarea')?.value==='Only for Sam'`);
    await resize(1280, 800);
    await capture('inbox-reply', [[1280, 800]]);
    await js(`${mode('Timeline')}.click()`);
    await wait(`${mode('Timeline')}.getAttribute('aria-pressed')==='true' && document.querySelector('.feedback-entry[data-feedback-id=pc1] textarea')?.value==='Only for Sam'`);
    await timeline();
    // An old Feedback link opens Conversation at its thread.
    await js(`window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'pr',pr:{host:'github.com',owner:'klang',repo:'engine',number:Number(window.singleUrl.split('/').pop())},tab:'feedback',threadId:'t-1'}}))`);
    await wait("document.querySelector('.workspace-panel[data-workspace-active=true] .pr-overview-tabs [aria-selected=true]')?.textContent==='Conversation' && document.querySelector('.workspace-panel[data-workspace-active=true] .feedback-entry[aria-current=true]')?.dataset.feedbackId==='t-1'");
    // A stack: its merge plan and PRs above the timeline.
    await click('Review queue');
    await wait("!!document.querySelector('.queue-list')");
    await js("document.querySelector('.queue-item .queue-disclosure').closest('.queue-item').querySelector('.queue-row-main').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await wait("!!document.querySelector('.workspace-panel[data-workspace-active=true] .conversation-band .stack-overview')");
    await capture('stack', all, () => js("document.querySelector('.workspace-panel[data-workspace-active=true] [data-feedback-scroller]').scrollTop=0"));
    // A PR of the stack: the rail lists the stack top first with each PR's status, marks the shown PR Current, ends on the
    // base branch, and a node opens its PR as the stack menu does.
    await js(`document.querySelector('${ACTIVE} .stack-overview-member[data-pr-url$="/121"] .stack-member-title > button:not(.entity-badge)').click()`);
    await wait(`document.querySelector('${ACTIVE} .pr-overview-heading h1')?.textContent.includes('Route worker') && !!document.querySelector('${ACTIVE} [data-stack-rail]')`);
    const rail = `[...document.querySelectorAll('${ACTIVE} [data-stack-rail] .stack-rail-node[data-pr-url]')].map(li=>[li.dataset.prUrl.split('/').pop(),li.getAttribute('aria-current')??'',li.querySelector('[data-stack-rail-status]').dataset.stackRailStatus].join('|')).join(' ; ')`;
    const expected = '122||Checks passed, Approved ; 121|page|Checks running, Changes requested ; 120||Checks failing, Waiting on your review, Merge conflicts';
    // Status reads arrive after the PR opens; a timeout prints what the rail showed.
    await wait(`(${rail})===${JSON.stringify(expected)}`).catch(async (error: unknown) => {
      throw Error(`The stack rail shows: ${await js<string>(rail)}\n${String(error)}`);
    });
    assert.equal(await js(`document.querySelector('${ACTIVE} [data-stack-rail] [aria-current=page] .stack-rail-current')?.textContent`), 'Current');
    assert.equal(await js(`document.querySelector('${ACTIVE} [data-stack-rail] .stack-rail-base .stack-rail-branch').textContent`), 'main');
    assert.match(await js<string>(`document.querySelector('${ACTIVE} [data-stack-rail] [data-pr-url$="/120"] .stack-rail-open').getAttribute('aria-label')`), /^#120 Introduce a bounded command queue\. Checks failing, Waiting on your review, Merge conflicts$/);
    await capture('stack-rail', [[1280, 800]]);
    await js(`document.querySelector('${ACTIVE} [data-stack-rail] [data-pr-url$="/122"] .stack-rail-open').click()`);
    await wait(`document.querySelector('${ACTIVE} .pr-overview-heading h1')?.textContent.includes('adaptive batching') && document.querySelector('${ACTIVE} [data-stack-rail] [aria-current=page]')?.dataset.prUrl.endsWith('/122')`);
    // The narrow strip sits above the timeline: the rail and the files fold to one line each and the failing checks
    // stay beside the timeline, so the description still starts in view. A fold opens in place.
    await resize(760, 800);
    const RAIL_TOGGLE = `${ACTIVE} [data-stack-rail] .sidebar-strip-toggle`;
    await wait(`!!document.querySelector('${RAIL_TOGGLE}')?.checkVisibility() && !!document.querySelector('${ACTIVE} [data-file-categories] .sidebar-strip-toggle')?.checkVisibility()`);
    // The description's top in the scroll area at scrollTop 0, with this PR's blocks as they are and with them taken
    // out (what the strip held before them), and every strip block's height for the log.
    const fold = `(()=>{const p=document.querySelector('${ACTIVE} [data-feedback-scroller]');p.scrollTop=0;const d=document.querySelector('${ACTIVE} .conversation-description');
      const top=()=>Math.round(d.getBoundingClientRect().top-p.getBoundingClientRect().top);const shown=top();
      const style=document.createElement('style');style.textContent='${ACTIVE} :is([data-stack-rail],[data-file-categories],[data-checks-tally],[data-base-freshness]){display:none!important}';
      document.head.append(style);const without=top();style.remove();
      const h=e=>Math.round(e.getBoundingClientRect().height);
      return {rail:document.querySelector('${ACTIVE} [data-stack-rail] .stack-rail-list').checkVisibility(),files:!!document.querySelector('${ACTIVE} [data-file-categories] [data-strip-body]')?.checkVisibility(),
        failing:document.querySelectorAll('${ACTIVE} .conversation-sidebar .checks-tally-failing').length>0,top:shown,without,height:p.clientHeight,
        blocks:{band:h(document.querySelector('${ACTIVE} .conversation-band')),side:h(document.querySelector('${ACTIVE} .conversation-side')),
          sections:[...document.querySelectorAll('${ACTIVE} .conversation-sidebar > section')].map(e=>(e.dataset.field??e.className.split(' ')[0])+':'+h(e)+'@'+Math.round(e.getBoundingClientRect().top-p.getBoundingClientRect().top))}}})()`;
    const folded = await js<{ rail: boolean; files: boolean; failing: boolean; top: number; without: number; height: number }>(fold);
    console.log(`Strip layout at 760×800: ${JSON.stringify(folded)}`);
    // Folded, the rail and the files are one short line each and the failing checks stay in Checks: together they move
    // the description down by at most two such lines (the strip's sections share rows, so often less).
    assert.ok(!folded.rail && !folded.files && !folded.failing, `The strip folds the rail, the files and the failing checks: ${JSON.stringify(folded)}`);
    assert.ok(folded.top - folded.without <= 80, `The folded blocks move the description down by at most two lines: ${JSON.stringify(folded)}`);
    assert.ok(folded.top < folded.height - 24, `The description starts in view in the strip: ${JSON.stringify(folded)}`);
    await js(`document.querySelector('${RAIL_TOGGLE}').click()`);
    await wait(`document.querySelector('${RAIL_TOGGLE}').getAttribute('aria-expanded')==='true' && document.querySelector('${ACTIVE} [data-stack-rail] .stack-rail-list').checkVisibility()`);
    await js(`document.querySelector('${RAIL_TOGGLE}').click()`);
    await wait(`!document.querySelector('${ACTIVE} [data-stack-rail] .stack-rail-list').checkVisibility()`);
    assert.equal((await js<{ top: number }>(fold)).top, folded.top, 'Folding the rail again puts the description back where it was');
    await resize(1280, 800);
    assert.equal(errors.filter((e) => !e.includes('favicon')).length, 0, errors.join('\n'));
    console.log('Summary page passed: tab list, description first above the fold, pinned bar and details, files by category, checks tally, narrow strip, Feedback link redirect, stack band, stack rail.');
    app.exit(0);
  } catch (error) {
    console.error(error, errors.join('\n'));
    // Exit once the error has reached the log: a write's callback runs when the stream has flushed it.
    await new Promise<void>((resolve) => process.stderr.write('', () => resolve()));
    app.exit(1);
  }
});
