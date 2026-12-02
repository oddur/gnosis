import { captureStill, loadWorkbenchPage, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  window.webContents.on('console-message', (_event, _level, message) => console.log('renderer:', message));
  const js = <T = unknown>(code: string) => window.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (expression: string) => waitFor(window.webContents, expression);
  const click = (label: string) =>
    js(`(()=>{
    const button = [...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(b=>(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));
    if(!button) throw Error('Missing button: '+${JSON.stringify(label)});
    button.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,button:0})); button.click();
  })()`);
  const shots = path.resolve('.impeccable/review/pr-summary');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    window.show();
    window.focus();
    await wait("document.visibilityState === 'visible'");
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(window)).toPNG());
  };
  try {
    // Exercise the unavailable-image fallback without depending on an external service.
    window.webContents.session.webRequest.onBeforeRequest(
      { urls: ['https://raw.githubusercontent.com/*', 'https://github.com/user-attachments/assets/*'] },
      (_details, callback) => callback({ cancel: true })
    );
    const fixtureUrl = process.env.GNOSIS_WORKBENCH_URL;
    if (!fixtureUrl) throw new Error('Missing workbench fixture URL');
    await loadWorkbenchPage(window, fixtureUrl + '?pr-summary');
    await waitForWorkbenchQueue(window.webContents);
    await js(`(() => {
      window.metadataReads = 0; window.generationCalls = [];
      const getStatus = window.electronAPI.getPrStatus;
      window.electronAPI.getPrStatus = async (...args) => ({
        ...await getStatus(...args), ciConclusion:'success',
        ciChecks:[{name:'continuous-integration-'+'verylongcheckname'.repeat(25),status:'completed',conclusion:'success',url:'https://github.com/klang/engine/actions'}],
      });
      window.electronAPI.getPrChecks = input => Promise.resolve({ ...input, checkedAt:Date.now(), checks:[{id:'check:1',databaseId:1,name:'continuous-integration-'+'verylongcheckname'.repeat(25),kind:'check',provider:'GitHub Actions',required:true,status:'completed',conclusion:'failure',url:'https://github.com/klang/engine/actions',startedAt:null,completedAt:null}] });
      window.privateImageReads = 0;
      window.electronAPI.loadPrImage = async url => {
        if (!url.includes('/user-attachments/')) throw Error('Missing image');
        window.privateImageReads++;
        const svg = await (await fetch('/tests/fixtures/pr-description.svg')).text();
        return 'data:image/svg+xml;base64,' + btoa(svg);
      };
      const read = window.electronAPI.getPrMetadata;
      window.electronAPI.getPrMetadata = (...args) => { window.metadataReads++; return read(...args); };
      window.electronAPI.startReview = async request => {
        window.generationCalls.push(request);
        const queue = await window.electronAPI.workbenchQueue();
        const item = queue.items.find(i=>i.subject.id===request.subjectId);
        if(item) item.review = { id:'new-explanation', prUrl:request.prUrl, prTitle:item.subject.title, status:'generating', savedAt:new Date().toISOString(), snapshot:{subject:item.subject} };
        return {reviewId:'new-explanation'};
      };
    })()`);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await click('Open PR overview');
    await wait("!!document.querySelector('.pr-summary-page .pr-description')");
    assert.equal(await js('window.generationCalls.length'), 0, 'Opening a summary never generates AI content');
    assert.equal(await js('window.metadataReads'), 0, 'Queued PR descriptions use shared cached metadata');
    assert.equal(await js('document.activeElement.tagName'), 'H1');
    assert.match(await js<string>("document.querySelector('.pr-description').textContent"), /outbox/);
    assert.match(await js<string>("document.querySelector('.pr-metadata').textContent"), /lena/);
    // The description is never cut off (#418).
    assert.equal(await js("!!document.querySelector('.feedback-description-toggle')"), false);
    assert.equal(
      await js("document.querySelector('.pr-heading-meta').getBoundingClientRect().bottom < 350"),
      true,
      'Readiness belongs in the first viewport'
    );
    assert.equal(
      await js(
        `(() => { const headings=[...document.querySelectorAll('.pr-summary-page h1,.pr-summary-page h2,.pr-summary-page h3,.pr-summary-page h4')].map(h=>Number(h.tagName[1])); return headings.every((level,i)=>i===0||level<=headings[i-1]+1); })()`
      ),
      true,
      'Author Markdown stays beneath the app heading hierarchy'
    );
    assert.equal(
      await js(
        "Math.abs(document.querySelector('.pr-markdown').getBoundingClientRect().width-document.querySelector('.pr-description').getBoundingClientRect().width)<1"
      ),
      true,
      'Author description fills the main column'
    );
    assert.equal(await js("document.querySelectorAll('.pr-description table').length"), 1);
    assert.equal(await js("document.querySelectorAll('.pr-description input[type=checkbox]').length"), 2);
    assert.equal(
      await js(
        `Array.from(document.querySelectorAll('.pr-description input[type=checkbox]')).every(box => box.disabled && box.getAttribute('aria-label')?.trim().length > 3)`
      ),
      true,
      'Read-only task boxes announce the task text'
    );
    assert.match(await js<string>("document.querySelector('.pr-description pre').textContent"), /outbox.flush/);
    // Description images load lazily, when near the view. The description sits below the band (#418), and a window
    // the screen clamps (a 1024 x 768 Windows runner) can leave them below the fold: bring each into view first,
    // scrolling the page itself so the app's frames stay put.
    const reveal = (alt: string) =>
      js(`(()=>{const img=document.querySelector('img[alt="${alt}"]'),page=img?.closest('.pr-summary-content');if(img&&page)page.scrollTop+=img.getBoundingClientRect().top-page.getBoundingClientRect().top-80})()`);
    await reveal('Reconnect flow');
    await wait('document.querySelector(\'img[alt="Reconnect flow"]\')?.naturalWidth === 600');
    await js("document.querySelector('.pr-description details:not(.mermaid-source)').open = true");
    await reveal('HTML reconnect screenshot');
    await wait('document.querySelector(\'img[alt="HTML reconnect screenshot"]\')?.naturalWidth === 600');
    assert.equal(
      await js("document.querySelector('img[alt=\"HTML reconnect screenshot\"]').hasAttribute('onerror')"),
      false
    );
    assert.equal(await js("document.querySelectorAll('.pr-description script, .pr-description iframe').length"), 0);
    assert.equal(await js('window.unsafeDescription === undefined'), true);
    assert.equal(await js("document.querySelectorAll('.pr-description a[href^=javascript]').length"), 0);
    assert.equal(
      await js("[...document.querySelectorAll('.pr-description a')].find(a=>a.textContent==='Source').href"),
      'https://github.com/klang/engine/blob/head-0/src/outbox.ts'
    );
    // The description now sits below the band (#418): bring its images into view so they load.
    await js("document.querySelector('.pr-description').scrollIntoView({block:'end'})");
    await wait("!!document.querySelector('.markdown-image-fallback')");
    await js('document.querySelector(\'img[alt="Private attachment"]\')?.scrollIntoView()');
    await wait('document.querySelector(\'img[alt="Private attachment"]\')?.naturalWidth === 600');
    // The queue's background poll (every 4 s, src/pages/HomePage.tsx) also runs on visibilitychange. Run it now and wait
    // until its read has answered and the page has handled it, instead of sleeping through an interval.
    await js(`(()=>{const api=window.electronAPI,read=api.workbenchQueue;window.queuePolls={started:0,done:0};
      api.workbenchQueue=(...args)=>{window.queuePolls.started++;return Promise.resolve(read.apply(api,args)).finally(()=>{window.queuePolls.done++})};
      document.dispatchEvent(new Event('visibilitychange'));})()`);
    await wait('window.queuePolls.started>0&&window.queuePolls.done===window.queuePolls.started');
    await js('new Promise(r=>{const c=new MessageChannel();c.port1.onmessage=()=>r(true);c.port2.postMessage(0)})');
    assert.equal(await js('window.privateImageReads'), 1, 'Background queue polls preserve authenticated images');
    await js("document.querySelector('.pr-summary-content').scrollTop = 0");
    await wait("!!document.querySelector('.pr-description .mermaid-diagram .diagram-canvas-svg > svg')");
    assert.equal(await js("!!document.querySelector('.pr-description pre .mermaid-diagram')"), false);
    assert.match(await js<string>("document.querySelector('.mermaid-diagram .diagram-canvas').textContent"), /Outbox/);
    const lightDiagram = await js<string>("document.querySelector('.mermaid-diagram .diagram-canvas-svg > svg').outerHTML");
    if (process.platform === 'darwin') app.show();
    window.show();
    window.focus();
    await js("document.querySelector('.mermaid-diagram [aria-label=\"Expand diagram\"]').click()");
    await wait("!!document.querySelector('[role=dialog] .diagram-canvas-svg > svg')");
    await js("document.querySelector('[role=dialog] [data-slot=dialog-close]').click()");
    await wait("!document.querySelector('[role=dialog]')");
    await wait("document.activeElement === document.querySelector('.mermaid-diagram [aria-label=\"Expand diagram\"]')");
    await js("document.querySelector('.pr-summary-content').scrollTop = 0");
    await capture('pr-summary-light');
    await js("document.documentElement.classList.add('dark')");
    await wait("!!document.querySelector('.mermaid-diagram[data-theme=dark] .diagram-canvas-svg > svg')");
    assert.notEqual(await js<string>("document.querySelector('.mermaid-diagram .diagram-canvas-svg > svg').outerHTML"), lightDiagram);
    await js("document.querySelector('.mermaid-diagram').scrollIntoView({block:'center'})");
    await capture('pr-summary-mermaid-dark');
    await js("document.querySelector('.pr-summary-content').scrollTop = 0");
    const descriptionAt = await js<string>("JSON.stringify({top:document.querySelector('.pr-description').getBoundingClientRect().top,band:document.querySelector('.conversation-band')?.getBoundingClientRect().height,scroll:document.querySelector('.pr-summary-content').scrollTop,inner:innerHeight})");
    // At laptop widths the details sit beside the timeline. A window the screen clamps below 1100px (the 1024px
    // Windows runner) shows them as a strip above the description instead (tests/conversation-browser.ts checks that).
    const beside = await js<boolean>("(()=>{const side=document.querySelector('.conversation-sidebar')?.getBoundingClientRect(),main=document.querySelector('.conversation-main')?.getBoundingClientRect();return !!side&&!!main&&side.left>=main.right-1})()");
    if (beside) assert.ok(JSON.parse(descriptionAt).top < 500, `The author description should be in the first laptop viewport: ${descriptionAt}`);
    await capture('pr-summary-dark');
    window.setSize(980, 700);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await capture('pr-summary-laptop');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    window.setSize(540, 760);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await wait("!!document.querySelector('.review-evidence-summary button')");
    assert.equal(
      await js(
        "document.querySelector('.pr-summary-page').scrollWidth <= document.querySelector('.pr-summary-page').clientWidth"
      ),
      true,
      'Long CI failure names wrap without widening the summary'
    );
    await capture('pr-summary-narrow');

    assert.equal(await js("document.querySelector('.pr-summary-page').scrollWidth <= innerWidth"), true);
    window.setSize(1280, 800);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await js(`(async()=>{
      const q=await window.electronAPI.workbenchQueue();
      const member=q.items.find(i=>i.subject.title.includes('Fix reconnect')).subject.members[0];
      window.originalDescription=member.description;
      const fence=String.fromCharCode(96).repeat(3);
      member.description += '\\n\\n'+fence+'mermaid\\nflowchart LR\\n  A[broken\\n'+fence;
      member.description += '\\n\\n'+fence+'mermaid\\n%%{init: {"securityLevel":"loose"}}%%\\nflowchart LR\\n  A[Safe label] --> B[Still renders]\\n  click A "javascript:window.unsafeMermaid=true"\\n'+fence;
    })()`);
    await wait("document.querySelectorAll('.pr-description .mermaid-diagram').length===3");
    await wait("document.querySelectorAll('.pr-description .mermaid-diagram .diagram-canvas-svg > svg').length===2");
    assert.match(
      await js<string>("document.querySelectorAll('.mermaid-diagram')[1].textContent"),
      /Could not render this diagram/
    );
    assert.match(
      await js<string>("document.querySelectorAll('.mermaid-diagram')[1].querySelector('pre').textContent"),
      /A\[broken/
    );
    assert.equal(
      await js(
        "!!document.querySelector('.mermaid-diagram svg a[href^=javascript], .mermaid-diagram svg [onclick], .mermaid-diagram script')"
      ),
      false
    );
    assert.equal(await js('window.unsafeMermaid'), undefined);
    await js("document.querySelectorAll('.mermaid-diagram')[1].scrollIntoView({block:'center'})");
    await capture('pr-summary-mermaid-fallback');
    await js(`(async()=>{
      const q=await window.electronAPI.workbenchQueue();
      q.items.find(i=>i.subject.title.includes('Fix reconnect')).subject.members[0].description=window.originalDescription;
      // The fixture edits its queue in place, which no store change announces; a PR action's completion reads it again.
      window.dispatchEvent(new Event('gnosis-pr-action-completed'));
    })()`);
    await wait("document.querySelectorAll('.pr-description .mermaid-diagram').length===1");
    await wait("!!document.querySelector('.pr-description .mermaid-diagram .diagram-canvas-svg > svg')");
    // The summary is tall enough to hold the scroll position, and holds it, before navigating away.
    await wait("(e=>e.scrollHeight-e.clientHeight>=420)(document.querySelector('.pr-summary-content'))");
    await js("document.querySelector('.pr-summary-content').scrollTop = 420");
    await wait("document.querySelector('.pr-summary-content').scrollTop===420");
    await js('document.querySelector(\'[aria-label="Next change"]\').click()');
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent.includes('Reduce allocations')");
    assert.match(await js<string>("document.querySelector('.pr-description').textContent"), /No description provided/);
    await js('document.querySelector(\'[aria-label="Previous change"]\').click()');
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent.includes('Fix reconnect')");
    await wait("document.querySelector('.pr-summary-content').scrollTop >= 400");
    await js("document.querySelector('.pr-summary-content').scrollTop = 0");
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',bubbles:true}))");
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent.includes('Reduce allocations')");
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',bubbles:true}))");
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent.includes('Fix reconnect')");
    assert.equal(await js('window.metadataReads'), 0, 'Moving through cached summaries adds no metadata reads');
    await click('Explanation');
    // The empty tab shows the setup form itself (one less click): the dialog's fields, no Cancel, no dialog.
    const form = '.explanation-empty .explanation-setup-inline';
    await wait(`!!document.querySelector('${form} .explanation-files-disclosure')`);
    assert.equal(await js("!!document.querySelector('.explanation-setup-dialog')"), false, 'No dialog opens');
    assert.equal(await js(`document.querySelectorAll('${form} .explanation-style-options input[type=radio]').length`), 4);
    assert.equal(await js(`!!document.querySelector('${form} [aria-label="Explanation model"]')`), true);
    assert.equal(await js(`!!document.querySelector('${form} .explanation-file-rules')`), true);
    assert.equal(await js(`!!document.querySelector('${form} .explanation-noise-switch')`), true);
    assert.equal(await js(`!!document.querySelector('${form} .explanation-remember input')`), true);
    assert.equal(await js(`[...document.querySelectorAll('${form} button')].some(b=>b.textContent.trim()==='Cancel')`), false);
    assert.equal(await js("!!document.querySelector('.explanation-empty-actions')"), false, 'The separate model label is gone');
    assert.equal(await js(`document.querySelector('${form}').contains(document.activeElement)`), false, 'The form does not take focus');
    const included = `Number(document.querySelector('${form} .explanation-files-disclosure span').textContent.split(' of ')[0])`;
    const before = await js<number>(included);
    await js(`document.querySelector('${form} input[value=educational]').click()`);
    await js(`[...document.querySelectorAll('${form} .explanation-file-rules label')].find(e=>e.textContent.includes('Test files')).querySelector('input').click()`);
    await wait(`${included}===${before - 1}`);
    // Enter on a radio or checkbox does not start generation; only Generate explanation does. A real key press, seen by
    // the radio: Generate never reads "Starting…" and nothing is generated.
    const generateButton = `[...document.querySelectorAll('${form} button')].find(b=>['Generate explanation','Starting…'].includes(b.textContent.trim()))`;
    await js(`window.sawStarting=false;window.startingWatch=new MutationObserver(()=>{if(${generateButton}?.textContent.trim()==='Starting…')window.sawStarting=true});window.startingWatch.observe(document.body,{subtree:true,childList:true,characterData:true});void 0`);
    await js(`(()=>{const radio=document.querySelector('${form} input[value=educational]');window.radioEnter=false;radio.addEventListener('keyup',e=>{if(e.key==='Enter')window.radioEnter=true});radio.focus()})()`);
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await wait('window.radioEnter===true');
    assert.equal(await js('window.sawStarting'), false, 'Enter on a radio does not start generation');
    assert.equal(await js('window.generationCalls.length'), 0, 'Enter on a radio does not submit');
    await js('window.startingWatch.disconnect()');
    await capture('explanation-empty-form');
    await js("document.documentElement.classList.add('dark')");
    await capture('explanation-empty-form-dark');
    await js("document.documentElement.classList.remove('dark')");
    window.setSize(760, 800);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await wait(`document.querySelector('${form}').scrollWidth<=document.querySelector('${form}').clientWidth`);
    await capture('explanation-empty-form-narrow');
    window.setSize(1280, 800);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    // A start that fails keeps the form, its choices and the error, as the dialog did.
    await js(`(()=>{const start=window.electronAPI.startReview;window.electronAPI.startReview=async request=>{window.electronAPI.startReview=start;throw new Error('Synthetic start failure')}})()`);
    await js(`${generateButton}.click()`);
    await wait(`document.querySelector('${form} .explanation-setup-error')?.textContent.includes('Synthetic start failure')`);
    assert.equal(await js(`document.querySelector('${form} input[value=educational]').checked`), true, 'The chosen style stays');
    assert.equal(await js(included), before - 1, 'The chosen filters stay');
    assert.equal(await js('window.generationCalls.length'), 0);
    assert.equal(await js("!!document.querySelector('.explanation-status')"), false, 'One error: the form shows it, not the page too');
    await wait(`${generateButton}?.textContent.trim()==='Generate explanation'&&!${generateButton}.disabled`);
    await js(`${generateButton}.click()`);
    await wait("document.querySelector('.explanation-generating .explanation-build')?.textContent.includes('Explaining')");
    assert.equal(await js('window.generationCalls.length'), 1);
    const started = await js<{ explanationOptions: { style: string; excludeTests: boolean } }>('window.generationCalls[0]');
    assert.equal(started.explanationOptions.style, 'educational', 'The inline form sends the chosen style');
    assert.equal(started.explanationOptions.excludeTests, true, 'The inline form sends the chosen filters');
    await click('Summary');
    assert.equal(await js("!!document.querySelector('.pr-description')"), true, 'Description remains readable while generating');
    await click('Review queue');
    await wait("!!document.querySelector('.queue-list')");
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Reduce allocations')).click()"
    );
    await click('Open PR overview');
    assert.match(await js<string>("document.querySelector('.pr-description').textContent"), /No description provided/);
    await click('Review queue');
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await click('Open stack overview');
    await wait("document.querySelectorAll('.stack-overview-member').length === 3");
    assert.equal(await js("document.querySelectorAll('.pr-summary-page .pr-details').length"), 0);
    await capture('pr-summary-stack');
    await js("document.querySelector('.stack-overview-member[data-pr-url$=\"/122\"] .stack-member-title > button:not(.entity-badge)').click()");
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent.includes('adaptive batching')");
    assert.match(await js<string>("document.querySelector('.stack-context [aria-current=page] .stack-parent-link').textContent"), /#121/);
    const descriptionTop = await js<number>(`document.querySelector('.pr-description').getBoundingClientRect().top`);
    await js(`document.querySelector('.stack-context').open=true`);
    // Beside the timeline the stack context opens in its own column; as a strip above the description (below 1100px,
    // as on the 1024px Windows runner) it moves the description down, as any strip content does.
    const besideNow = await js<boolean>("(()=>{const side=document.querySelector('.conversation-sidebar')?.getBoundingClientRect(),main=document.querySelector('.conversation-main')?.getBoundingClientRect();return !!side&&!!main&&side.left>=main.right-1})()");
    if (besideNow) assert.equal(await js(`document.querySelector('.pr-description').getBoundingClientRect().top`), descriptionTop, 'Expanding stack context must not push down the description');
    await capture('pr-summary-stack-context');
    window.setSize(980, 700);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await js("window.selectOption('[aria-label=\"Review scope\"]', 'https://github.com/klang/engine/pull/121')");
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent.includes('Route worker')");
    await capture('pr-summary-stack-laptop');
    window.setSize(1280, 800);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    assert.equal(await js('window.generationCalls.length'), 1, 'Opening a stack or member does not generate a review');
    await click('Explanation');
    await wait("!!document.querySelector('.explanation-empty')");
    await click('Back to stack');
    await wait("!!document.querySelector('.explanation-reader')");
    await click('Summary');
    // A tab's content shows in the render after the click (PrSummary's deferred tab).
    await wait("document.querySelectorAll('.stack-overview-member').length===3");
    await click('Explanation');
    await wait("!!document.querySelector('.explanation-section')");
    await click('Review queue');
    await wait("!!document.querySelector('.queue-list')");
    await click('Open PR');
    await js(`(()=>{
      const input = document.querySelector('[aria-label="Pull request URL"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'https://github.com/klang/engine/pull/999');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await js("document.querySelector('.queue-url button[type=submit]').click()");
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent==='A PR outside the queue'");
    assert.equal(await js('window.metadataReads'), 1);
    assert.equal(await js('window.generationCalls.length'), 1, 'A pasted URL only fetches metadata');
    assert.equal(
      await js('document.querySelector(\'[aria-label="Next change"]\').disabled'),
      true,
      'Unqueued PRs do not jump into an unrelated view'
    );
    await click('Review queue');
    await js(`(async()=>{
      const q=await window.electronAPI.workbenchQueue(); const item=q.items[0];
      const base=item.subject.members[0];
      for(let i=3;i<9;i++) {
        const m={...base,number:120+i,url:'https://github.com/klang/engine/pull/'+(120+i),title:'Stack step '+(i+1),description:('A distinct contribution to the stack.\\n\\n').repeat(35),headBranch:'queue-'+i,baseBranch:'queue-'+(i-1)};
        item.subject.edges.push({parent:item.subject.members.at(-1).url,child:m.url,evidence:'branch'});
        item.subject.members.push(m);
      }
      item.subject.warnings=['Check this stack grouping before generating its explanation.'];
    })()`);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))"
    );
    await wait("document.querySelectorAll('.stack-overview-member').length === 9");
    assert.equal(await js("document.querySelectorAll('.pr-summary-page .pr-details').length"), 0);
    assert.ok(await js("!!document.querySelector('.conversation-band>.workbench-notice')"));
    await capture('pr-summary-nine-pr-stack');
    await js("document.querySelector('.stack-overview-member[data-pr-url$=\"/128\"] .stack-member-title > button:not(.entity-badge)').click()");
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent==='Stack step 9'");
    assert.match(await js<string>("document.querySelector('.stack-context [aria-current=page] .stack-parent-link').textContent"), /#127/);
    await js("document.querySelector('.pr-summary-content').scrollTop=350");
    const left = Math.min(350, await js<number>("document.querySelector('.pr-summary-content').scrollTop"));
    await js("window.selectOption('[aria-label=\"Review scope\"]', 'https://github.com/klang/engine/pull/120')");
    await js("window.selectOption('[aria-label=\"Review scope\"]', 'https://github.com/klang/engine/pull/128')");
    await wait(`document.querySelector('.pr-summary-content').scrollTop>=${left - 20}`);
    window.setSize(540, 760);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await js("document.querySelector('.pr-summary-content').scrollTop=0");
    await capture('pr-summary-nine-pr-stack-narrow');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    window.setSize(1280, 800);
    await wait(`innerWidth===${window.getContentSize()[0]}`);
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!!document.querySelector('.stack-overview')");
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!!document.querySelector('.queue-list')");
    await js("window.electronAPI.workbenchSetFilters({author:'sam'})");
    await loadWorkbenchPage(window, fixtureUrl + '?pr-summary');
    await wait("document.querySelectorAll('.queue-item').length===2");
    await js("document.querySelector('.queue-row-main').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await wait("document.querySelector('.pr-queue-navigation')?.textContent.includes('1 / 2')");
    await js('document.querySelector(\'[aria-label="Next change"]\').click()');
    await wait("document.querySelector('.pr-queue-navigation')?.textContent.includes('2 / 2')");
    assert.match(
      await js<string>("document.querySelector('.pr-overview-heading h1').textContent"),
      /Handle empty batches/
    );
    assert.equal(await js('document.querySelector(\'[aria-label="Next change"]\').disabled'), true);
    console.log('PR summary browser checks passed. Screenshots: ' + shots);
  } catch (error) {
    console.error(error);
    console.log(await js('document.body.innerText'));
    await capture('pr-summary-failure');
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(Number(process.exitCode ?? 0));
  }
});
