import { loadWorkbenchPage, waitDiffLayout, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';

/** Window resize on a large, code-heavy Explanation: each step must lay out only what is on screen, while find,
 * deep links, sticky columns and the reading position keep working. */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = async (expression: string, tries = 300) => {
    for (let i = 0; i < tries; i++) {
      if (await js(expression)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error(`Timed out: ${expression}\nLayout: ${await js<string>(layout).catch(String)}`);
  };
  /** The Explanation's scroll position and each topic's place, height and whether it renders. */
  const layout = `JSON.stringify([document.querySelector('.explanation-document')?.scrollTop,innerWidth,...[...document.querySelectorAll('[data-explanation-section]')].map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.top),Math.round(r.height),e.checkVisibility({contentVisibilityAuto:true})]})])`;
  /**
   * A probe each steady() call installs afresh, after its action: a ResizeObserver on the document. A new observer always
   * delivers once, in the first rendering after it is created, so `delivered` proves the page has laid out since the
   * action, with its scroll anchoring and content-visibility updates.
   */
  const installProbe = `(()=>{window.layoutProbe?.stop();const d=document.querySelector('.explanation-document');if(!d)return false;
    const probe={delivered:false};const observer=new ResizeObserver(()=>{probe.delivered=true});observer.observe(d);
    probe.stop=()=>observer.disconnect();window.layoutProbe=probe;return true})()`;
  /**
   * Waits until the Explanation is at rest after an action: no section jump or position restore still moving it
   * (settled keys from ExplanationReader and useExplanationScroll), the page has laid out since, and the sections and
   * diffs near the view have taken their real heights with every resize delivered (lib/diff-heights.ts). Read positions
   * after this, not after a sleep.
   */
  const steady = async (label: string) => {
    try {
      await waitSettled(win.webContents, 'explanation-navigation');
      await waitSettled(win.webContents, 'explanation-scroll');
      if (!(await js<boolean>(installProbe))) throw Error('no Explanation document');
      await wait('window.layoutProbe.delivered');
      await waitDiffLayout(win.webContents);
    } catch (error) {
      throw Error(`The layout did not come to rest ${label}: ${(error as Error).message}`);
    }
  };
  const click = (label: string) =>
    js(
      `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click()})()`
    );
  // timing-ok: measure
  const frames = 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))';
  let lastFind: Electron.Result | undefined;
  const find = (text: string) =>
    new Promise<number>((resolve) => {
      const listener = (_event: unknown, result: Electron.Result) => {
        if (!result.finalUpdate) return;
        lastFind = result;
        win.webContents.off('found-in-page', listener);
        resolve(result.matches);
      };
      win.webContents.on('found-in-page', listener);
      win.webContents.findInPage(text);
    });
  const debug = win.webContents.debugger;
  /** Choose a topic and wait for its smooth scroll to land, then for content-visibility to update. */
  const goTo = async (section: number) => {
    await js(`window.selectOption('[aria-label="Explanation section"]','${section}')`);
    await wait(
      `(()=>{const c=document.querySelector('.explanation-document');const s=document.querySelector('[data-explanation-section="${section}"]');return Math.abs(s.getBoundingClientRect().top-c.getBoundingClientRect().top)<40})()`
    );
    await steady(`after going to topic ${section}`);
  };
  /** Grow, then shrink, a file far above the viewport in topic 9, as a skipped diff does when it renders at a
   * height other than its estimate. Topic 10 must not move: scroll anchoring keeps what the reader sees. */
  const keepsInPlace = async (label: string) => {
    const place = `Math.round(document.querySelector('[data-explanation-section="10"]').getBoundingClientRect().top)`;
    const file = `document.querySelector('[data-explanation-section="9"] .review-file-group')`;
    const before = await js<number>(place);
    assert.ok(before > 0 && before < (await js<number>('innerHeight')), `Topic 10 is in view ${label}: ${before}`);
    await js(`(()=>{const f=${file};const c=document.querySelector('.explanation-document');
      if(f.getBoundingClientRect().bottom>c.getBoundingClientRect().top)throw Error('The first file of topic 9 is not above the viewport');
      f.style.minHeight=(f.offsetHeight+40000)+'px'})()`);
    await steady(`${label} after a file above grows`);
    const grown = await js<number>(place);
    await js(`${file}.style.minHeight=''`);
    await steady(`${label} after the file shrinks again`);
    const shrunk = await js<number>(place);
    assert.ok(
      Math.abs(grown - before) <= 1 && Math.abs(shrunk - before) <= 1,
      `Topic 10 stays in place ${label} while content above it changes height: ${before}, then ${grown} and ${shrunk}`
    );
  };
  /** The section the reader is at (lib/explanation-reading.ts): the last whose top has passed 80px into the document,
   * or, at the document's end, the last whose top shows. */
  const readingSection = `(()=>{const c=document.querySelector('.explanation-document');const box=c.getBoundingClientRect();const end=c.scrollTop>=c.scrollHeight-c.clientHeight-2;
    return [...c.querySelectorAll(':scope > [data-explanation-section]')].filter(s=>{const t=s.getBoundingClientRect().top;return t<=box.top+80||(end&&t<box.bottom)}).at(-1)?.dataset.explanationSection})()`;
  const selectedSection = `document.querySelector('[aria-label="Explanation section"]').value`;
  /** Topic 8's top against the document's top: below the topics the reader scrolls through. */
  const topic8 = `(()=>{const c=document.querySelector('.explanation-document');return document.querySelector('[data-explanation-section="8"]').getBoundingClientRect().top-c.getBoundingClientRect().top})()`;
  // The layout's tops are the viewport's; the document's own top and height say where the reading line is.
  const readingState = `JSON.stringify({scrollTop:document.querySelector('.explanation-document').scrollTop,document:(r=>[Math.round(r.top),Math.round(r.height)])(document.querySelector('.explanation-document').getBoundingClientRect()),selected:${selectedSection},reading:${readingSection},topic8:${topic8},layout:JSON.parse(${layout})})`;
  /**
   * For the drag landing's failure only (#808): from just before the drag, every scroll and section resize with the
   * scroll position, topic 8's place and the document's height, the sections that changed (height, top, mounted diffs),
   * and the landing hold's notes (lib/explanation-reading.ts holdLandings: arm, check, release and why). Bounded to
   * 300 entries. A section resize the hold did not see as a scroll is where scroll anchoring did or did not follow.
   */
  const watchLanding = `(()=>{window.landingWatch?.stop();const c=document.querySelector('.explanation-document');const log=window.__gnosisSettled?.log??[];
    const seen=new WeakSet(log);const events=[];const t0=performance.now();const sections=[...c.querySelectorAll(':scope > [data-explanation-section]')];
    const s8=c.querySelector('[data-explanation-section="8"]');const t8=()=>Math.round((s8.getBoundingClientRect().top-c.getBoundingClientRect().top)*10)/10;
    const info=s=>{const r=s.getBoundingClientRect();return [s.dataset.explanationSection,Math.round(r.height*10)/10,Math.round(r.top-c.getBoundingClientRect().top),s.querySelectorAll('diffs-container').length,s.hasAttribute('data-near'),s.hasAttribute('data-sizing')]};
    const full=()=>events.length>=300;
    const push=(kind,extra)=>{if(full())return;for(const n of log)if(!seen.has(n)){seen.add(n);if(n.kind!=='scroll'&&!full())events.push({t:Math.round(n.at-t0),note:n.kind,scrollTop:n.scrollTop,detail:n.detail})}
      if(!full())events.push({t:Math.round(performance.now()-t0),kind,scrollTop:Math.round(c.scrollTop*10)/10,topic8:t8(),height:c.clientHeight,scrollHeight:c.scrollHeight,...extra?.()})};
    const resized=new ResizeObserver(entries=>push('resize',()=>({sections:entries.map(e=>info(e.target))})));for(const s of sections)resized.observe(s);
    const scrolled=()=>push('scroll');c.addEventListener('scroll',scrolled,{passive:true});
    window.landingWatch={events,before:sections.map(info),mark:k=>push(k),stop(){resized.disconnect();c.removeEventListener('scroll',scrolled)}};return true})()`;
  const landingDump = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => (timer = setTimeout(() => resolve('no answer in 2s'), 2000)));
    const dump = await Promise.race([
      js<string>(
        "(()=>{const w=window.landingWatch;if(!w)return 'no landing watch';w.mark('failure');w.stop();const c=document.querySelector('.explanation-document');return JSON.stringify({before:w.before,after:[...c.querySelectorAll(':scope > [data-explanation-section]')].map(s=>{const r=s.getBoundingClientRect();return [s.dataset.explanationSection,Math.round(r.height*10)/10,Math.round(r.top-c.getBoundingClientRect().top),s.querySelectorAll('diffs-container').length]}),events:w.events})})()"
      ).catch(String),
      late,
    ]);
    clearTimeout(timer);
    return `Landing dump: ${dump}`;
  };
  /**
   * The reader wheels up through topics that have not rendered since the Explanation opened, after a scrollbar drag
   * lands below them. Each topic renders as it comes near, a frame after the scroll; when it held an estimate until
   * then, the content under the reader jumped, and the section the toolbar shows went wrong with it.
   */
  const readsWhileScrolling = async () => {
    await steady('after the Explanation opens');
    await waitSettled(win.webContents, 'explanation-sections');
    const skipped = await js<string[]>(
      "[...document.querySelectorAll('[data-explanation-section]')].filter(s=>!s.firstElementChild.checkVisibility({contentVisibilityAuto:true})).map(s=>s.dataset.explanationSection)"
    );
    assert.ok(['5', '6', '7'].every((n) => skipped.includes(n)), `Topics 5 to 7 are not rendered yet: ${skipped.join(', ')}`);
    // A scrollbar drag lands with topic 8 at the top. The topics above it mount their code as it lands and grow past
    // their code estimates (about 90px for two files), and scroll anchoring does not follow; the landing is held
    // (lib/explanation-reading.ts holdLandings). Without the hold it moved 170 to 200px.
    await js(watchLanding);
    const landed = await js<number>(
      `(()=>{const c=document.querySelector('.explanation-document');window.landingWatch.mark('drag');c.scrollTop+=${topic8};return ${topic8}})()`
    );
    try {
      try {
        await steady('after a scrollbar drag');
        await waitSettled(win.webContents, 'explanation-sections');
      } catch (error) {
        throw Error(`${(error as Error).message}\n${await landingDump()}`);
      }
      const settled = await js<number>(topic8);
      if (Math.abs(settled - landed) > 10)
        assert.fail(`The content stays where the drag left it: ${landed}, then ${settled}\n${await js<string>(readingState)}\n${await landingDump()}`);
    } finally {
      await js('window.landingWatch?.stop()').catch(() => {});
    }
    await wait(`${selectedSection}===${readingSection}`);
    if (!debug.isAttached()) debug.attach('1.3');
    const at = await js<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('.explanation-document').getBoundingClientRect();return {x:Math.round(r.left+r.width/4),y:Math.round(r.top+r.height/2)}})()"
    );
    // Wheel up to topic 2. A wheel's delta is in precise pixels over the protocol, so each moves the content by 400.
    // The section at the top of the view is where the reader is: only sections above it changing height move it,
    // besides the scroll. When its own code changes height, the browser anchors to the line in view instead, which can
    // move the section's top: such a wheel is not measured.
    const noteReadingAt = `(()=>{const c=document.querySelector('.explanation-document');const top=c.getBoundingClientRect().top;const s=[...c.querySelectorAll(':scope > section')].filter(s=>s.getBoundingClientRect().top<=top+1).at(-1);window.readingAt=s;window.readingHeight=s.getBoundingClientRect().height;return s.getBoundingClientRect().top-top})()`;
    const readingAt = "window.readingAt.getBoundingClientRect().top-document.querySelector('.explanation-document').getBoundingClientRect().top";
    const readingResized = 'Math.abs(window.readingAt.getBoundingClientRect().height-window.readingHeight)>=1';
    let measured = 0;
    for (let step = 0; await js<boolean>(`document.querySelector('[data-explanation-section="2"]').getBoundingClientRect().top<document.querySelector('.explanation-document').getBoundingClientRect().top`); step++) {
      assert.ok(step < 100, 'The wheel reaches topic 2');
      const before = await js<number>(
        "(()=>{const c=document.querySelector('.explanation-document');window.wheelEnded=false;c.addEventListener('scrollend',()=>{window.wheelEnded=true},{once:true});return " + noteReadingAt + '})()'
      );
      await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: -400 });
      await wait('window.wheelEnded');
      await steady(`after wheel ${step + 1}`);
      await waitSettled(win.webContents, 'explanation-sections');
      if (!(await js<boolean>(readingResized))) {
        measured++;
        const after = await js<number>(readingAt);
        // A section that rendered at its estimate moved the content by 90 to 300px. Sized ahead, 1px or less in 29 of 30
        // runs by hand; once a diff's file header above the reader (29px) changed after the scroll: allowed.
        assert.ok(
          Math.abs(after - before - 400) <= 40,
          `Wheel ${step + 1} moves the content by 400px, no more: ${before}, then ${after}\n${await js<string>(readingState)}`
        );
      }
      await wait(`${selectedSection}===${readingSection}`);
    }
    assert.ok(measured >= 5, `Most wheels are measured: ${measured}`);
    // At the end of the document, the short last topic never reaches the reading line: the toolbar reads it anyway.
    // Whether it is short depends on the document's height: on Windows and macOS the window's frame and a 1008px-wide
    // layout (its header wraps) left too little below the header, and the topic reached the line. A taller viewport, at
    // the same width, makes it short everywhere.
    const width = await js<number>('innerWidth');
    await debug.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 1200, deviceScaleFactor: 0, mobile: false });
    await wait('innerHeight===1200');
    // Code that mounts near the end can grow the document after the scroll: scroll again until the end holds.
    for (let tries = 0; ; tries++) {
      await js("(()=>{const c=document.querySelector('.explanation-document');c.scrollTop=c.scrollHeight})()");
      await steady('at the end of the document');
      if (await js<boolean>("(()=>{const c=document.querySelector('.explanation-document');return c.scrollTop>=c.scrollHeight-c.clientHeight-2})()"))
        break;
      assert.ok(tries < 5, `The document comes to rest at its end\n${await js<string>(readingState)}`);
    }
    assert.ok(
      await js<boolean>(
        "(()=>{const c=document.querySelector('.explanation-document');return document.querySelector('[data-explanation-section=\"10\"]').getBoundingClientRect().top>c.getBoundingClientRect().top+80})()"
      ),
      `The last topic is short: it stays below the reading line at the end\n${await js<string>(readingState)}`
    );
    await wait(`${selectedSection}==='10'`);
    await debug.sendCommand('Emulation.clearDeviceMetricsOverride');
    await wait(`innerWidth===${width}`);
    await steady('with the window back to its size');
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary`);
    await waitForWorkbenchQueue(win.webContents);
    // Ten topics. Two hold 150 files each, one of them a 3,000-line added file. Stack members give every file a
    // PR badge, about 330 in all. Topics 3 and 5 are long prose only, and the last is short.
    await js(`(()=>{const load=window.electronAPI.loadReview;window.electronAPI.loadReview=async(...args)=>{
      const review=await load(...args);
      const members=review.snapshot?.subject?.members??[];
      const prefix=i=>members.length>1?'PR-'+members[i%members.length].repo.replace(/\\//g,'~')+'-'+members[i%members.length].number+'/':'';
      const rows=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('\\n');
      const file=(path,i)=>({filePath:prefix(i)+path,hunkHeader:'@@ -1,40 +1,41 @@',content:rows(40,j=>j===20?'-old '+i+'\\n+new '+i+'\\n+extra '+i:' line '+j+' of file '+i),language:'typescript',renderedHtml:''});
      const huge={filePath:prefix(0)+'src/generated/huge.ts',hunkHeader:'@@ -0,0 +1,3000 @@',content:rows(3000,j=>'+export const value'+(j+1)+' = '+(j+1)+'; // marker'+(j+1)),language:'typescript',renderedHtml:''};
      const many=(slide)=>Array.from({length:150},(_,i)=>file('src/topic'+slide+'/module'+i+'.ts',slide*1000+i));
      const prose=(n,word)=>Array.from({length:n},(_,i)=>'Paragraph '+i+' explains how '+word+' moves through the layout service and why the wallet keeps its state.').join('\\n\\n');
      const topic=(n,hunks,narrative)=>({...review.slides[0],id:'resize-'+n,slideNumber:n,title:'Topic '+n,narrative,diffHunks:hunks,affectedFiles:[...new Set(hunks.map(h=>h.filePath))],mermaidDiagram:null,d2Diagram:null,mechanism:null,svgIllustration:null,explainer:undefined,explainerIdea:null,inlineExplanations:[],reviewChecks:[],fileSummaries:[],educationNotes:[]});
      const slides=Array.from({length:10},(_,i)=>{
        const n=i+1;
        if(n===8)return topic(n,many(8),prose(60,'the sticky column'));
        if(n===9)return topic(n,[...many(9).slice(0,149),huge],prose(3,'the large file'));
        // Short: it never reaches the reading line, so only the bottom-of-page rule reads it.
        // Prose only, so it stays short wherever CI lays the window out (at 1008px wide even a two-line diff made it
        // 334px and it reached the line). Find still reaches skipped code: marker2950, in a skipped slice of topic 9.
        if(n===10)return topic(n,[],'The last topic holds needleinlasttopic so find-in-page has to reach skipped content.');
        // Prose only, about 1,300px against the 900px estimate a section holds until it renders.
        if(n===3||n===5)return topic(n,[],prose(30,'topic '+n));
        return topic(n,[file('src/small'+n+'a.ts',n*10),file('src/small'+n+'b.ts',n*10+1)],prose(2,'topic '+n));
      });
      const changedFiles=[...new Set(slides.flatMap(s=>s.diffHunks.map(h=>h.filePath)))].map(filename=>({filename,status:filename.endsWith('huge.ts')?'added':'modified',additions:filename.endsWith('huge.ts')?3000:2,deletions:filename.endsWith('huge.ts')?0:1}));
      return {...review,slides,changedFiles,totalFilesChanged:changedFiles.length};
    };})()`);
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await click('Open AI explanation');
    await wait("document.querySelectorAll('.explanation-section').length===10");
    await readsWhileScrolling();
    await js(`window.selectOption('[aria-label="Explanation section"]','9')`);
    await wait(
      '!!document.querySelector(\'[data-explanation-section="9"] [data-file-path$="huge.ts"] diffs-container\')'
    );
    await steady('after the large topic renders');
    const huge = 'document.querySelector(\'[data-explanation-section="9"] [data-file-path$="huge.ts"]\')';
    assert.ok(
      (await js<number>(`${huge}.querySelectorAll('.changes-slice').length`)) >= 15,
      'A 3,000-line file renders as 200-line slices'
    );
    // Skipped blocks hold their place with estimates. One far too small made the document shrink by most of the
    // file for a frame when the block was skipped again, and the browser clamped scrollTop (#288).
    const estimates = await js<{ name: string; estimate: number; height: number }[]>(`(()=>{
      const estimate=e=>parseFloat(getComputedStyle(e).containIntrinsicBlockSize.replace('auto',''));
      const blocks=[['section',document.querySelector('[data-explanation-section="9"]')],['file',${huge}],['slice',${huge}.querySelector('.changes-slice')]];
      return blocks.map(([name,e])=>({name,estimate:estimate(e),height:e.getBoundingClientRect().height}));
    })()`);
    console.log('Skipped-block estimates:', JSON.stringify(estimates));
    for (const { name, estimate, height } of estimates)
      assert.ok(
        Math.abs(estimate - height) <= height * 0.1,
        `The ${name} estimate is within 10% of its height: ${estimate} for ${height}`
      );
    // Read inside the large file, as on the real page.
    await js(
      `(()=>{const c=document.querySelector('.explanation-document');c.scrollTop+=${huge}.getBoundingClientRect().top-c.getBoundingClientRect().top+1500})()`
    );
    await steady('after scrolling into the large file');

    const shape = await js<{ all: number; rendered: number; badges: number; svgs: number }>(`(()=>{
      const all=[...document.querySelectorAll('*')];
      return {all:all.length,rendered:all.filter(e=>e.checkVisibility({contentVisibilityAuto:true})).length,badges:document.querySelectorAll('.entity-badge').length,svgs:document.querySelectorAll('svg').length};
    })()`);
    console.log('Resize fixture:', JSON.stringify(shape));
    assert.ok(shape.all > 10_000, 'The fixture is large');
    assert.ok(shape.rendered < 4000, `Only chunks near the viewport render: ${shape.rendered} of ${shape.all}`);

    if (!debug.isAttached()) debug.attach('1.3');
    await debug.sendCommand('Performance.enable');
    const metrics = async () =>
      Object.fromEntries(
        (
          (await debug.sendCommand('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }
        ).metrics.map((m) => [m.name, m.value])
      );
    const height = await js<number>('innerHeight');
    // Emulate a wide window whatever the display allows (Xvfb caps it), and stay above the 1000px media query and
    // the reader's 850px single-column container query: crossing a breakpoint is a one-off relayout, checked below.
    const from = 1680;
    const emulate = (width: number) =>
      debug.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
    await emulate(from);
    await wait(`innerWidth===${from}`);
    await steady(`at ${from}px`);
    const widths = [
      ...Array.from({ length: 16 }, (_, i) => from - (i + 1) * 40),
      ...Array.from({ length: 16 }, (_, i) => from - 600 + (i + 1) * 40),
    ];
    const steps: { width: number; ms: number; work: number; layouts: number; styles: number }[] = [];
    await debug.sendCommand('Profiler.enable');
    await debug.sendCommand('Profiler.setSamplingInterval', { interval: 200 });
    await debug.sendCommand('Profiler.start');
    // What script changed in the light DOM during the sweep, by attribute and element, so an extra style recalc per step
    // names its writer. An attribute that changes on every step, such as a separator's aria-valuenow, costs a recalc
    // per step wherever Chromium keeps an accessibility tree (#661).
    await js(`(()=>{window.__resizeMutations?.observer.disconnect();const counts={};
      const name=e=>e.tagName.toLowerCase()+(e.classList[0]?'.'+e.classList[0]:'');
      const observer=new MutationObserver(list=>{for(const m of list){const key=m.type==='attributes'?name(m.target)+'['+m.attributeName+']':name(m.target)+' children';counts[key]=(counts[key]??0)+1}});
      observer.observe(document.documentElement,{subtree:true,attributes:true,childList:true});
      window.__resizeMutations={observer,counts}})()`);
    try {
      let previous = await metrics();
      for (const width of widths) {
        const started = await js<number>('performance.now()');
        await emulate(width);
        const ended = await js<number>(`${frames}.then(()=>performance.now())`);
        const sample = await metrics();
        steps.push({
          width,
          ms: ended - started,
          work: (sample.TaskDuration - previous.TaskDuration) * 1000,
          layouts: sample.LayoutCount - previous.LayoutCount,
          styles: sample.RecalcStyleCount - previous.RecalcStyleCount,
        });
        previous = sample;
      }
    } finally {
      await debug.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {});
    }
    // Where the main thread spent its time, so a failed budget names its cause.
    const { profile } = (await debug.sendCommand('Profiler.stop')) as {
      profile: {
        nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
        samples: number[];
        timeDeltas: number[];
      };
    };
    const byId = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
    const self = new Map<string, number>();
    profile.samples.forEach((sample, i) => {
      const frame = byId.get(sample);
      if (!frame || frame.functionName === '(idle)' || frame.functionName === '(program)') return;
      const key = `${frame.functionName || '(anonymous)'} ${frame.url.split('/').pop()?.split('?')[0]}:${frame.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + profile.timeDeltas[i] / 1000);
    });
    console.log(
      'Resize sweep self time:',
      [...self]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([key, ms]) => `${ms.toFixed(1)} ms ${key}`)
        .join('; ')
    );
    const mutations = await js<Record<string, number>>(
      '(()=>{const m=window.__resizeMutations;m.observer.disconnect();delete window.__resizeMutations;return m.counts})()'
    );
    console.log(
      `Resize sweep DOM writes (accessibility ${app.isAccessibilitySupportEnabled() ? 'on' : 'off'}):`,
      Object.entries(mutations)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([key, n]) => `${n} ${key}`)
        .join('; ') || 'none'
    );
    console.log(
      'Resize sweep steps:',
      steps.map((s) => `${s.width}:${s.ms.toFixed(0)}ms/${s.work.toFixed(0)}w/${s.layouts}L/${s.styles}S`).join(' ')
    );
    const times = steps.map((s) => s.ms).sort((a, b) => a - b);
    const p90 = times[Math.floor(times.length * 0.9)];
    const work = steps.map((s) => s.work).sort((a, b) => a - b);
    const workP90 = work[Math.floor(work.length * 0.9)];
    const layouts = Math.max(...steps.map((s) => s.layouts));
    const styles = Math.max(...steps.map((s) => s.styles));
    console.log(
      `Resize sweep: ${steps.length} steps, p50 ${times[Math.floor(times.length / 2)].toFixed(1)} ms, p90 ${p90.toFixed(1)} ms, max ${times[times.length - 1].toFixed(1)} ms; main-thread work p90 ${workP90.toFixed(1)} ms, max ${work[work.length - 1].toFixed(1)} ms; at most ${layouts} layouts and ${styles} style recalcs per step`
    );
    // Averages, not per-step maxima: one step can pick up an extra style recalc when an observer callback lands in
    // the next frame (seen as 6 on one step of an otherwise 2-4 sweep). Before the fix the sweep averaged about 5
    // layouts and 6 style recalcs per step (160 and 190 over 32 steps); after it, about 2.3 and 2.7.
    const meanLayouts = steps.reduce((sum, s) => sum + s.layouts, 0) / steps.length;
    const meanStyles = steps.reduce((sum, s) => sum + s.styles, 0) / steps.length;
    assert.ok(meanLayouts <= 3.5, `At most 3.5 layouts per step on average, saw ${meanLayouts.toFixed(2)}`);
    assert.ok(meanStyles <= 4.5, `At most 4.5 style recalcs per step on average, saw ${meanStyles.toFixed(2)}`);
    // The layout and style-recalc caps above are the regression guard: they do not depend on machine speed.
    // Wall-clock time is logged but not asserted. It depends on the rasterizer and on machine load: under Xvfb on a
    // CI runner, main-thread work reached about 80 ms at p90 with only 2-3 layouts per step, and on a busy laptop it
    // reached 182 ms (61 ms of that in GC) with the same counts. A timing cap that fails on load is noise, not a signal.

    // Crossing the 1000px media query must not re-render the Explanation's sections and their diffs.
    await js('window.__countRenders=true;window.__renderCounts={};window.__renderCauses={}');
    try {
      for (const width of [1040, 960, 1040]) {
        await emulate(width);
        await wait(`innerWidth===${width} && matchMedia('(min-width: 1000px)').matches===${width >= 1000}`);
        await steady(`at ${width}px`);
      }
    } finally {
      await debug.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {});
    }
    // The other counted components name a render that came from above, such as the PR view rendering again, and the
    // causes name the section props that changed (none: its own state or a context).
    const renders = await js<{ counts: Partial<Record<string, number>>; causes: unknown }>('({counts:window.__renderCounts,causes:window.__renderCauses})');
    assert.equal(renders.counts.SlideView ?? 0, 0, `Explanation sections ignore the 1000px media query: ${JSON.stringify(renders)}`);
    await js('window.__countRenders=false');

    // Icon buttons keep their names and focus.
    const icons = await js<{ controls: number; unnamed: number }>(`(()=>{
      const controls=[...document.querySelectorAll('.diff-context-button,.review-file-expand')];
      return {controls:controls.length,unnamed:controls.filter(c=>!c.getAttribute('aria-label')&&!c.textContent.trim()).length};
    })()`);
    assert.ok(icons.controls > 0, 'Context and expand buttons are on the page');
    assert.equal(icons.unnamed, 0, 'Icon buttons keep their names');
    await js("document.querySelector('.review-file-expand').focus()");
    assert.equal(await js("document.activeElement?.classList.contains('review-file-expand')"), true);

    // Sticky columns: a narrative taller than the viewport, beside taller code, is pinned by its bottom once the
    // frame after the resize has run. The tallest column gets no inline offset.
    await js(`window.selectOption('[aria-label="Explanation section"]','8')`);
    await wait('!!document.querySelector(\'[data-explanation-section="8"] .review-file-group\')');
    await steady('at topic 8');
    const sticky = await js<{ top: string; expected: number; codeTop: string }>(`(()=>{
      const s=document.querySelector('[data-explanation-section="8"]');
      const text=s.querySelector('.explanation-section-text'),code=s.querySelector('.explanation-section-code');
      const viewport=document.querySelector('.explanation-document').clientHeight;
      return {top:text.style.top,expected:Math.min(16,Math.round(viewport-text.offsetHeight-16)),codeTop:code.style.top,text:text.offsetHeight,code:code.offsetHeight};
    })()`);
    // The controller uses the fractional border-box height; offsetHeight is rounded.
    assert.ok(
      sticky.top.endsWith('px') && Math.abs(parseFloat(sticky.top) - sticky.expected) <= 1,
      `The tall narrative is pinned by its bottom: ${sticky.top}, expected about ${sticky.expected}px`
    );
    assert.equal(sticky.codeTop, '', 'The tallest column keeps the stylesheet offset');

    // Find-in-page reaches text in skipped chunks, in the light DOM and inside a skipped diff slice.
    await goTo(1);
    assert.equal(
      await js<boolean>(
        'document.querySelector(\'[data-explanation-section="10"] .explanation-section-text\').checkVisibility({contentVisibilityAuto:true})'
      ),
      false,
      'The last topic is skipped before searching'
    );
    assert.ok((await find('needleinlasttopic')) >= 1, 'Find reaches a skipped topic');
    try {
      await wait(
        `(()=>{const r=document.querySelector('[data-explanation-section="10"]').getBoundingClientRect();return r.bottom>0&&r.top<innerHeight})()`
      );
    } catch (error) {
      // Name where find left the reader, so a failure says why.
      const state = await js<string>(
        `(()=>{const c=document.querySelector('.explanation-document');const box=n=>{const r=document.querySelector('[data-explanation-section="'+n+'"]').getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)]};return JSON.stringify({scrollTop:c.scrollTop,scrollHeight:c.scrollHeight,clientHeight:c.clientHeight,innerHeight,section9:box(9),section10:box(10),selection:String(getSelection()).slice(0,40)})})()`
      );
      throw new Error(`${(error as Error).message}\nfind: ${JSON.stringify(lastFind)}\npage: ${state}`);
    }
    // Late changes, such as a skipped block falling back to its estimate, settle first.
    await steady('after find');
    await keepsInPlace('after find');
    // The failure seen on CI: the large file's block of slices was skipped with no remembered size, so it fell back
    // to its estimate. Too small an estimate shrinks the document, the browser clamps scrollTop, and the match ends
    // up far below the viewport once the block renders again. A fresh copy of the block has no remembered size.
    {
      const place = `Math.round(document.querySelector('[data-explanation-section="10"]').getBoundingClientRect().top)`;
      // Each topic's height, the document's, and the large file's, so a move says which part changed.
      const sizes = `JSON.stringify({top:${place},scroll:Math.round(document.querySelector('.explanation-document').scrollTop),height:document.querySelector('.explanation-document').scrollHeight,
        topics:[...document.querySelectorAll('[data-explanation-section]')].map(e=>Math.round(e.getBoundingClientRect().height)),huge:Math.round(${huge}.getBoundingClientRect().height)})`;
      // Only the skipped block may change during the check: on a slow runner, work that finds left (structure reads,
      // stale-diff refreshes of the topics' files) can still be changing heights after the steady() above. The app
      // says when that work is done; the layout it leaves then comes to rest.
      for (const key of ['structure-reads', 'stale-diffs'])
        if (await js<boolean>(`!!window.__gnosisSettled?.checks.get(${JSON.stringify(key)})?.size`)) await waitSettled(win.webContents, key, 60_000);
      await steady('once structure and stale diffs are done');
      const sizesBefore = await js<string>(sizes);
      const before = await js<number>(place);
      await js(`(()=>{const b=${huge};const copy=b.cloneNode(false);
        copy.style.contentVisibility='hidden';window.__skippedBlock=[b,copy];b.replaceWith(copy)})()`);
      await steady('with the large file skipped');
      const skipped = await js<number>(place);
      const sizesSkipped = await js<string>(sizes);
      await js(`(()=>{const [b,copy]=window.__skippedBlock;copy.replaceWith(b);delete window.__skippedBlock})()`);
      await steady('with the large file back');
      const after = await js<number>(place);
      // An estimate is close, not exact: a few pixels per slice. Before the fix the match moved about 60,000px.
      assert.ok(
        Math.abs(skipped - before) <= 100 && Math.abs(after - before) <= 100,
        `Topic 10 stays in place while the large file is skipped at its estimate: ${before}, then ${skipped} and ${after}\n` +
          `before: ${sizesBefore}\nskipped: ${sizesSkipped}\nafter: ${await js<string>(sizes)}`
      );
    }
    win.webContents.stopFindInPage('clearSelection');
    // The same after a jump to the topic. It is the last one, so the jump ends at the bottom of the document.
    await goTo(1);
    await js(`window.selectOption('[aria-label="Explanation section"]','10')`);
    await wait(
      `(()=>{const r=document.querySelector('[data-explanation-section="10"]').getBoundingClientRect();return r.bottom>0&&r.top<innerHeight})()`
    ).catch(async (error: unknown) => {
      throw new Error(
        `${(error as Error).message}\npage: ${await js<string>(`(()=>{const c=document.querySelector('.explanation-document');const box=n=>{const r=document.querySelector('[data-explanation-section="'+n+'"]').getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)]};return JSON.stringify({scrollTop:c.scrollTop,scrollHeight:c.scrollHeight,clientHeight:c.clientHeight,innerHeight,section9:box(9),section10:box(10)})})()`)}`
      );
    });
    await steady('after a topic jump');
    await keepsInPlace('after a topic jump');
    assert.ok((await find('marker2950')) >= 1, 'Find reaches a line inside a skipped slice of the large file');
    win.webContents.stopFindInPage('clearSelection');

    // A deep link to a line in a skipped slice lands on that line.
    await goTo(1);
    await js(`(()=>{
      const host=[...${huge}.querySelectorAll('diffs-container')].find(h=>h.shadowRoot?.querySelector('[data-line-number="2600"]'));
      host.shadowRoot.querySelector('[data-line-number="2600"]').scrollIntoView({block:'center'});
    })()`);
    await wait(`(()=>{
      const host=[...${huge}.querySelectorAll('diffs-container')].find(h=>h.shadowRoot?.querySelector('[data-line-number="2600"]'));
      const r=host.shadowRoot.querySelector('[data-line-number="2600"]').getBoundingClientRect();
      const c=document.querySelector('.explanation-document').getBoundingClientRect();
      return r.height>0&&r.top>=c.top&&r.bottom<=c.bottom;
    })()`);

    // The reading position survives leaving the tab, anchored to the large file.
    await steady('after the deep link');
    const before = await js<{ top: number; offset: number }>(
      `(()=>{const c=document.querySelector('.explanation-document');return {top:c.scrollTop,offset:${huge}.getBoundingClientRect().top-c.getBoundingClientRect().top}})()`
    );
    const tab = (label: string) =>
      js(
        // Tabs switch on mousedown, as a pointer press does.
        `(()=>{const b=[...document.querySelectorAll('.pr-overview-tabs button')].find(b=>b.textContent.trim()===${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
      );
    await tab('Conversation');
    await wait("document.querySelector('.explanation-document').clientHeight===0");
    await tab('Explanation');
    await wait(`Math.abs(document.querySelector('.explanation-document').scrollTop-${before.top})<2`);
    assert.ok(
      Math.abs(
        (await js<number>(
          `${huge}.getBoundingClientRect().top-document.querySelector('.explanation-document').getBoundingClientRect().top`
        )) - before.offset
      ) < 2,
      'The large file is where the reader left it'
    );
    console.log('Resize performance checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
