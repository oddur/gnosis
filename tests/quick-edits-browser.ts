import { loadWorkbenchPage } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

/**
 * Quick edits (#405, phase 6), on tests/fixtures/quick-edits.html with main mocked:
 * - refusals Gnosis knows before the click: a deleted file and a Git LFS file, and Edit here on deleted lines;
 * - Edit here opens the editor at the selected line; saving stages the edit (CRLF kept) and shows "Your uncommitted
 *   edit"; Escape closes the editor and stages nothing;
 * - three files: the bar reads "Edits in 3 files", the command palette lists the actions, and the confirmation lists
 *   the three diffs; Enter in the message commits nothing; a moved head keeps the edits; then one commit holds all three;
 * - the head moves: an unchanged file keeps its edit, a changed one is marked "The file changed. Re-apply your edit";
 * - Discard edits asks first, with Keep editing focused.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1100,
    height: 900,
    show: true,
    webPreferences: { backgroundThrottling: false, partition: `quick-edits-${Date.now()}` },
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
    throw new Error(`Timed out: ${code}\n${(await js<string>('document.body.innerText')).slice(0, 3000)}`);
  };
  const shots = path.resolve('.impeccable/review/quick-edits');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    await js('document.fonts.ready');
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  // Keys go through the DevTools input domain, which delivers to the focused element without OS window focus (Linux CI
  // may not give it). Only a plain Enter types its text.
  const key = async (name: 'Escape' | 'Enter', modifiers: ('meta' | 'control')[] = []) => {
    const bits = modifiers.reduce((sum, m) => sum + (m === 'meta' ? 4 : 2), 0);
    for (const type of ['keyDown', 'keyUp'] as const)
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type,
        key: name,
        code: name,
        windowsVirtualKeyCode: name === 'Enter' ? 13 : 27,
        modifiers: bits,
        ...(type === 'keyDown' && name === 'Enter' && !bits ? { text: '\r' } : {}),
      });
    await new Promise((r) => setTimeout(r, 50));
  };
  const q = (section: string, selector: string) => `document.querySelector('#${section} ${selector}')`;
  const editor = (section: string) =>
    `${q(section, '[data-conflict-file-editor] diffs-container')}?.shadowRoot?.querySelector('[contenteditable=true]')`;
  const type = async (section: string, text: string) => {
    await wait(`!!${editor(section)} && ${editor(section)}.getRootNode().activeElement===${editor(section)}`);
    await win.webContents.debugger.sendCommand('Input.insertText', { text });
    await wait(`!${q(section, '[data-conflict-file-save]')}.disabled`);
  };
  const dialog = "document.querySelector('.suggestion-commit-dialog')";
  const commitButton = `${dialog}?.querySelector('[data-suggestion-commit]')`;
  const bar = "document.querySelector('[data-suggestion-batch-bar]')";
  try {
    await loadWorkbenchPage(win, new URL('/tests/fixtures/quick-edits.html', process.env.GNOSIS_WORKBENCH_URL).href);
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await wait(`!!${q('queue', '[data-quick-edit-file]')}`);

    // Refusals Gnosis knows before the click.
    assert.equal(await js(`${q('deleted', '[data-quick-edit-file]')}.getAttribute('aria-disabled')`), 'true');
    assert.match(await js<string>(`${q('deleted', '[data-quick-edit-file]')}.title`), /deleted in the PR/);
    assert.match(await js<string>(`${q('lfs', '[data-quick-edit-file]')}.title`), /Git LFS/);
    await js(`${q('lfs', '[data-quick-edit-file]')}.click()`);
    assert.equal(await js(`!!${q('lfs', '[data-quick-edit-pane]')}`), false, 'A refused Edit file opens nothing');
    await js(`${q('queue', '[data-select-old]')}.click()`);
    await wait(`${q('queue', '[data-quick-edit-here]')}?.getAttribute('aria-disabled')==='true'`);
    assert.match(await js<string>(`${q('queue', '[data-quick-edit-here]')}.title`), /not deleted ones/);

    // Edit here: the editor at the selected line; saving stages, keeping the file's CRLF line endings.
    await js(`${q('queue', '[data-select-new]')}.click()`);
    await wait(`!${q('queue', '[data-quick-edit-here]')}.hasAttribute('aria-disabled')`);
    await js(`${q('queue', '[data-quick-edit-here]')}.click()`);
    await type('queue', '  // Bounded by LIMIT.\n');
    assert.match(await js<string>(`${q('queue', '.conflict-block-header')}.textContent`), /Edit src\/queue\.ts.*At 1234567, the PR’s head\. Saving stages your edit/);
    await capture('editor');
    await js(`${q('queue', '[data-conflict-file-save]')}.click()`);
    await wait(`!!${q('queue', '[data-staged-edit=current]')}`);
    assert.equal(
      await js('window.fixture.edits[0].text'),
      'export function drain(queue: Queue) {\r\n  const pending = queue.take();\r\n  // Bounded by LIMIT.\r\n  for (const task of pending) run(task);\r\n}\r\n',
      'Inserted at line 3, every line in CRLF'
    );
    assert.match(await js<string>(`${q('queue', '[data-staged-edit]')}.textContent`), /Your uncommitted edit · \+1 −0/);
    assert.deepEqual(await js(`[...${q('queue', '[data-staged-edit] .comment-suggestion-diff')}.children].map(r=>r.dataset.row)`), [
      'context',
      'context',
      'added',
      'context',
      'context',
    ]);
    await wait(`${bar}?.textContent.startsWith('Edit in 1 file')`);

    // Escape closes the editor and stages nothing.
    await js(`${q('readme', '[data-quick-edit-file]')}.click()`);
    await type('readme', 'Not kept.\n');
    await key('Escape');
    await wait(`!${q('readme', '[data-quick-edit-pane]')}`);
    assert.equal(await js('window.fixture.edits.length'), 1);

    // Two more files, staged with Cmd/Ctrl+Enter.
    for (const section of ['worker', 'readme']) {
      await js(`${q(section, '[data-quick-edit-file]')}.click()`);
      await type(section, `// ${section}\n`);
      await key('Enter', [process.platform === 'darwin' ? 'meta' : 'control']);
      await wait(`!!${q(section, '[data-staged-edit=current]')}`);
    }
    await wait(`${bar}?.textContent.startsWith('Edits in 3 files')`);
    await capture('staged');

    // Every action is in the command palette.
    await js('window.fixture.palette()');
    await wait("document.body.textContent.includes('Review and commit edits')");
    const palette = await js<string>('document.body.textContent');
    for (const label of ['Edit file again', 'Edit here', 'Discard edit…', 'Discard edits…']) assert.ok(palette.includes(label), label);
    await key('Escape');
    await wait("!document.body.textContent.includes('Review and commit edits')");

    // Review and commit: the three diffs, the branch, the message; a moved head commits nothing and keeps the edits.
    await js("window.fixture.scenario='moved'");
    await js("document.querySelector('[data-suggestion-batch-commit]').click()");
    await wait(`${commitButton}?.disabled===false`);
    const text = await js<string>(`${dialog}.textContent`);
    assert.match(text, /Commit your edits in 3 files/);
    assert.match(text, /Commits to[\s\S]*feature\/drain[\s\S]*in acme\/queue/);
    assert.match(text, /Commits only if the branch is still at 1234567\. Checks run again\./);
    assert.match(text, /Approvals may be dismissed/);
    assert.deepEqual(await js(`[...${dialog}.querySelectorAll('[data-commit-edit]')].map(e=>e.dataset.commitEdit)`), [
      'src/queue.ts',
      'src/worker.ts',
      'README.md',
    ]);
    assert.equal(await js(`${dialog}.querySelector('textarea').value`), 'Update 3 files');
    assert.equal(await js(`${commitButton}.textContent`), 'Commit to feature/drain');
    await wait(`document.activeElement===${dialog}.querySelector('textarea')`);
    await capture('confirm');
    // No single-key commit: Enter in the message is a new line.
    await js(`(t=>{t.focus();t.setSelectionRange(t.value.length,t.value.length)})(${dialog}.querySelector('textarea'))`);
    await key('Enter');
    await wait(`${dialog}.querySelector('textarea').value.endsWith('\\n')`);
    assert.equal(await js('window.fixture.commits.length'), 0, 'Enter commits nothing');
    await js(`${commitButton}.click()`);
    await wait(`!!${dialog}?.querySelector('[data-suggestion-refusal=moved]')`);
    assert.match(await js<string>(`${dialog}.querySelector('[data-suggestion-refusal]').textContent`), /Nothing was committed\. Your edits are kept\./);
    assert.equal(await js(`${commitButton}.disabled`), true);
    await js(`[...${dialog}.querySelectorAll('button')].find(b=>b.textContent==='Cancel').click()`);
    await wait(`!${dialog}`);
    assert.equal(await js('window.fixture.edits.length'), 3, 'The edits are kept');

    // One commit holds all three.
    await js("window.fixture.scenario=''");
    await js("document.querySelector('[data-suggestion-batch-commit]').click()");
    await wait(`${commitButton}?.disabled===false`);
    await js(`${commitButton}.click()`);
    await wait(`!${dialog}`);
    assert.equal(await js('window.fixture.commits.length'), 2);
    assert.deepEqual(await js('window.fixture.commits[1].edits'), ['src/queue.ts', 'src/worker.ts', 'README.md']);
    assert.deepEqual(await js('window.fixture.commits[1].picks'), []);
    assert.equal(await js('window.fixture.commits[1].headSha'), '1234567'.padEnd(40, '0'));
    await wait(`!${bar} && !document.querySelector('[data-staged-edit]')`);

    // The head moves: README.md is unchanged there and keeps its edit; src/worker.ts changed and is marked.
    for (const section of ['worker', 'readme']) {
      await js(`${q(section, '[data-quick-edit-file]')}.click()`);
      await type(section, `// ${section} again\n`);
      await js(`${q(section, '[data-conflict-file-save]')}.click()`);
      await wait(`!!${q(section, '[data-staged-edit=current]')}`);
    }
    await js('window.moveHead()');
    await wait(`!!${q('worker', '[data-staged-edit=stale]')} && !!${q('readme', '[data-staged-edit=current]')}`);
    assert.match(await js<string>(`${q('worker', '[data-staged-edit]')}.textContent`), /The file changed\. Re-apply your edit\./);
    assert.equal(await js("window.fixture.edits.find(e=>e.path==='README.md').headSha"), '89abcde'.padEnd(40, '0'));
    await wait(`${bar}?.textContent.startsWith('Edit in 1 file · 1 edit to re-apply')`);
    await capture('head-moved');
    // Re-apply opens the new version, with your earlier edit re-applied or offered to copy.
    await js(`${q('worker', '[data-staged-edit-open]')}.click()`);
    await wait(`!!${q('worker', '[data-quick-edit-reapply]')}`);
    assert.equal(await js('window.fixture.opens.at(-1).headSha'), '89abcde'.padEnd(40, '0'), 'Opened on the head shown');
    await capture('reapply');
    await js(`${q('worker', '.conflict-block-actions button:last-child')}.click()`);
    await wait(`!${q('worker', '[data-quick-edit-pane]')}`);

    // Discard edits asks first; Keep editing has focus, so no single key discards.
    await js("document.querySelector('[data-staged-edits-discard]').click()");
    await wait("!!document.querySelector('.quick-edit-discard-dialog')");
    assert.match(await js<string>("document.querySelector('.quick-edit-discard-dialog').textContent"), /Discard your edits in 2 files\?/);
    await wait("document.activeElement?.textContent==='Keep editing'");
    await capture('discard');
    assert.equal(await js('window.fixture.edits.length'), 2, 'Nothing discarded before you confirm');
    await js("document.querySelector('[data-staged-edit-discard-confirm]').click()");
    await wait(`!document.querySelector('.quick-edit-discard-dialog') && !${bar}`);
    assert.equal(await js('window.fixture.edits.length'), 0);
    console.log(
      'Quick edits passed: refusals, Edit here at the line, staging with CRLF kept, Escape stages nothing, palette actions, three files in one commit after a confirmation with three diffs, no single-key commit, moved head keeps edits, head-moved carry and stale marking, Discard edits asks first.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    app.exit(1);
  }
});
