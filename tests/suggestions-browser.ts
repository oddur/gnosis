import { loadWorkbenchPage, setViewport, waitForWorkbenchQueue } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

/**
 * Suggestions you can read and write (#405, phase 1), on synthetic fixtures:
 * - tests/fixtures/suggestions.html: a composer opened by Suggest change, the toolbar's Suggested change, the preview's
 *   diff, a composer on deleted lines, GitHub threads (a diff from the comment's hunk, an empty block that deletes, an
 *   older comment without its original lines), and a draft suggestion;
 * - the workbench's Changes: select new lines, Suggest change, the composer holds exactly those lines, the draft renders
 *   as a diff inline and in Drafts, deleted lines say why they can't take one, and the command palette lists it.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: true,
    webPreferences: { backgroundThrottling: false, partition: `suggestions-${Date.now()}` },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) console.log('renderer:', message);
  });
  const js = <T = unknown>(code: string) =>
    (win.webContents.executeJavaScript(code) as Promise<T>).catch((error: unknown) => {
      throw new Error(`Failed: ${code.slice(0, 200)}`, { cause: error });
    });
  const wait = async (code: string) => {
    for (let i = 0; i < 300; i++) {
      if (await js(code)) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Timed out: ${code}\n${(await js<string>('document.body.innerText')).slice(0, 2000)}`);
  };
  const shots = path.resolve('.impeccable/review/suggestions');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    await js('document.fonts.ready');
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const mouse = (type: string, { x, y }: { x: number; y: number }, extra = {}) =>
    win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  try {
    // 1. The synthetic fixture.
    await loadWorkbenchPage(win, new URL('/tests/fixtures/suggestions.html', process.env.GNOSIS_WORKBENCH_URL).href);
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await wait("!!document.querySelector('#draft .comment-suggestion')");
    // Suggest change: the block holds the lines, and the caret is at the end of the last one.
    const composed = '```suggestion\n  for (const task of pending) {\n    run(task);\n  }\n```\n';
    await wait(`document.querySelector('#composer textarea').value===${JSON.stringify(composed)}`);
    assert.equal(
      await js("(t=>t.value.slice(0,t.selectionStart))(document.querySelector('#composer textarea'))"),
      '```suggestion\n  for (const task of pending) {\n    run(task);\n  }',
      'The caret is inside the suggestion'
    );
    // The toolbar's Suggested change on an empty selection inserts the same lines; with a selection it wraps it.
    await js(
      "(()=>{const t=document.querySelector('#composer textarea');t.focus();t.select();document.execCommand('insertText',false,'Nit:')})()"
    );
    await js("document.querySelector('#composer [aria-label=\"Suggested change\"]').click()");
    await wait(
      `document.querySelector('#composer textarea').value===${JSON.stringify(`Nit:\n\n${composed}`)}`
    );
    // Its preview is a diff: a block that keeps the lines reads as unchanged.
    await js(
      "(()=>{const t=document.querySelector('#composer textarea');t.focus();t.select();document.execCommand('insertText',false,'Nit:\\n\\n```suggestion\\n  for (const task of pending) run(task);\\n```')})()"
    );
    await js(
      "(()=>{const tab=[...document.querySelectorAll('#composer [role=tab]')].find(e=>e.textContent==='Preview');tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));tab.click()})()"
    );
    await wait("document.querySelector('#composer .comment-suggestion')?.dataset.suggestion==='diff'");
    assert.deepEqual(
      await js("[...document.querySelectorAll('#composer .comment-suggestion-diff > *')].map(r=>r.dataset.row)"),
      ['removed', 'removed', 'removed', 'added']
    );
    // On deleted lines the toolbar's Suggested change says why and does nothing.
    assert.equal(
      await js("document.querySelector('#deleted [aria-label=\"Suggested change\"]').getAttribute('aria-disabled')"),
      'true'
    );
    assert.match(
      await js<string>("document.querySelector('#deleted [aria-label=\"Suggested change\"]').title"),
      /new side/
    );
    await js(
      "(()=>{const t=document.querySelector('#deleted textarea');t.focus();document.execCommand('insertText',false,'x');document.querySelector('#deleted [aria-label=\"Suggested change\"]').click()})()"
    );
    assert.equal(await js("document.querySelector('#deleted textarea').value"), 'x');
    // GitHub threads: a diff from the comment's hunk; an empty block deletes the lines; an older comment without its
    // original lines keeps the box and says why.
    assert.deepEqual(
      await js(
        "[...document.querySelectorAll('#thread .comment-suggestion')].map(s=>[s.dataset.suggestion,[...s.querySelectorAll('.comment-suggestion-diff > *')].map(r=>r.dataset.row).join(' ')])"
      ),
      [
        ['diff', 'removed removed removed added'],
        ['diff', 'removed removed removed'],
      ]
    );
    assert.match(await js<string>("document.querySelectorAll('#thread .comment-suggestion')[1].textContent"), /Deletes these lines/);
    assert.equal(await js("document.querySelector('#older .comment-suggestion').dataset.suggestion"), 'unavailable');
    assert.match(
      await js<string>("document.querySelector('#older .comment-suggestion-note').textContent"),
      /Can’t show the change: the original lines aren’t available/
    );
    assert.equal(await js("document.querySelectorAll('#older .comment-suggestion-diff').length"), 0, 'Never a diff against unknown lines');
    // A draft suggestion is a diff.
    assert.equal(
      await js("[...document.querySelectorAll('#draft .comment-suggestion-diff > *')].map(r=>r.dataset.row+':'+r.textContent).join('|')"),
      'removed:-  return pending.length;|added:+  return pending.length > 0 ? pending.length : 0;'
    );
    await capture('fixture-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('fixture-dark');

    // 2. Changes in the workbench.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary`);
    // CI desktops may be narrower than the window (Windows: 1024 px), and a narrow PR header moves Drafts into its ⋯
    // menu: lay the page out at the size the steps below assume, whatever the screen.
    await setViewport(win, 1280, 860);
    await waitForWorkbenchQueue(win.webContents);
    await js(`(()=>{
      window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].flatMap(e=>e.shadowRoot?window.deepAll(selector,e.shadowRoot):[])];
      window.workerRow=()=>[...document.querySelectorAll('.commit-stream-row')].find(r=>r.dataset.file?.endsWith('src/worker.ts'))??document.createElement('div');
      window.suggestButton=()=>[...window.workerRow().querySelectorAll('.changes-file-actions button')].find(b=>b.textContent.trim()==='Suggest change');
      window.lineNumber=(line,type)=>window.deepAll('[data-column-number]',window.workerRow()).find(e=>e.getAttribute('data-column-number')===String(line)&&e.getAttribute('data-line-type')===type);
      window.commentWrites=[];
      window.electronAPI.createReviewComment=async request=>{window.commentWrites.push(request)};
    })()`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR overview')");
    await js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Open PR overview').click()");
    await wait("[...document.querySelectorAll('[role=tab]')].some(e=>e.textContent.startsWith('Changes'))");
    await js(
      "(()=>{const t=[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent.startsWith('Changes'));t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));t.click()})()"
    );
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='worker.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='worker.ts').click()");
    await wait("!!window.lineNumber(36,'change-addition')");
    // Nothing selected: the action says how to start.
    assert.equal(await js("window.suggestButton().getAttribute('aria-disabled')"), 'true');
    assert.match(await js<string>('window.suggestButton().title'), /Select new lines/);
    const select = async (start: [number, string], end: [number, string]) => {
      await js(`window.lineNumber(...${JSON.stringify(start)}).scrollIntoView({block:'center',behavior:'instant'});null`);
      // The stream may settle its scroll after a jump: measure once both rows stay put.
      let last = '';
      for (let i = 0; i < 100; i++) {
        const now = await js<string>(
          `JSON.stringify([${JSON.stringify(start)},${JSON.stringify(end)}].map(p=>window.lineNumber(...p).getBoundingClientRect().top))`
        );
        if (now === last) break;
        last = now;
        await new Promise((r) => setTimeout(r, 50));
      }
      const points = await js<{ x: number; y: number }[]>(
        `[${JSON.stringify(start)},${JSON.stringify(end)}].map(p=>{const r=window.lineNumber(...p).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})`
      );
      await mouse('mouseMoved', points[0], { button: 'none' });
      await mouse('mousePressed', points[0], { clickCount: 1, buttons: 1 });
      await mouse('mouseMoved', { x: points[1].x, y: points[1].y + 1 }, { buttons: 1 });
      await mouse('mouseMoved', points[1], { buttons: 1 });
      await mouse('mouseReleased', points[1], { clickCount: 1 });
    };
    // A deleted line takes a comment, not a suggestion: the action stays, disabled, with the reason.
    await select([36, 'change-deletion'], [35, 'context']);
    await wait("window.suggestButton()?.title.includes('new side')");
    assert.equal(await js("window.suggestButton().getAttribute('aria-disabled')"), 'true');
    await js('window.suggestButton().click()');
    assert.equal(await js("!!document.querySelector('.changes-comment-composer')"), false, 'Nothing opens on deleted lines');
    // New lines: Suggest change opens the composer holding exactly them.
    await select([35, 'context'], [36, 'change-addition']);
    await wait("window.suggestButton()?.getAttribute('aria-disabled')===null");
    await js('window.suggestButton().click()');
    await wait("!!document.querySelector('.changes-comment-composer textarea')");
    assert.match(await js<string>("document.querySelector('.changes-comment-composer label').textContent"), /new lines 35–36/);
    // src/worker.ts's new lines 35 and 36 in the workbench fixture.
    const lines = 'const value34 = 34;\nconst value35 = 36;';
    assert.equal(
      await js("document.querySelector('.changes-comment-composer textarea').value"),
      `\`\`\`suggestion\n${lines}\n\`\`\`\n`,
      'The suggestion holds exactly the selected new lines'
    );
    await wait("document.activeElement===document.querySelector('.changes-comment-composer textarea')");
    await js(
      "(()=>{const t=document.querySelector('.changes-comment-composer textarea');const v=t.value.replace(/= 36;/,'= 35;');t.select();document.execCommand('insertText',false,'Off by one:\\n\\n'+v)})()"
    );
    await js(
      "(()=>{const tab=[...document.querySelectorAll('.changes-comment-composer [role=tab]')].find(e=>e.textContent==='Preview');tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));tab.click()})()"
    );
    await wait("document.querySelector('.changes-comment-composer .comment-suggestion')?.dataset.suggestion==='diff'");
    await capture('changes-composer');
    await js("[...document.querySelectorAll('.changes-comment-composer button')].find(b=>b.textContent.trim()==='Add to review').click()");
    await wait("document.querySelector('.changes-pending-comment .comment-suggestion')?.dataset.suggestion==='diff'");
    assert.deepEqual(
      await js("[...document.querySelectorAll('.changes-pending-comment .comment-suggestion-diff > *')].map(r=>r.dataset.row)"),
      ['context', 'removed', 'added']
    );
    assert.equal(await js('window.commentWrites.length'), 0, 'A draft posts nothing');
    await capture('changes-draft');
    // The Drafts list shows it as a diff too.
    await js(
      "[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('Drafts')&&b.checkVisibility()).click()"
    );
    await wait("document.querySelector('.changes-drafts .comment-suggestion')?.dataset.suggestion==='diff'");
    await js("[...document.querySelectorAll('.changes-drafts button')].find(b=>b.textContent.trim()==='Close drafts').click()");
    // The command palette lists Suggest change while lines are selected, and opens the composer from the keyboard.
    await select([33, 'context'], [34, 'context']);
    await wait("window.suggestButton()?.getAttribute('aria-disabled')===null");
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,bubbles:true}))");
    await wait("!!document.querySelector('[role=dialog] input')");
    await js("document.querySelector('[role=dialog] input').focus()");
    await win.webContents.insertText('Suggest change');
    await wait("[...document.querySelectorAll('[role=dialog] [role=option]')].some(o=>o.textContent.trim()==='Suggest change')");
    await js("document.querySelector('[role=dialog] input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
    await wait("document.querySelector('.changes-comment-composer label')?.textContent.includes('new lines 33–34')");
    await wait("document.querySelector('.changes-comment-composer textarea').value.startsWith('```suggestion\\n')");
    console.log(
      'Suggestions passed: Suggest change and the toolbar fill the selected lines, previews, threads and drafts render diffs, unknown lines fail closed, deleted lines say why, palette.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    app.exit(1);
  }
});
