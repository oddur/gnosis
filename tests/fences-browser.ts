import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, settleStill, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import { explanationExportHtml } from '../lib/explanation-export-html';
import { validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';
import { FENCE_CARDS, FENCES_FILE } from './fixtures/fences';

/**
 * Fences (lib/fences.ts) on the workbench fixture's `?fences` scenario (tests/fixtures/fences.ts): "Fix reconnect" removes
 * two guards, and the faked main process says an earlier fix added each. Changes shows a note on each guard's first
 * removed line, with an icon and a label, and the note opens the card: when and where it was added, the PR's title as
 * written, its author, "This PR removes it." and a link. The Explanation's diff shows the same notes, and its overview
 * the line "This PR removes 2 earlier fixes", whose numbers open the cards in the code. An export carries the cards and
 * the line.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 900, show: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((e: unknown) => {
      throw new Error(`${code}: ${String(e)}`);
    }) as Promise<T>;
  const dump =
    "({tab:document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent,files:[...document.querySelectorAll('section[aria-label]')].map(s=>s.getAttribute('aria-label')).slice(0,12),fences:[...document.querySelectorAll('[data-fence]')].map(e=>e.dataset.fence+'@'+e.dataset.fenceAt),line:document.querySelector('[data-fences-line]')?.textContent,cards:[...document.querySelectorAll('[data-fence-card]')].map(e=>e.textContent),sections:document.querySelectorAll('[data-explanation-section]').length,error:document.querySelector('details pre')?.textContent})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  const press = (label: string) =>
    js(
      `(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.checkVisibility({visibilityProperty:true})&&b.textContent.trim()===${JSON.stringify(label)});if(!e)throw Error('Missing button '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/review/fences');
  /** With screenshots on, the view in light and in dark; the theme is the page's `dark` class. */
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await js(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
      await settleStill(win);
      fs.writeFileSync(path.join(shots, `${name}-${theme}.png`), (await captureStill(win)).toPNG());
    }
    await js("document.documentElement.classList.remove('dark')");
  };
  const [first, second] = FENCE_CARDS;
  const note = (id: string, within = 'document') => `${within}.querySelector('[data-fence=${JSON.stringify(id)}]')`;
  /** The open card's parts, as text. */
  const cardText = (id: string) =>
    js<Record<string, string>>(
      `(()=>{const c=document.querySelector('[data-fence-card=${JSON.stringify(id)}]');return {added:c.querySelector('.fence-card-added').textContent,title:c.querySelector('.fence-card-title').textContent,author:c.querySelector('.fence-card-author')?.textContent??'',removes:c.querySelector('.fence-card-removes').textContent,link:c.querySelector('.fence-card-link').textContent.trim(),href:c.querySelector('.fence-card-link').href}})()`
    );
  const checkCard = async (id: string, card: (typeof FENCE_CARDS)[number]) => {
    const text = await cardText(id);
    assert.match(text.added, new RegExp(`^Added (\\d+ (days|months|years) ago|today|yesterday) in #${card.origin.number}$`), text.added);
    assert.equal(text.title, card.origin.title, 'the PR title, verbatim');
    assert.equal(text.author, `by ${card.origin.author}`);
    assert.equal(text.removes, 'This PR removes it.');
    assert.match(text.link, new RegExp(`^Open #${card.origin.number}`));
    assert.equal(text.href, card.origin.url);
  };
  try {
    // ── Changes: a note on each removed guard, and its card ──
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?fences&theme=light`);
    await js("document.title='Gnosis — fences checks'");
    await waitForWorkbenchQueue(win.webContents);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR')", 'Open PR');
    await press('Open PR');
    await wait("!!document.querySelector('.pr-description')", 'the PR page');
    await press('Changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent==='Changes'", 'the Changes tab');
    const file = `document.querySelector('section[aria-label=${JSON.stringify(FENCES_FILE)}]')`;
    await wait(`!!${file}`, 'the file with removed guards');
    await js(`${file}.scrollIntoView({block:'start'})`);
    await wait(`!!${note(first.id, file)}&&!!${note(second.id, file)}`, 'a note on each removed guard');
    // Each at its guard's first removed line, with an icon and a label: never colour alone.
    assert.deepEqual(
      await js<string[]>(`[...${file}.querySelectorAll('[data-fence]')].map(e=>e.dataset.fenceAt)`),
      ['old:2', 'old:6']
    );
    const button = `${note(first.id, file)}.querySelector('[data-fence-open]')`;
    assert.equal(await js(`${note(first.id, file)}.querySelector('svg').getAttribute('aria-hidden')`), 'true', 'the icon is decoration');
    assert.match(await js<string>(`${button}.getAttribute('aria-label')`), /^Removes a guard added in #312/);
    assert.equal(await js<string>(`${button}.textContent`), 'Removes a guard from #312');
    await js(`${button}.click()`);
    await wait(`!!document.querySelector('[data-fence-card=${JSON.stringify(first.id)}]')`, 'the card opens');
    await checkCard(first.id, first);
    await capture('changes-card');
    await js(`${button}.click()`);
    await wait(`!document.querySelector('[data-fence-card=${JSON.stringify(first.id)}]')`, 'the note closes it again');

    // ── Explanation: the same notes in the code column, and the overview's line ──
    await press('Explanation');
    await wait("!!document.querySelector('.explanation-reader')", 'the reader');
    const line = "document.querySelector('.explanation-introduction [data-fences-line]')";
    await wait(`!!${line}`, 'the fence line');
    assert.match(await js<string>(`${line}.textContent`), /^This PR removes 2 earlier fixes: #312 · #298$/);
    assert.deepEqual(await js<string[]>(`[...${line}.querySelectorAll('[data-fence-item]')].map(b=>b.dataset.fenceItem)`), [first.id, second.id]);
    // The second number goes to section 1's code and opens its card there.
    await js(`${line}.querySelector('[data-fence-item=${JSON.stringify(second.id)}]').click()`);
    const section = "document.querySelector('[data-explanation-section=\"1\"]')";
    await wait(`!!${note(first.id, section)}&&!!${note(second.id, section)}`, 'the notes in the explanation diff');
    await wait(`!!document.querySelector('[data-fence-card=${JSON.stringify(second.id)}]')`, 'the line opens the card');
    await checkCard(second.id, second);
    await capture('explanation-card');
    await js(`${line}.scrollIntoView({block:'center'})`);
    await capture('explanation-line');
    assert.deepEqual(await js<string[]>(`[...${section}.querySelectorAll('[data-fence]')].map(e=>e.dataset.fenceAt)`), ['old:2', 'old:6'], 'diff parity');

    // ── An export: the cards' data, and the line ──
    await loadWorkbenchPage(win, `${(process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-export.html')}?code=diffs&fixture=fences`, {
      ready: 'document.documentElement.dataset.snapshotBuilt !== undefined',
    });
    assert.equal(await js('window.__snapshotError ?? ""'), '', 'the snapshot builds');
    const snapshot = JSON.parse(await js<string>('window.__snapshotJson')) as ExplanationSnapshot;
    assert.deepEqual(snapshot.fences, FENCE_CARDS, 'the cards, as data');
    const valid = validateExplanationSnapshot(snapshot);
    assert.ok(valid.ok, valid.ok ? '' : valid.error);
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-fences-export-'));
    const exported = path.join(out, 'fences.html');
    fs.writeFileSync(exported, explanationExportHtml(fs.readFileSync(process.env.GNOSIS_READER_TEMPLATE ?? '', 'utf8'), snapshot));
    await win.loadURL(pathToFileURL(exported).href);
    await wait("document.documentElement.dataset.snapshotReady !== undefined || document.documentElement.dataset.snapshotError !== undefined", 'the reader starts');
    assert.equal(await js('document.documentElement.dataset.snapshotError ?? ""'), '', 'the snapshot reads');
    const exportedLine = "document.querySelector('[data-snapshot-section=\"0\"] [data-fences-line]')";
    await wait(`!!${exportedLine}`, 'the line in the export');
    assert.match(await js<string>(`${exportedLine}.textContent`), /^This PR removes 2 earlier fixes: #312 · #298/);
    // With no notes to go to, a number opens its card under the line.
    await js(`${exportedLine}.querySelector('[data-fence-item=${JSON.stringify(first.id)}]').click()`);
    await wait(`!!${exportedLine}.querySelector('[data-fence-card=${JSON.stringify(first.id)}]')`, 'the card under the line');
    await checkCard(first.id, first);
    fs.rmSync(out, { recursive: true, force: true });
    console.log('Fences checks passed.');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
