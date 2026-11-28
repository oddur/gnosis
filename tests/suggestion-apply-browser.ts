import { loadWorkbenchPage } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

/**
 * Applying suggestions (#405, phases 3 and 4), on tests/fixtures/suggestion-apply.html with main mocked:
 * - Apply opens a confirmation with the exact diff, the branch and repository, the default message with its co-author
 *   trailer and the warnings; Enter in the message commits nothing; Commit sends the confirmed head and the message,
 *   and the suggestion then reads "Applied in abc1234";
 * - a batch: one alternative per comment, overlapping lines refused with the reason, "2 suggestions in 2 files", a head
 *   that moved keeps the batch and says the PR changed, then one commit applies both;
 * - refusals: a fork without maintainer edits says why, an outdated thread says why, a workflow file shows the
 *   permission prompt and can't be committed, and a thread without its PR offers nothing.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1100,
    height: 900,
    show: true,
    webPreferences: { backgroundThrottling: false, partition: `suggestion-apply-${Date.now()}` },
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
  const shots = path.resolve('.impeccable/review/suggestion-apply');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    await js('document.fonts.ready');
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  // A suggestion block's actions: `#section`, block `n`.
  const actions = (section: string, block = 0) =>
    `document.querySelector('#${section} [data-suggestion-actions="${block}"]')`;
  const dialog = "document.querySelector('.suggestion-commit-dialog')";
  const commitButton = `${dialog}?.querySelector('[data-suggestion-commit]')`;
  try {
    await loadWorkbenchPage(win, new URL('/tests/fixtures/suggestion-apply.html', process.env.GNOSIS_WORKBENCH_URL).href);
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await wait(`!!${actions('single')}`);

    // Refusals that Gnosis knows before the click.
    await wait(`!!${actions('fork')}`);
    assert.equal(await js(`${actions('fork')}.querySelector('[data-suggestion-apply]').getAttribute('aria-disabled')`), 'true');
    assert.match(
      await js<string>(`${actions('fork')}.querySelector('[data-suggestion-reason]').textContent`),
      /from a fork, and its author doesn’t allow edits from maintainers/
    );
    assert.equal(await js(`${actions('outdated')}.querySelector('[data-suggestion-apply]').getAttribute('aria-disabled')`), 'true');
    assert.match(await js<string>(`${actions('outdated')}.querySelector('[data-suggestion-reason]').textContent`), /earlier revision/);
    await js(`${actions('outdated')}.querySelector('[data-suggestion-apply]').click()`);
    assert.equal(await js(`!!${dialog}`), false, 'A refused Apply opens nothing');
    assert.equal(await js("document.querySelectorAll('#reader [data-suggestion-actions]').length"), 0, 'No PR, no actions');
    await capture('threads');

    // Apply one suggestion: the confirmation.
    await js(`${actions('single')}.querySelector('[data-suggestion-apply]').click()`);
    await wait(`${commitButton}?.disabled===false`);
    const text = await js<string>(`${dialog}.textContent`);
    assert.match(text, /Apply suggestion/);
    assert.match(text, /Commits to[\s\S]*feature\/drain[\s\S]*in acme\/queue/);
    assert.match(text, /Commits only if the branch is still at 1234567\. Checks run again\./);
    assert.match(text, /Approvals may be dismissed if the repository requires it\./);
    assert.match(text, /from @reviewer/);
    assert.deepEqual(
      await js(`[...${dialog}.querySelectorAll('.comment-suggestion-diff > *')].map(r=>r.dataset.row)`),
      ['removed', 'removed', 'removed', 'added']
    );
    assert.equal(
      await js(`${dialog}.querySelector('textarea').value`),
      'Apply suggestion from @reviewer\n\nCo-authored-by: reviewer <101+reviewer@users.noreply.github.com>'
    );
    await wait(`document.activeElement===${dialog}.querySelector('textarea')`);
    assert.equal(await js(`${commitButton}.textContent`), 'Commit to feature/drain');
    await capture('confirm-one');
    // No single-key commit: Enter in the message is a new line.
    // A real Enter, through the DevTools input domain, which delivers to the focused element without window focus.
    await js(`(t=>{t.focus();t.setSelectionRange(t.value.length,t.value.length)})(${dialog}.querySelector('textarea'))`);
    for (const type of ['keyDown', 'keyUp'] as const)
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      });
    await wait(`${dialog}.querySelector('textarea').value.endsWith('\\n')`);
    assert.equal(await js('window.commits.length'), 0, 'Enter commits nothing');
    await js(`${commitButton}.click()`);
    await wait(`!${dialog}`);
    assert.deepEqual(await js('window.commits[0].picks'), [{ threadId: 'T-single', commentId: 'C-single', block: 0 }]);
    assert.equal(await js('window.commits[0].headSha'), '1234567'.padEnd(40, '0'), 'The head the confirmation showed');
    assert.match(await js<string>('window.commits[0].message'), /^Apply suggestion from @reviewer\n\nCo-authored-by: reviewer/);
    await wait(`document.querySelector('#single [data-suggestion-applied]')?.textContent==='Applied in abc1234'`);

    // A batch: one alternative per comment, no overlapping lines.
    assert.equal(await js(`${actions('alternatives', 0)}.querySelector('.comment-suggestion-label').textContent`), 'Alternative 1 of 2');
    await js(`${actions('alternatives', 0)}.querySelector('[data-suggestion-batch=add]').click()`);
    await wait(`document.querySelector('[data-suggestion-batch-bar]')?.textContent.includes('1 suggestion in 1 file')`);
    assert.equal(await js(`!!${actions('alternatives', 0)}.querySelector('[data-suggestion-batch=remove]')`), true);
    assert.equal(await js(`${actions('alternatives', 1)}.querySelector('[data-suggestion-batch=add]').getAttribute('aria-disabled')`), 'true');
    assert.match(await js<string>(`${actions('alternatives', 1)}.querySelector('[data-suggestion-reason]').textContent`), /Another alternative from this comment/);
    assert.match(
      await js<string>(`${actions('overlap')}.querySelector('[data-suggestion-reason]').textContent`),
      /overlaps a suggestion in the batch on lines 41–43/
    );
    await js(`${actions('overlap')}.querySelector('[data-suggestion-batch=add]').click()`);
    await js(`${actions('alternatives', 1)}.querySelector('[data-suggestion-batch=add]').click()`);
    await js(`${actions('other')}.querySelector('[data-suggestion-batch=add]').click()`);
    await wait(`document.querySelector('[data-suggestion-batch-bar]')?.textContent.startsWith('2 suggestions in 2 files')`);
    await capture('batch-bar');

    // The head moved: nothing committed, the PR changed, the batch kept.
    await js("window.scenario='moved'");
    await js("document.querySelector('[data-suggestion-batch-commit]').click()");
    await wait(`${commitButton}?.disabled===false`);
    assert.match(await js<string>(`${dialog}.textContent`), /Apply 2 suggestions/);
    assert.equal(
      await js(`${dialog}.querySelector('textarea').value`),
      'Apply suggestions from code review\n\nCo-authored-by: maintainer <202+maintainer@users.noreply.github.com>\nCo-authored-by: reviewer <101+reviewer@users.noreply.github.com>'
    );
    assert.deepEqual(await js(`[...${dialog}.querySelectorAll('.suggestion-commit-file h3')].map(h=>h.textContent)`), ['src/worker.ts', 'src/drain.ts']);
    await js(`${commitButton}.click()`);
    await wait(`${dialog}?.querySelector('[data-suggestion-refusal=moved]')`);
    assert.match(
      await js<string>(`${dialog}.querySelector('[data-suggestion-refusal]').textContent`),
      /The PR changed since you opened this\. Nothing was committed\. Your batch is kept\./
    );
    assert.equal(await js(`${commitButton}.disabled`), true);
    await capture('confirm-moved');
    await js(`[...${dialog}.querySelectorAll('button')].find(b=>b.textContent==='Cancel').click()`);
    await wait(`!${dialog}`);
    assert.match(await js<string>("document.querySelector('[data-suggestion-batch-bar]').textContent"), /^2 suggestions in 2 files/);

    // Committed: one commit, both applied, the batch gone.
    await js("window.scenario=''");
    await js("document.querySelector('[data-suggestion-batch-commit]').click()");
    await wait(`${commitButton}?.disabled===false`);
    await js(`${commitButton}.click()`);
    await wait(`!${dialog}`);
    assert.equal(await js('window.commits.length'), 3, 'One commit for the batch');
    assert.deepEqual(await js('window.commits[2].picks.map(p=>p.commentId)'), ['C-alt', 'C-other']);
    await wait("!document.querySelector('[data-suggestion-batch-bar]')");
    await wait(`document.querySelector('#other [data-suggestion-applied]')?.textContent==='Applied in def5678'`);
    assert.equal(await js(`document.querySelector('#alternatives [data-suggestion-applied]')?.textContent`), 'Alternative 1 of 2Applied in def5678');

    // A workflow file without the permission: the prompt, and no commit.
    await js(`${actions('workflow')}.querySelector('[data-suggestion-apply]').click()`);
    await wait(`!!${dialog}?.querySelector('[data-workflow-push-warning]')`);
    assert.equal(await js(`${commitButton}.disabled`), true);
    assert.match(await js<string>(`${dialog}.textContent`), /Needs the workflow permission/);
    await capture('confirm-workflow');
    await js("document.documentElement.classList.add('dark')");
    await capture('confirm-workflow-dark');
    console.log(
      'Suggestion apply passed: confirmation with diff, branch, message and warnings; no single-key commit; applied state; batch rules; moved head keeps the batch; fork, outdated and workflow refusals.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    app.exit(1);
  }
});
