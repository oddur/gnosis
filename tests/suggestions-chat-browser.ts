import { loadWorkbenchPage, setViewport } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

/**
 * Chat-drafted suggestions (#405, phase 5), on tests/fixtures/suggestions-chat.html, with the chat run mocked (no model
 * is called):
 * - Suggest a change… drafts into the composer: it shows Drafting with the model, then the suggestion as unsaved text
 *   labelled "Drafted by", with the Bot icon; nothing is posted; Stop and a failed run leave the text alone;
 * - a draft whose lines changed meanwhile is not inserted, and the composer says so;
 * - the selection bar's Suggest a change… takes an optional instruction, and is disabled with the reason when chat
 *   can't draft;
 * - file chat's Use as suggestion puts the answer's suggestion block in the composer, labelled.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { backgroundThrottling: false, partition: `suggestions-chat-${Date.now()}` },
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
  const shots = path.resolve('.impeccable/review/suggestions-chat');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    await js('document.fonts.ready');
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  // Selects code in a fixture diff as a reader does: the keyboard leaves the composer, then the rows are selected.
  const select = (id: string, from: number, to: number) =>
    js(
      `(()=>{document.activeElement?.blur();const rows=[...document.querySelectorAll('#${id} [data-line]')];const r=document.createRange();r.setStart(rows[${from}].firstChild,2);r.setEnd(rows[${to}].firstChild,8);const s=getSelection();s.removeAllRanges();s.addRange(r);document.dispatchEvent(new Event('selectionchange'));})()`
    );
  try {
    await loadWorkbenchPage(
      win,
      new URL('/tests/fixtures/suggestions-chat.html', process.env.GNOSIS_WORKBENCH_URL).href
    );
    // CI desktops may be narrower than the window (Windows: 1024 px): lay the fixture out at a known size.
    await setViewport(win, 1280, 900);
    await wait("!!document.querySelector('#drafted textarea')");
    const composed =
      '```suggestion\n  const items = load();\n  if (!items.length) return undefined;\n  return items[0];\n```\n';

    // 1. Suggest a change… drafts into the composer as unsaved, labelled text.
    await js("suggestionsChat.start('drafted','handle the empty list')");
    await wait(
      "document.querySelector('#drafted [data-drafted-suggestion=running]')?.textContent.includes('Drafting a suggestion with Sonnet 5.5')"
    );
    const sent = await js<{ instruction: string; lines: string[]; startLine: number; line: number; provider: string }>(
      'suggestionsChat.requests[0]'
    );
    assert.deepEqual(
      {
        instruction: sent.instruction,
        lines: sent.lines,
        startLine: sent.startLine,
        line: sent.line,
        provider: sent.provider,
      },
      {
        instruction: 'handle the empty list',
        lines: ['  const items = load();', '  return items[0];'],
        startLine: 40,
        line: 41,
        provider: 'claude',
      }
    );
    await capture('drafting');
    await js(
      "suggestionsChat.finish(['  const items = load();','  if (!items.length) return undefined;','  return items[0];'])"
    );
    await wait(`document.querySelector('#drafted textarea').value===${JSON.stringify(composed)}`);
    await wait(
      "document.querySelector('#drafted [data-drafted-suggestion=generated]')?.textContent.includes('Drafted by Sonnet 5.5')"
    );
    assert.ok(
      await js('!!document.querySelector("#drafted [data-drafted-suggestion=generated] svg.lucide-bot")'),
      'The Bot icon labels it'
    );
    assert.equal(await js('!!document.querySelector("[class*=sparkles]")'), false, 'No Sparkles icon');
    // The caret is inside the suggestion; nothing was posted or saved on its own.
    assert.equal(
      await js("(t=>t.value.slice(0,t.selectionStart))(document.querySelector('#drafted textarea'))"),
      composed.slice(0, composed.lastIndexOf('\n```'))
    );
    assert.deepEqual(await js('suggestionsChat.posts'), []);
    // Its preview is a diff against the selected lines, as any suggestion.
    await js(
      "(()=>{const tab=[...document.querySelectorAll('#drafted [role=tab]')].find(e=>e.textContent==='Preview');tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));tab.click()})()"
    );
    await wait("document.querySelector('#drafted .comment-suggestion')?.dataset.suggestion==='diff'");
    await capture('drafted');
    await js(
      "(()=>{const tab=[...document.querySelectorAll('#drafted [role=tab]')].find(e=>e.textContent==='Write');tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));tab.click()})()"
    );

    // 2. Another draft while one is in: Stop leaves the text alone; a failure says why and inserts nothing.
    await js("suggestionsChat.start('drafted')");
    await wait("!!document.querySelector('#drafted [data-drafted-suggestion=running]')");
    await js("[...document.querySelectorAll('#drafted button')].find(b=>b.textContent.trim()==='Stop').click()");
    await wait("!document.querySelector('#drafted [data-drafted-suggestion=running]')");
    assert.equal(await js('suggestionsChat.cancelled.length'), 1, 'Stop cancels the chat run');
    assert.equal(await js("document.querySelector('#drafted textarea').value"), composed);
    await js("suggestionsChat.start('drafted')");
    await wait("!!document.querySelector('#drafted [data-drafted-suggestion=running]')");
    await js("suggestionsChat.fail('The answer held no replacement text, so nothing was drafted.')");
    await wait(
      "document.querySelector('#drafted [data-drafted-suggestion=problem]')?.textContent.includes('held no replacement text')"
    );
    assert.equal(await js("document.querySelector('#drafted textarea').value"), composed);

    // A newer draft replaces the suggestion in the text instead of adding a second one, and stays labelled.
    await js("suggestionsChat.start('drafted')");
    await wait("!!document.querySelector('#drafted [data-drafted-suggestion=running]')");
    await js("suggestionsChat.finish(['  return load()[0];'])");
    await wait(
      `document.querySelector('#drafted textarea').value===${JSON.stringify('```suggestion\n  return load()[0];\n```\n')}`
    );
    await wait(
      "document.querySelector('#drafted [data-drafted-suggestion=generated]')?.textContent.includes('Drafted by Sonnet 5.5')"
    );

    // 3. Lines that changed meanwhile: not inserted, and the composer says so.
    await js('suggestionsChat.offerChanged()');
    await wait(
      "document.querySelector('#changed [data-drafted-suggestion=problem]')?.textContent.includes('changed since the suggestion was drafted')"
    );
    assert.equal(await js("document.querySelector('#changed textarea').value"), '');
    assert.equal(await js('!!document.querySelector("#changed [data-drafted-suggestion=generated]")'), false);

    // 4. The selection bar: Suggest a change… next to Ask about this, with an optional instruction.
    await select('selection', 0, 1);
    await wait("!!document.querySelector('.review-selection-actions [data-suggest-a-change]')");
    assert.deepEqual(
      await js("[...document.querySelectorAll('.review-selection-actions button')].map(b=>b.textContent.trim())"),
      ['Ask about this', 'Suggest a change…', 'Copy']
    );
    await js("document.querySelector('.review-selection-actions [data-suggest-a-change]').click()");
    await wait("document.activeElement===document.querySelector('.review-selection-suggest input')");
    await win.webContents.insertText('use the existing retry helper');
    await capture('instruction');
    await js("document.querySelector('.review-selection-suggest').requestSubmit()");
    await wait('suggestionsChat.places.length===1');
    assert.deepEqual(await js('JSON.parse(JSON.stringify(suggestionsChat.places[0]))'), {
      place: {
        path: 'src/queue.ts',
        lines: [
          { line: 40, type: 'addition' },
          { line: 41, type: 'addition' },
        ],
        code: 'const items = load();\n  return',
      },
      instruction: 'use the existing retry helper',
    });
    await wait("!document.querySelector('.review-selection-actions')");
    // Unavailable: disabled, with the reason in its tooltip and read out on a press.
    await select('unavailable', 0, 0);
    await wait(
      "document.querySelector('.review-selection-actions [data-suggest-a-change]')?.getAttribute('aria-disabled')==='true'"
    );
    assert.match(
      await js<string>("document.querySelector('.review-selection-actions [data-suggest-a-change]').title"),
      /Claude was not found/
    );
    await js("document.querySelector('.review-selection-actions [data-suggest-a-change]').click()");
    await wait(
      "document.querySelector('.review-selection-actions [role=alert]')?.textContent.includes('Claude was not found')"
    );
    assert.equal(
      await js("!!document.querySelector('.review-selection-suggest')"),
      false,
      'No instruction field while unavailable'
    );
    assert.equal(await js('suggestionsChat.places.length'), 1);
    await capture('unavailable');
    await js('getSelection().removeAllRanges()');

    // 5. File chat: an answer with a suggestion block for the selection offers Use as suggestion.
    await js('suggestionsChat.openChat()');
    await wait("!!document.querySelector('#chat [data-use-as-suggestion]')");
    await js("document.querySelector('#chat [data-use-as-suggestion]').click()");
    await wait(`document.querySelector('#from-chat textarea').value===${JSON.stringify(composed)}`);
    await wait(
      "document.querySelector('#from-chat [data-drafted-suggestion=generated]')?.textContent.includes('Drafted by chat')"
    );
    await js("document.querySelector('#from-chat').scrollIntoView({block:'center'})");
    await capture('use-as-suggestion');
    console.log(
      'Chat-drafted suggestions passed: drafting, labelled unsaved insert, stop, failure, changed lines, selection bar with instruction and unavailable reason, Use as suggestion.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    app.exit(1);
  }
});
