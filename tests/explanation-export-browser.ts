import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, session } from 'electron';
import { captureStill, loadWorkbenchPage, setViewport, screenshotsEnabled, settleStill, waitFor } from './workbench-ready';
import { assertDiffHues, diffHues } from './dependency-graph-hues';
import { explanationExportHtml, SNAPSHOT_SLOT } from '../lib/explanation-export-html';
import type { ExplanationSnapshot } from '../lib/explanation-snapshot';
import { encryptWithPassphrase, takePassFragment } from '../lib/passphrase-crypto';
import { checkSharedReader } from './share-reader-check';

/**
 * Export as HTML (docs: Exporting an explanation): the fixture page builds a snapshot of a synthetic explanation with the
 * app's renderers (tests/fixtures/explanation-export-page.tsx); it goes into the reader's page template as the main
 * process does it (src/explanation-export.ts), and the file opens from disk in a window of its own. Checks: the
 * sections render, the diagrams draw in both themes, J and K move between sections, `#s=` opens a section, the code and
 * its gaps show, phones fold the code under the prose, and the page makes no network request and breaks no policy.
 * Encrypted (lib/passphrase-crypto.ts): the dialog's Encrypt choices, and a file that opens on a passphrase screen,
 * refuses a wrong passphrase, then shows the same reader as the plain file, `#s=` included. A link's `#pass=` opens it
 * without the screen and leaves the URL, and the dialog offers that link ending after an encrypted export. Share link's
 * dialog runs on a fake gnosis.to: sign-in with GitHub's code, then a link with Copy, preview text and Sign out;
 * Settings › Shared links lists links with Copy link and Delete. Last, the same snapshot as a shared link, in the share
 * Worker's pages (tests/share-reader-check.ts).
 */
void app.whenReady().then(async () => {
  const fixture = new BrowserWindow({ width: 1200, height: 800, show: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-explanation-export-'));
  const shots = path.resolve('.impeccable/review/explanation-export');
  try {
    const template = fs.readFileSync(process.env.GNOSIS_READER_TEMPLATE ?? '', 'utf8');
    let lastBuilt: ExplanationSnapshot | undefined;
    const build = async (code: 'diffs' | 'none', fixtureName = '', change: (snapshot: ExplanationSnapshot) => ExplanationSnapshot = (value) => value, name = fixtureName) => {
      await loadWorkbenchPage(fixture, `${(process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-export.html')}?code=${code}${fixtureName ? `&fixture=${fixtureName}` : ''}`, {
        ready: "document.documentElement.dataset.snapshotBuilt !== undefined",
      });
      const error = (await fixture.webContents.executeJavaScript('window.__snapshotError ?? ""')) as string;
      assert.equal(error, '', 'the snapshot builds');
      const snapshot = JSON.parse((await fixture.webContents.executeJavaScript('window.__snapshotJson')) as string) as ExplanationSnapshot;
      const file = path.join(out, `${code}${name ? `-${name}` : ''}.html`);
      lastBuilt = change(snapshot);
      fs.writeFileSync(file, explanationExportHtml(template, lastBuilt));
      return pathToFileURL(file).href;
    };
    const fileUrl = await build('diffs');
    const diffsSnapshot = lastBuilt;
    // The same snapshot encrypted, as the main process writes it, at a low work factor (the app's is 600k).
    const PASSPHRASE = 'orbit maple sincere unwind gravy tadpole';
    const encrypted = await encryptWithPassphrase(lastBuilt, PASSPHRASE, { iterations: 2000 });
    const encryptedFile = path.join(out, 'diffs-encrypted.html');
    fs.writeFileSync(encryptedFile, explanationExportHtml(template, encrypted));
    const encryptedUrl = pathToFileURL(encryptedFile).href;
    // A browser without what decryption needs: the page's own first script takes DecompressionStream away.
    const unsupportedFile = path.join(out, 'diffs-encrypted-unsupported.html');
    fs.writeFileSync(unsupportedFile, explanationExportHtml(template.replace(SNAPSHOT_SLOT, `<script>window.DecompressionStream=undefined;</script>${SNAPSHOT_SLOT}`), encrypted));
    const unsupportedUrl = pathToFileURL(unsupportedFile).href;
    const noCodeUrl = await build('none');
    // Outlines, the Symbols line, gaps over changes shown elsewhere (#563) and a migration's schema view.
    const parityUrl = await build('diffs', 'parity');
    // With a Brief (lib/explanation-brief.ts): section 0 is the Brief.
    const briefUrl = await build('diffs', 'brief');
    // A file exported with Brief · Full (removed), from the Brief view: `view` is still read, and ignored.
    const oldBriefUrl = await build('diffs', 'brief', (snapshot) => ({ ...snapshot, view: 'brief' }) as ExplanationSnapshot, 'brief-old');
    // With "Can't tell" items (lib/explanation-cant-tell.ts): an open question, a research timeout and a removal.
    const cantTellUrl = await build('diffs', 'brief&cant-tell', undefined, 'brief-cant-tell');
    // Removals and an open question with research finished: no "Can't tell" item.
    const removalsUrl = await build('diffs', 'brief&cant-tell=removals', undefined, 'brief-removals');
    // The same without a Brief: the items show in the overview.
    const cantTellOverviewUrl = await build('diffs', 'plain&cant-tell', undefined, 'overview-cant-tell');
    // The dependency graph built from the code, with the removed deps/legacy/ folder folded (tests/fixtures/dependency-graph.ts).
    const dependenciesUrl = await build('diffs', 'dependencies');
    // The overview's own view of a large app's PR: test files left out and hub imports named in quiet notes.
    const hubsUrl = await build('diffs', 'dependency-hubs');
    // Sections with stable ids (lib/section-ids.ts), as an explanation updated after a push saves them.
    const stableUrl = await build(
      'diffs',
      '',
      (snapshot) => ({ ...snapshot, sections: snapshot.sections.map((section, index) => ({ ...section, stableId: `s${'abc'[index] ?? index}` })) }),
      'stable-ids'
    );

    // The export dialog (components/ExplanationExportDialog.tsx): Encrypt is off at first, and Export then sends the
    // snapshot alone, as before; on, a generated passphrase or the user's own, typed twice, with a weak warning.
    await loadWorkbenchPage(fixture, `${(process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-export.html')}?code=diffs&dialog`, {
      ready: "document.documentElement.dataset.snapshotBuilt !== undefined",
    });
    const dj = <T = unknown>(code: string) => fixture.webContents.executeJavaScript(code) as Promise<T>;
    const dialogDump =
      "({encrypt:document.querySelector('[data-export-encrypt]')?.dataset.exportEncrypt,submit:document.querySelector('[data-export-submit]')?.disabled,mode:document.querySelector('[data-passphrase-mode][aria-checked=true]')?.dataset.passphraseMode,generated:document.querySelector('[data-generated-passphrase]')?.textContent,strength:document.querySelector('[data-passphrase-strength]')?.dataset.passphraseStrength,weak:!!document.querySelector('[data-passphrase-weak]'),mismatch:!!document.querySelector('[data-passphrase-mismatch]'),done:!!document.querySelector('[data-export-done]'),copied:window.__copied,saves:window.__saves})";
    const dialogWait = (expression: string, label: string) => waitFor(fixture.webContents, expression, { label, dump: dialogDump });
    const submit = "document.querySelector('[data-export-submit]')";
    const saves = (n: number) => `(window.__saves??[]).length===${n}`;
    const typeInto = (selector: string, value: string) =>
      dj(`(()=>{const i=document.querySelector('${selector}');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await dialogWait(`document.querySelector('[data-export-encrypt]')?.dataset.exportEncrypt==='off'&&!document.querySelector('[data-encrypt-toggle]').checked&&!${submit}.disabled`, 'the dialog opens with Encrypt off');
    assert.equal(await dj("!!document.querySelector('[data-generated-passphrase], [data-own-passphrase]')"), false, 'no passphrase while Encrypt is off');
    await dj(`${submit}.click()`);
    await dialogWait(`${saves(1)}&&window.__saves[0].args===1`, 'Encrypt off: Export sends the snapshot alone');
    // On: a generated passphrase of six words, a new one on Regenerate, and Export sends the one shown.
    await dj("document.querySelector('[data-encrypt-toggle]').click()");
    const sixWords = "/^[a-z-]+( [a-z-]+){5}$/.test(document.querySelector('[data-generated-passphrase]')?.textContent??'')";
    // Export waits until the user has the words: Copy, or "I've saved this passphrase". New words need it again.
    await dialogWait(`${sixWords}&&${submit}.disabled&&document.querySelector('[data-passphrase-mode=generate]').getAttribute('aria-checked')==='true'`, 'Encrypt on: a generated passphrase, Export waits');
    assert.equal(await dj("!!document.querySelector('[data-export-encrypt-note]')&&!!document.querySelector('[data-copy-passphrase]')"), true, 'the notice and Copy');
    await dj("document.querySelector('[data-passphrase-saved]').click()");
    await dialogWait(`!${submit}.disabled`, 'saved: Export is ready');
    const firstPhrase = await dj<string>("document.querySelector('[data-generated-passphrase]').textContent");
    await dj("document.querySelector('[data-regenerate-passphrase]').click()");
    await dialogWait(`${sixWords}&&document.querySelector('[data-generated-passphrase]').textContent!==${JSON.stringify(firstPhrase)}&&!document.querySelector('[data-passphrase-saved]').checked&&${submit}.disabled`, 'Regenerate makes another, to be saved again');
    await dj("document.querySelector('[data-passphrase-saved]').click()");
    await dialogWait(`!${submit}.disabled`, 'saved again: Export is ready');
    const shownPhrase = await dj<string>("document.querySelector('[data-generated-passphrase]').textContent");
    await dj(`${submit}.click()`);
    await dialogWait(`${saves(2)}&&window.__saves[1].args===2&&window.__saves[1].passphrase===${JSON.stringify(shownPhrase)}`, 'Export sends the generated passphrase');
    // Use my own: too short, then a mismatch, both refused; a weak one warns and may still be used.
    await dj("document.querySelector('[data-passphrase-mode=own]').click()");
    await dialogWait(`!!document.querySelector('[data-own-passphrase]')&&!document.querySelector('[data-generated-passphrase]')&&${submit}.disabled`, 'Use my own');
    await typeInto('[data-own-passphrase]', 'short');
    await dialogWait(`document.querySelector('[data-passphrase-strength]').dataset.passphraseStrength==='too-short'&&${submit}.disabled`, 'too short is refused');
    await typeInto('[data-own-passphrase]', 'password1234');
    await typeInto('[data-confirm-passphrase]', 'password1235');
    await dialogWait(`!!document.querySelector('[data-passphrase-mismatch]')&&!!document.querySelector('[data-passphrase-weak]')&&${submit}.disabled`, 'a mismatch is refused, and the weak one warns');
    await typeInto('[data-confirm-passphrase]', 'password1234');
    await dialogWait(`!document.querySelector('[data-passphrase-mismatch]')&&!!document.querySelector('[data-passphrase-weak]')&&!${submit}.disabled`, 'past the warning, a weak passphrase may be used');
    await dj(`${submit}.click()`);
    await dialogWait(`${saves(3)}&&window.__saves[2].passphrase==='password1234'`, 'Export sends the own passphrase');
    // Off again: the plain export, and the passphrase is gone.
    await dj("document.querySelector('[data-encrypt-toggle]').click()");
    await dialogWait(`document.querySelector('[data-export-encrypt]').dataset.exportEncrypt==='off'&&!document.querySelector('[data-own-passphrase]')&&!${submit}.disabled`, 'Encrypt off again');
    await dj(`${submit}.click()`);
    await dialogWait(`${saves(4)}&&window.__saves[3].args===1`, 'Encrypt off: the plain export again');
    // Encrypted and saved: the dialog stays on its result and offers Copy link ending, `#pass=` with the passphrase
    // encoded, here one typed with spaces, `&`, `#`, `=` and accents. The passphrase itself is not on the page.
    const own = 'Tom & Jerry #42 = ünïcode';
    await dj(
      "window.__copied=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copied.push(text)}}});window.__savePath='/tmp/explanation-encrypted.html';void 0"
    );
    await dj("document.querySelector('[data-encrypt-toggle]').click()");
    await dialogWait("document.querySelector('[data-export-encrypt]')?.dataset.exportEncrypt==='on'", 'Encrypt on again');
    await dj("document.querySelector('[data-passphrase-mode=own]').click()");
    await dialogWait("!!document.querySelector('[data-own-passphrase]')", 'Use my own again');
    await typeInto('[data-own-passphrase]', own);
    await typeInto('[data-confirm-passphrase]', own);
    await dialogWait(`!${submit}.disabled`, 'the own passphrase is usable');
    await dj(`${submit}.click()`);
    await dialogWait(`${saves(5)}&&!!document.querySelector('[data-export-done] [data-copy-link-ending]')`, 'an encrypted export offers Copy link ending');
    assert.equal(await dj("document.body.textContent.includes('Jerry #42')||document.body.textContent.includes('ünïcode')"), false, 'the passphrase is not on the page');
    await dj("document.querySelector('[data-copy-link-ending]').click()");
    await dialogWait('(window.__copied??[]).length===1', 'Copy link ending copies');
    const ending = await dj<string>('window.__copied[0]');
    assert.equal(ending, `#pass=${encodeURIComponent(own)}`, 'the link ending');
    assert.equal(takePassFragment(`${ending}&s=3`).passphrase, own, 'the ending carries the passphrase back');

    // Share link (components/ShareLinkDialog.tsx) on a fake gnosis.to: signed out with why it asks GitHub; Sign in with
    // GitHub waits for the browser, and Cancel, the timeout and Use a code instead end the wait; then GitHub's code with
    // Copy and Open, then signed in, then a link with the chosen expiry and no preview text, then Copy.
    const shareUrl = `${(process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-export.html')}?code=diffs&share`;
    const shareDump =
      "({state:document.querySelector('[data-share-state]')?.dataset.shareState,done:!!document.querySelector('[data-share-done]'),create:document.querySelector('[data-share-create]')?.disabled,error:document.querySelector('[data-share-error]')?.textContent,share:window.__share,copied:window.__copied})";
    const shareWait = (expression: string, label: string) => waitFor(fixture.webContents, expression, { label, dump: shareDump });
    const stubClipboard = "window.__copied=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copied.push(text)}}});void 0";
    await loadWorkbenchPage(fixture, shareUrl, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await dj(stubClipboard);
    const shareState = (state: string) => `document.querySelector('[data-share-state]')?.dataset.shareState===${JSON.stringify(state)}`;
    await shareWait(`${shareState('signed-out')}&&!!document.querySelector('[data-share-sign-in]')`, 'Share link opens signed out');
    assert.equal(await dj("!!document.querySelector('[data-share-create]')"), false, 'no Create link while signed out');
    assert.equal(await dj("!!document.querySelector('[data-share-why]')"), true, 'why gnosis.to asks GitHub, before signing in');
    await dj("document.querySelector('[data-share-learn-more]').click()");
    await shareWait("window.__share.opened.some(url=>url.startsWith('https://gnosis.to/docs/'))", 'Learn more opens the docs on sharing');
    // Sign in with GitHub waits for the browser; Cancel ends that sign-in and goes back.
    await dj("document.querySelector('[data-share-sign-in]').click()");
    await shareWait(`${shareState('waiting')}&&!!document.querySelector('[data-share-cancel-sign-in]')&&window.__share.webStarts===1`, 'Sign in with GitHub waits for the browser');
    assert.equal(await dj("!!document.querySelector('[data-share-create]')"), false, 'no Create link while waiting');
    await dj("document.querySelector('[data-share-cancel-sign-in]').click()");
    await shareWait(`${shareState('signed-out')}&&window.__share.cancelled.includes('web-1')&&!document.querySelector('[data-share-error]')`, 'Cancel ends the browser sign-in');
    // The wait ends on its own after 10 minutes (the service's timer): signed out, with the reason.
    await dj("document.querySelector('[data-share-sign-in]').click()");
    await shareWait(`${shareState('waiting')}&&window.__share.webStarts===2`, 'waiting again');
    await dj('window.__shareTimeout()');
    await shareWait(`${shareState('signed-out')}&&!!document.querySelector('[data-share-error]')`, 'a timed-out sign-in reads signed out, with the reason');
    // The browser can't come back (no gnosis:// handler): Use a code instead ends the wait and shows GitHub's code.
    await dj("document.querySelector('[data-share-sign-in]').click()");
    await shareWait(`${shareState('waiting')}&&window.__share.webStarts===3`, 'waiting for the third sign-in');
    await dj("document.querySelector('[data-share-use-code]').click()");
    await shareWait(`${shareState('code')}&&document.querySelector('[data-share-user-code]')?.textContent==='WXYZ-1234'&&window.__share.cancelled.includes('web-3')&&!document.querySelector('[data-share-error]')`, 'Use a code instead shows the sign-in code');
    await dj("document.querySelector('[data-share-copy-code]').click()");
    await shareWait("window.__copied.includes('WXYZ-1234')", 'Copy code copies the code');
    await dj("document.querySelector('[data-share-open-github]').click()");
    await shareWait("window.__share.opened.includes('https://github.com/login/device')", 'Open GitHub opens the device page');
    await dj('window.__shareApprove()');
    await shareWait("document.querySelector('[data-share-state]')?.dataset.shareState==='signed-in'&&document.querySelector('[data-share-account]')?.textContent.includes('octo')&&document.querySelector('[data-share-create]')?.disabled===false", 'signed in, ready to create');
    // Preview text is off by default; a private repository is named in the warning.
    assert.equal(await dj("document.querySelector('[data-share-preview]').checked"), false, 'preview text off by default');
    assert.equal(await dj("[...document.querySelectorAll('[data-share-private]')].some(p=>p.textContent.includes('klang/engine'))"), true, 'the private-repo warning');
    await dj("document.querySelector('[data-share-expiry=\"30\"]').click()");
    await dj("document.querySelector('[data-share-create]').click()");
    await shareWait("!!document.querySelector('[data-share-done]')&&window.__share.created.length===1", 'the link is created');
    // `comment` only feeds the anonymous share_link_created event: the comment option is off here.
    assert.deepEqual(await dj("window.__share.created[0].options"), { expiresInDays: 30, preview: null, comment: false }, 'expiry sent, no preview text');
    assert.deepEqual(await dj("window.__share.created[0].repos"), ['klang/engine']);
    const link = await dj<string>("document.querySelector('[data-share-url]').value");
    assert.match(link, /^https:\/\/gnosis\.to\/e\/\w{22}#key=/, 'the link shows');
    assert.equal(await dj("!!document.querySelector('[data-share-encrypted]')"), true, 'the line on who can open the link');
    await dj("document.querySelector('[data-share-copy]').click()");
    await shareWait(`window.__copied.at(-1)===${JSON.stringify(link)}`, 'Copy copies the link');
    assert.deepEqual(await dj('window.__share.comments'), [], 'the comment option is off by default: no post');
    // Signed in already: opted-in preview text starts as the explanation's title, and Sign out signs out.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-create]')?.disabled===false", 'signed in at once');
    assert.equal(await dj("!!document.querySelector('[data-share-plaintext]')"), false, 'no plaintext line in a signed build');
    const previewLayout = () => dj(`[...document.querySelectorAll('.delivery-dialog, [data-share-preview], [data-share-post-comment], [data-share-create]')]
      .map(e=>[e.offsetTop,e.offsetHeight])`);
    const togglePreview = () => dj("document.querySelector('[data-share-preview]').click()");
    const previewTitle = "document.querySelector('[data-share-preview-title]')";
    const sample = "document.querySelector('.delivery-sample')";
    await dj('document.fonts.ready.then(()=>true)');
    const privateLayout = await previewLayout();
    assert.equal(await dj(`${previewTitle}.disabled && !${previewTitle}.value`), true, 'private by default');
    await togglePreview();
    await shareWait(`!${previewTitle}.disabled && ${previewTitle}.value.length>0`, 'the preview is editable');
    await typeInto('[data-share-preview-summary]', 'A long summary '.repeat(18));
    await shareWait(`${sample}.textContent.includes('A long summary')`, 'the preview reflects edits');
    assert.deepEqual(await previewLayout(), privateLayout, 'enabling previews and wrapping text keep controls in place');
    await togglePreview();
    await shareWait(`${previewTitle}.disabled && ${sample}.textContent.includes('private') && !${sample}.querySelector('p')`, 'the private sample hides the draft');
    assert.deepEqual(await previewLayout(), privateLayout, 'disabling previews keeps controls in place');
    await togglePreview();
    await shareWait(`${sample}.textContent.includes('A long summary')`, 'the draft survives the toggle');
    await dj("document.querySelector('[data-share-create]').click()");
    await shareWait('window.__share.created.length===1', 'the link with preview text is created');
    const sent = await dj<{ options: { expiresInDays: number | null; preview: { title: string } | null }; title: string }>('window.__share.created[0]');
    assert.equal(sent.options.preview?.title, sent.title, 'the preview title is the explanation’s');
    assert.equal(sent.options.expiresInDays, null, 'no expiry by default');
    // An unsigned build keeps the sign-in without keychain encryption, and the dialog says so in one quiet line.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&plaintext`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-create]')?.disabled===false&&!!document.querySelector('[data-share-plaintext]')", 'the unsigned-build line shows');
    // The explanation changes while Create link runs, and again after: the dialog finishes and keeps the link.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&hold`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-create]')?.disabled===false", 'ready to create');
    await dj("document.querySelector('[data-share-create]').click()");
    await shareWait("window.__share.created.length===1&&document.querySelector('[data-share-create]')?.textContent==='Creating…'", 'Create link runs');
    await dj('window.__shareBump()');
    await dj('window.__shareRelease()');
    await shareWait("!!document.querySelector('[data-share-done]')", 'the link shows after a version change during Create');
    await dj('window.__shareBump()');
    await shareWait("document.documentElement.dataset.shareVersion==='2'", 'a second version change is rendered');
    assert.equal(await dj("!!document.querySelector('[data-share-done]')&&!!document.querySelector('[data-share-url]')?.value"), true, 'the link stays after a version change');
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("!!document.querySelector('[data-share-sign-out]')", 'Sign out shows');
    await dj("document.querySelector('[data-share-sign-out]').click()");
    await shareWait("document.querySelector('[data-share-state]')?.dataset.shareState==='signed-out'&&window.__share.signOuts===1", 'Sign out signs out');
    // The browser comes back to Gnosis: signed in, without a code.
    await dj("document.querySelector('[data-share-sign-in]').click()");
    await shareWait(`${shareState('waiting')}&&window.__share.webStarts===1`, 'waiting for the browser');
    await dj('window.__shareReturn()');
    await shareWait(`${shareState('signed-in')}&&document.querySelector('[data-share-create]')?.disabled===false`, 'the browser sign-in signs in');
    // Browser sign-in not available (no client secret on gnosis.to yet, or a development build): straight to the code.
    await loadWorkbenchPage(fixture, `${shareUrl}&code-only`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait(`${shareState('signed-out')}&&!!document.querySelector('[data-share-sign-in]')`, 'signed out, code only');
    await dj("document.querySelector('[data-share-sign-in]').click()");
    await shareWait(`${shareState('code')}&&!!document.querySelector('[data-share-user-code]')`, 'Sign in with GitHub shows the code');
    assert.equal(await dj('window.__share.webStarts'), 0, 'no browser sign-in was started');
    // "Post the link as a comment on the PR", on a private repository: its hint, then one post of the made link.
    const ready = (label: string) => shareWait("document.querySelector('[data-share-create]')?.disabled===false&&!!document.querySelector('[data-share-post-comment]')", label);
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await ready('the comment option shows');
    assert.equal(await dj("document.querySelector('[data-share-post-comment]').checked"), false, 'off by default');
    assert.equal(await dj("!!document.querySelector('[data-share-comment-hint]')&&!document.querySelector('[data-share-comment-public]')"), true, 'the private hint');
    await dj("document.querySelector('[data-share-post-comment]').click()");
    await dj("document.querySelector('[data-share-create]').click()");
    await shareWait("document.querySelector('[data-share-comment]')?.dataset.shareComment==='posted'", 'the comment is posted');
    const posted = await dj<{ linkId: string; prUrl: string }[]>('window.__share.comments');
    assert.equal(posted.length, 1, 'one post');
    assert.equal(await dj('window.__share.created.at(-1).options.comment'), true, 'the create says a comment follows');
    assert.equal(posted[0].linkId, 'L000000000000000000001', 'of the link made');
    assert.match(posted[0].prUrl, /^https:\/\/github\.com\/klang\/engine\/pull\/\d+$/, 'on the explanation’s PR');
    // A failed post: the link stays with Copy, and Retry posts it.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&comment-fail`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await ready('the comment option shows again');
    await dj("document.querySelector('[data-share-post-comment]').click()");
    await dj("document.querySelector('[data-share-create]').click()");
    await shareWait("document.querySelector('[data-share-comment]')?.dataset.shareComment==='failed'&&!!document.querySelector('[data-share-comment-retry]')", 'a failed post offers Retry');
    assert.equal(await dj("!!document.querySelector('[data-share-url]')?.value&&!!document.querySelector('[data-share-copy]')"), true, 'the link stays, with Copy');
    await dj('window.__commentFix()');
    await dj("document.querySelector('[data-share-comment-retry]').click()");
    await shareWait("document.querySelector('[data-share-comment]')?.dataset.shareComment==='posted'&&window.__share.comments.length===1", 'Retry posts it');
    // A public repository: the stronger warning, and Create waits for "Post it anyway".
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&public`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await ready('the comment option shows on a public repository');
    assert.equal(await dj("!!document.querySelector('[data-share-comment-public]')"), true, 'the public warning');
    await dj("document.querySelector('[data-share-post-comment]').click()");
    await shareWait("document.querySelector('[data-share-create]')?.disabled===true&&!!document.querySelector('[data-share-comment-confirm]')", 'Create waits for the confirmation');
    await dj("document.querySelector('[data-share-comment-confirm]').click()");
    await shareWait("document.querySelector('[data-share-create]')?.disabled===false", 'confirmed, Create is ready');

    // Attach to PR (lib/pr-artifact-attach.ts): never for a stack; for one PR, a confirmation that says who can read it,
    // then the link with the dialog's choices, then the artifact, with a link to it on GitHub.
    assert.equal(await dj("!!document.querySelector('[data-share-attach]')"), false, 'a stack is not attached');
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&attach`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-attach]')?.disabled===false", 'Attach to PR is offered for one PR');
    assert.equal(await dj("document.querySelector('[data-share-attach]').dataset.shareAttach"), 'attach', 'nothing attached before');
    await dj("document.querySelector('[data-share-expiry=\"7\"]').click()");
    await dj("document.querySelector('[data-share-attach]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&!!document.querySelector('[data-share-attach-hint]')", 'the confirmation, private repository');
    assert.equal(await dj("window.__share.created.length"), 0, 'nothing made before the confirmation');
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation, ready');
    await dj("document.querySelector('[data-share-attach-go]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='done'&&window.__share.attaches.length===1", 'attached');
    assert.equal(await dj('window.__share.created.length'), 1, 'one link made first');
    assert.deepEqual(await dj('window.__share.created[0].options'), { expiresInDays: 7, preview: null, comment: false }, 'with the dialog’s choices, no comment');
    assert.equal(await dj('window.__share.attaches[0].head'), '4f2c9e1a7b3d5f604f2c9e1a7b3d5f604f2c9e1a', 'the explained commit');
    assert.equal(await dj('window.__share.attaches[0].linkId'), 'L000000000000000000001');
    assert.equal(await dj("!!document.querySelector('[data-share-url]')"), true, 'the link stays in view');
    await dj("document.querySelector('[data-share-attach-open]').click()");
    await shareWait("window.__share.opened.some(url=>url.endsWith('/pull/121/artifacts/4'))", 'Open on GitHub opens the artifact');
    // The PR moved: the user can attach for the explained commit.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&attach&attach-moved`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-attach]')?.disabled===false", 'Attach to PR again');
    await dj("document.querySelector('[data-share-attach]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation, ready');
    await dj("document.querySelector('[data-share-attach-go]').click()");
    await shareWait("document.querySelector('[data-share-attach-error]')?.dataset.shareAttachError==='moved'&&!!document.querySelector('[data-share-attach-older]')", 'the moved PR, with the choice');
    await dj("document.querySelector('[data-share-attach-older]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='done'&&window.__share.attaches.length===2", 'attached for the explained commit');
    assert.equal(await dj('window.__share.attaches[1].options.allowOlder'), true);
    assert.equal(await dj('window.__share.created.length'), 1, 'the same link, not a second one');
    // No preview on the account: the message says how to turn it on, and the link can still go in a comment.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&attach&attach-404`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-attach]')?.disabled===false", 'Attach to PR, no preview');
    await dj("document.querySelector('[data-share-attach]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation, ready');
    await dj("document.querySelector('[data-share-attach-go]').click()");
    await shareWait("document.querySelector('[data-share-attach-error]')?.dataset.shareAttachError==='unavailable'&&!!document.querySelector('[data-share-url]')", 'the preview message, with the link');
    await dj("document.querySelector('[data-share-attach-comment]').click()");
    await shareWait("document.querySelector('[data-share-comment]')?.dataset.shareComment==='posted'&&window.__share.comments.length===1", 'the link posted as a comment instead');
    // Cancel while attaching: the dialog goes back, and the late answer is dropped.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&attach&attach-hold`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-attach]')?.disabled===false", 'Attach to PR, held');
    await dj("document.querySelector('[data-share-attach]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation, ready');
    await dj("document.querySelector('[data-share-attach-go]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='attaching'&&window.__share.attaches.length===1&&!!document.querySelector('[data-share-attach-cancel]')", 'attaching, with Cancel');
    await dj("document.querySelector('[data-share-attach-cancel]').click()");
    await shareWait("!document.querySelector('[data-share-attach-step]')&&!!document.querySelector('[data-share-done]')", 'back to the made link');
    await dj('window.__attachRelease()');
    await shareWait('window.__share.attachesAnswered===1', 'the held answer arrived');
    assert.equal(await dj("!!document.querySelector('[data-share-attach-step]')"), false, 'the late answer is dropped');
    // Attached before: the action reads as an update, and a public repository needs "Attach it anyway".
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&attach&attached&public`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-attach]')?.dataset.shareAttach==='update'&&!!document.querySelector('[data-share-attached]')", 'the action is an update');
    await dj("document.querySelector('[data-share-attach]').click()");
    await shareWait("!!document.querySelector('[data-share-attach-public]')&&document.querySelector('[data-share-attach-go]')?.disabled===true", 'the public warning holds Update');
    await dj("document.querySelector('[data-share-attach-confirm]').click()");
    await shareWait("document.querySelector('[data-share-attach-go]')?.disabled===false", 'confirmed');
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation, ready');
    await dj("document.querySelector('[data-share-attach-go]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='done'", 'updated');
    assert.equal(await dj("document.querySelector('[data-share-attach-step]').dataset.shareAttachCreated"), 'false', 'an update, not a new artifact');
    // A link made before the explanation changed is never paired with the new summary: Attach makes a new link.
    await loadWorkbenchPage(fixture, `${shareUrl}&signed-in&attach`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await shareWait("document.querySelector('[data-share-create]')?.disabled===false", 'ready to make a link');
    await dj("document.querySelector('[data-share-create]').click()");
    await shareWait("!!document.querySelector('[data-share-done]')&&window.__share.created.length===1", 'the link is made');
    await dj('window.__shareBump()');
    await shareWait("document.documentElement.dataset.shareVersion==='1'", 'the explanation changed');
    await shareWait("document.querySelector('[data-share-attach]')?.disabled===false", 'Attach to PR from the made link, once rebuilt');
    await dj("document.querySelector('[data-share-attach]').click()");
    await shareWait("document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation');
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='confirm'&&document.querySelector('[data-share-attach-go]')?.disabled===false", 'the confirmation, ready');
    await dj("document.querySelector('[data-share-attach-go]').click()");
    await shareWait("document.querySelector('[data-share-attach-step]')?.dataset.shareAttachStep==='done'&&window.__share.attaches.length===1", 'attached with a new link');
    assert.equal(await dj('window.__share.created.length'), 2, 'a second link for the changed explanation');
    assert.equal(await dj('window.__share.attaches[0].linkId'), 'L000000000000000000002', 'the new link, not the old one');

    // Settings › Shared links (components/SharedLinksSettings.tsx): each link with its title and views, Copy link for a
    // link whose key is here, "Link key not on this device" for one whose key isn't, and Delete after a confirmation.
    await loadWorkbenchPage(fixture, `${shareUrl.replace('&share', '')}&shared-links`, { ready: "document.documentElement.dataset.snapshotBuilt !== undefined" });
    await dj(stubClipboard);
    await shareWait("document.querySelector('[data-testid=shared-links]')?.dataset.state==='ready'&&document.querySelectorAll('[data-shared-link]').length===2", 'the shared links list');
    const row = (id: string) => `document.querySelector('[data-shared-link=${id}]')`;
    assert.equal(await dj(`${row('L000000000000000000001')}.textContent.includes('12 views')`), true, 'the view count');
    assert.equal(await dj(`!!${row('L000000000000000000002')}.querySelector('[data-shared-link-no-key]')&&${row('L000000000000000000002')}.querySelector('[data-shared-link-copy]').disabled`), true, 'no key, no Copy link');
    await dj(`${row('L000000000000000000001')}.querySelector('[data-shared-link-copy]').click()`);
    await shareWait("window.__copied.at(-1)?.startsWith('https://gnosis.to/e/L000000000000000000001#key=')", 'Copy link copies the full link');
    await dj(`${row('L000000000000000000002')}.querySelector('[data-shared-link-delete]').click()`);
    await shareWait(`!!${row('L000000000000000000002')}?.querySelector('[data-shared-link-confirm-delete]')`, 'Delete asks first');
    assert.equal(await dj(`!!${row('L000000000000000000002')}.querySelector('[data-shared-link-delete-comment]')`), false, 'no comment, no offer');
    assert.deepEqual(await dj('window.__shareDeleted'), [], 'nothing deleted before the confirmation');
    await dj(`${row('L000000000000000000002')}.querySelector('[data-shared-link-confirm-delete]').click()`);
    await shareWait("document.querySelectorAll('[data-shared-link]').length===1&&window.__shareDeleted.length===1", 'Delete removes the link');
    assert.deepEqual(await dj('window.__shareDeleted'), ['L000000000000000000002']);
    // A link posted in a PR comment: Delete offers to delete the comment too, on by default.
    await dj(`${row('L000000000000000000001')}.querySelector('[data-shared-link-delete]').click()`);
    await shareWait(`${row('L000000000000000000001')}?.querySelector('[data-shared-link-delete-comment]')?.checked===true`, 'the comment offer, on');
    // A link with an attached PR artifact: Delete offers to delete it too; keeping it warns that its link stops working.
    assert.equal(await dj(`${row('L000000000000000000001')}.querySelector('[data-shared-link-delete-artifact]')?.checked`), true, 'the artifact offer, on');
    await dj(`${row('L000000000000000000001')}.querySelector('[data-shared-link-delete-artifact]').click()`);
    await shareWait(`!!${row('L000000000000000000001')}.querySelector('[data-shared-link-artifact-kept]')`, 'keeping the artifact warns');
    await dj(`${row('L000000000000000000001')}.querySelector('[data-shared-link-delete-artifact]').click()`);
    await shareWait(`!${row('L000000000000000000001')}.querySelector('[data-shared-link-artifact-kept]')`, 'deleting it too, no warning');
    await dj(`${row('L000000000000000000001')}.querySelector('[data-shared-link-confirm-delete]').click()`);
    await shareWait('window.__shareDeleted.length===2', 'the commented link is deleted');
    assert.deepEqual(await dj('window.__shareDeleteOptions'), [null, { deleteComment: true, deleteArtifact: true }], 'the comment and the artifact go too');
    fixture.destroy();

    // The exported file, in a session of its own that records every request the page makes.
    const requests: string[] = [];
    const policy: string[] = [];
    const reader = session.fromPartition('explanation-export-check');
    reader.webRequest.onBeforeRequest((details, callback) => {
      requests.push(details.url);
      callback({});
    });
    const win = new BrowserWindow({ width: 1440, height: 900, show: true, webPreferences: { session: reader, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    win.webContents.on('console-message', (event) => {
      if (/Content Security Policy|Refused to/i.test(event.message)) policy.push(event.message);
    });
    const js = <T = unknown>(code: string) =>
      win.webContents.executeJavaScript(code).catch((e: unknown) => {
        throw new Error(`${code}: ${String(e)}`);
      }) as Promise<T>;
    const dump =
      "({ready:document.documentElement.dataset.snapshotReady,error:document.documentElement.dataset.snapshotError,locked:document.documentElement.dataset.snapshotLocked,unlockError:document.querySelector('[data-unlock-error]')?.dataset.unlockError,section:document.documentElement.dataset.readerSection,lastKey:document.documentElement.dataset.readerKey,picker:document.querySelector('.snapshot-section-picker')?.textContent,hash:location.hash,active:document.activeElement?.outerHTML.slice(0,120),scrollY,scroll:document.querySelector('.snapshot-document')?.scrollTop,nav:window.__readerNav,dark:document.documentElement.classList.contains('dark'),rendered:[...document.querySelectorAll('.explanation-diagram-mermaid')].map(e=>e.dataset.rendered),sections:[...document.querySelectorAll('[data-snapshot-section]')].map(e=>e.dataset.snapshotSection+':'+Math.round(e.getBoundingClientRect().top)),width:innerWidth})";
    const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
    const capture = async (name: string) => {
      if (!screenshotsEnabled()) return settleStill(win);
      fs.mkdirSync(shots, { recursive: true });
      fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
    };
    const open = async (url: string) => {
      await win.loadURL(url);
      await wait("document.documentElement.dataset.snapshotReady !== undefined || document.documentElement.dataset.snapshotError !== undefined", 'the reader starts');
      assert.equal(await js('document.documentElement.dataset.snapshotError ?? ""'), '', 'the snapshot reads');
    };
    const rendered = (theme: 'light' | 'dark') =>
      `(()=>{const d=[...document.querySelectorAll('.explanation-diagram-mermaid')];return d.length===8&&d.every(e=>e.dataset.rendered==='${theme}'&&e.querySelector('svg'))})()`;

    // The reader chooses its pinned layout at mount. The runner can clamp native window sizes.
    await win.loadURL('about:blank');
    await setViewport(win, 1440, 900);
    await open(fileUrl);
    // Keys scroll the document from the start: it has focus when nothing else does.
    assert.equal(await js("document.activeElement===document.querySelector('.snapshot-document')"), true, 'the document has focus');
    const topicsToggle = "document.querySelector('.snapshot-topics-toggle')";
    const topicButtons = "document.querySelectorAll('.snapshot-topic-list button')";
    assert.equal(await js(`${topicButtons}.length`), 4, 'wide readers start with the overview and all topics pinned');
    await js(`${topicsToggle}.click()`);
    await wait(`${topicButtons}.length===0 && !!document.querySelector('[data-viewed-progress]')`, 'progress stays available with topics closed');
    await js(`${topicsToggle}.click()`);
    await wait(`${topicButtons}.length===4`, 'topics reopen');
    // The overview and three sections, with their titles.
    assert.equal(await js("document.querySelectorAll('[data-snapshot-section]').length"), 4);
    assert.deepEqual(await js("[...document.querySelectorAll('.snapshot-prose > :is(h1,h2)')].map(h=>h.textContent)"), [
      'Introduce a bounded command queue',
      'Bound work before it reaches the worker',
      'Adapt batches without changing order',
      'Verify cancellation and recovery',
    ]);
    assert.match(await js<string>("document.querySelector('.snapshot-discuss').href"), /^https:\/\/github\.com\/klang\/engine\/pull\/120$/);
    assert.match(await js<string>("document.querySelector('.snapshot-footer a').textContent"), /Made with Gnosis/);
    assert.equal(await js("!!document.querySelector('textarea, [contenteditable=true], input[type=checkbox]:not([data-section-viewed], [data-file-viewed])')"), false, 'nothing to edit');
    // An explanation without a Brief: the Change overview, as before, and no Write Brief (the export has no AI).
    assert.equal(await js("!!document.querySelector('[data-explanation-brief], [data-brief-offer], [data-write-brief]')"), false, 'no Brief');

    // Every Mermaid diagram draws for the page's theme, then for the other one after the toggle.
    const first = (await js<boolean>("document.documentElement.classList.contains('dark')")) ? 'dark' : 'light';
    const second = first === 'dark' ? 'light' : 'dark';
    await wait(rendered(first), `diagrams draw in ${first}`);
    // The decision diagram is exported as a flowchart in both themes, with its checks as diamonds, drawn for the theme.
    const decision = "document.querySelector('[data-diagram-id=t2-decision]')";
    const decisionDrawn = async (theme: 'light' | 'dark') => {
      assert.equal(await js(`${decision}.dataset.kind`), 'decision');
      assert.ok((await js<number>(`${decision}.querySelectorAll('svg g.node polygon').length`)) >= 3, `the checks are diamonds in ${theme}`);
      assert.equal(await js(`${decision}.querySelector('.explanation-diagram-mermaid')?.dataset.rendered`), theme, `drawn for ${theme}`);
      // The state and class diagrams are exported drawn as themselves, with their marks in words, in both themes.
      const states = "document.querySelector('[data-diagram-id=t1-state]')";
      assert.equal(await js(`${states}.dataset.kind`), 'state');
      assert.match(await js<string>(`${states}.querySelector('.explanation-diagram-mermaid svg').textContent`), /waiting_for_slot \(new\)/, `the new state in ${theme}`);
      assert.equal(await js(`${states}.querySelector('.explanation-diagram-mermaid').dataset.rendered`), theme, `the state diagram is drawn for ${theme}`);
      const types = "document.querySelector('[data-diagram-id=t1-class]')";
      assert.equal(await js(`${types}.dataset.kind`), 'class');
      assert.ok((await js<number>(`${types}.querySelectorAll('.explanation-diagram-mermaid svg g.node').length`)) >= 5, `the types are nodes in ${theme}`);
      assert.equal(await js(`${types}.querySelector('.explanation-diagram-mermaid').dataset.rendered`), theme, `the class diagram is drawn for ${theme}`);
    };
    await decisionDrawn(first);
    await capture(`desktop-${first}`);
    await js("document.querySelector('[data-theme-toggle]').click()");
    await wait(`document.documentElement.classList.contains('dark')===${second === 'dark'}`, 'the theme toggles');
    await wait(rendered(second), `diagrams draw in ${second}`);
    await decisionDrawn(second);
    await capture(`desktop-${second}`);

    // The code: two hunks of one file, the unchanged lines between them as a bar, the bidi override as a marker.
    const hunks = "[...document.querySelectorAll('[data-snapshot-section=\"1\"] .snapshot-aside [data-snapshot-hunk]')]";
    await wait(`${hunks}.length===2&&${hunks}.every(h=>h.shadowRoot?.querySelector('[data-line]'))`, 'the section shows its code');
    // Each hunk under the tab's header bar: the lines it leaves out above it, its counts and its lines.
    assert.deepEqual(
      await js(`[...document.querySelectorAll('[data-snapshot-section="1"] .snapshot-file .diff-hunk > .diff-gap[data-hunk-header]')].map(b=>[b.querySelector('.diff-gap-count')?.textContent??'',b.querySelector('.diff-gap-counts > [aria-hidden]')?.textContent,b.querySelector('.diff-gap-range > [aria-hidden]')?.textContent])`),
      [
        ['', '+6−1', 'L1–8'],
        ['36 lines hidden', '+1−1', 'L45–47'],
      ]
    );
    // Code-class tags (lib/hunk-tags.ts), as the tab shows them: the first hunk's chip first in its bar, with its meaning
    // and source on hover, and the count line under the section list, whose name goes to that hunk.
    assert.deepEqual(
      await js(`[...document.querySelectorAll('[data-snapshot-section="1"] .snapshot-file .diff-hunk > .diff-gap[data-hunk-header]')].map(b=>b.querySelector('.diff-gap-tag .hunk-tag')?.textContent??'')`),
      ['Concurrency', '']
    );
    assert.match(await js<string>("document.querySelector('[data-snapshot-section=\"1\"] .hunk-tag').title"), /^Concurrency: .*Also: Behaviour.*explanation/s);
    assert.equal(await js("document.querySelector('[data-snapshot-section=\"1\"] .hunk-tag').tabIndex"), 0, 'the chip is in the tab order');
    assert.match(await js<string>("document.getElementById(document.querySelector('[data-snapshot-section=\"1\"] .hunk-tag').getAttribute('aria-describedby'))?.textContent ?? ''"), /^Concurrency: /);
    // One Concurrency button, counting one hunk.
    assert.deepEqual(
      await js("[...document.querySelectorAll('.snapshot-outline .look-closely-line [data-look-tag]')].map(b=>[b.dataset.lookTag,parseInt(b.textContent,10)])"),
      [['concurrency', 1]]
    );

    // The tab's layout (components/ExplanationReader.tsx): the document scrolls, the shorter column sticks beside the
    // longer one, the file header pins to the document's top and the hunk bar under it.
    const scroll = (expression: string) => js(`(()=>{const d=document.querySelector('.snapshot-document');d.scrollTop+=${expression};return d.scrollTop})()`);
    assert.equal(await js("getComputedStyle(document.querySelector('.snapshot-document')).overflowY"), 'auto');
    // Where the prose sticks depends on the document's height, which is the window's (1008×655 on a Windows runner,
    // 1440×900 elsewhere): 16px under the top when it fits, else pinned by its bottom, 16px above the document's
    // bottom (lib/explanation-column-layout.ts `columnTop`). Both are written in the frame that marks it sticky.
    const prose = "document.querySelector('[data-snapshot-section=\"1\"] .explanation-section-text')";
    await wait(`${prose}.hasAttribute('data-sticky')`, 'the prose column is marked sticky');
    // Far enough into the section for the prose to have left its place in the flow, whatever its sticky offset.
    await scroll(`document.querySelector('[data-snapshot-section="1"]').getBoundingClientRect().top-d.getBoundingClientRect().top+300+Math.max(0,-parseFloat(getComputedStyle(${prose}).top))`);
    await waitFor(
      win.webContents,
      `(()=>{const doc=document.querySelector('.snapshot-document');const d=doc.getBoundingClientRect().top;const s=document.querySelector('[data-snapshot-section="1"]');const t=s.querySelector('.explanation-section-text');const r=t.getBoundingClientRect();const top=parseFloat(getComputedStyle(t).top);const fits=r.height<=doc.clientHeight-32;return t.hasAttribute('data-sticky')&&getComputedStyle(t).position==='sticky'&&s.getBoundingClientRect().top<d-200&&r.top-s.getBoundingClientRect().top>200&&Math.abs(r.top-d-top)<2&&(fits?top===16:Math.abs(r.bottom-(d+doc.clientHeight-16))<2)})()`,
      {
        label: 'the prose sticks beside the longer code column',
        dump: `(()=>{const doc=document.querySelector('.snapshot-document');const d=doc.getBoundingClientRect().top;const s=document.querySelector('[data-snapshot-section="1"]');const t=s.querySelector('.explanation-section-text');const r=t.getBoundingClientRect();const c=s.querySelector('.explanation-section-code')?.getBoundingClientRect();return {innerHeight,document:doc.clientHeight,scrollTop:doc.scrollTop,section:Math.round(s.getBoundingClientRect().top-d),sticky:t.hasAttribute('data-sticky'),position:getComputedStyle(t).position,top:getComputedStyle(t).top,prose:[Math.round(r.top-d),Math.round(r.height)],code:c&&[Math.round(c.top-d),Math.round(c.height)]}})()`,
      }
    );
    const file = 'document.querySelector(\'[data-snapshot-section="1"] .snapshot-file\')';
    // The second hunk's top just under the document's top, above the line its bar pins at (under the file header):
    // measured from the hunk, not the file, as the rows above it (the outline, the first hunk) take what height they
    // take, in the tab as here.
    await scroll(`${file}.querySelectorAll('.diff-hunk')[1].getBoundingClientRect().top-d.getBoundingClientRect().top-10`);
    await wait(
      `(()=>{const d=document.querySelector('.snapshot-document').getBoundingClientRect().top;const f=${file};const h=f.querySelector('.changes-file-header');const b=f.querySelectorAll('[data-hunk-header]')[1];return f.getBoundingClientRect().top<d-100&&Math.abs(h.getBoundingClientRect().top-d)<2&&b.hasAttribute('data-stuck')&&b.getBoundingClientRect().top<h.getBoundingClientRect().bottom})()`,
      'the file header and the hunk bar pin'
    );
    await capture('pinned');
    assert.match(await js<string>(`${hunks}[1].shadowRoot.textContent`), /\[U\+202E\]/);
    assert.equal(await js(`${hunks}.some(h=>h.shadowRoot.querySelector('script, img, a'))`), false);

    // The narrative's excerpt, in place under its paragraph: the shared file header, then Pierre's highlighted lines in a
    // shadow root, with token colours and added and removed line markers, as the Explanation tab draws it.
    const excerpt = "document.querySelector('[data-snapshot-section=\"1\"] .snapshot-prose .slide-prose > [data-snapshot-excerpt=\"excerpt-1\"]')";
    await wait(`!!${excerpt}?.querySelector('[data-snapshot-hunk]')?.shadowRoot?.querySelector('[data-line]')`, 'the excerpt draws');
    assert.deepEqual(
      await js(`(()=>{const e=${excerpt};const r=e.querySelector('[data-snapshot-hunk]').shadowRoot;return {
        before:e.previousElementSibling?.textContent.startsWith('The queue puts an explicit limit'),
        header:e.querySelector('.changes-file-header h2')?.textContent,
        where:e.querySelector('.changes-file-stats')?.textContent.startsWith('Lines 1–3'),
        types:[...r.querySelectorAll('[data-line]')].map(l=>l.dataset.lineType),
        coloured:r.querySelectorAll('[data-line] span[style*="color"]').length>4,
        plain:!!e.closest('.snapshot-prose').querySelector('pre.markdown-code-block')}})()`),
      { before: true, header: 'src/command-queue.ts', where: true, types: ['context', 'change-deletion', 'change-addition', 'change-addition'], coloured: true, plain: false }
    );
    assert.equal(await js(`${excerpt}.querySelector('[data-snapshot-hunk]').shadowRoot.querySelector('script, img, a, style')`), null);
    // The details' excerpt, a removed line, draws the same way when they open.
    await js("document.querySelector('[data-snapshot-section=\"1\"] .explanation-details').open=true");
    await wait(
      "document.querySelector('[data-snapshot-section=\"1\"] .explanation-details [data-snapshot-excerpt=\"excerpt-2\"] [data-snapshot-hunk]')?.shadowRoot?.querySelector('[data-line-type=change-deletion] span[style*=\"color\"]')",
      'the details excerpt draws'
    );
    await capture('excerpt');

    // Each hunk's breadcrumb, as the tab's header shows it once the file is parsed (lib/hunk-scopes.ts).
    assert.deepEqual(
      await js(`[...document.querySelectorAll('[data-snapshot-section="1"] .snapshot-file [data-hunk-header] .diff-gap-crumb')].map(c=>c.textContent)`),
      ['function dispatch', 'function drain']
    );

    // ⌘-click on a name in a hunk lands on its definition's line in this page, marked as a diagram's link marks it.
    const testHunk = "document.querySelector('[data-snapshot-section=\"3\"] .snapshot-file [data-snapshot-hunk]')";
    await wait(`!!${testHunk}?.shadowRoot?.querySelector('[data-symbol-target]')`, 'the test file links its names');
    assert.deepEqual(
      await js(`[...${testHunk}.shadowRoot.querySelectorAll('[data-symbol-target]')].map(n=>[n.textContent,n.dataset.symbolTarget])`),
      [
        ['dispatch', '#s=1&line=R1&path=src%2Fcommand-queue.ts'],
        ['drain', '#s=1&line=R45&path=src%2Fcommand-queue.ts'],
      ]
    );
    // Held, ⌘ underlines them.
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Meta',metaKey:true}))");
    assert.equal(await js(`getComputedStyle(${testHunk}.shadowRoot.querySelector('[data-symbol-target]')).textDecorationLine`), 'underline');
    await js("window.dispatchEvent(new KeyboardEvent('keyup',{key:'Meta'}))");
    await js(`${testHunk}.shadowRoot.querySelectorAll('[data-symbol-target]')[1].dispatchEvent(new MouseEvent('click',{bubbles:true,composed:true,metaKey:true}))`);
    const landed = (line: number) =>
      `[...document.querySelectorAll('[data-snapshot-section="1"] .snapshot-aside [data-snapshot-hunk]')].some(h=>h.shadowRoot.querySelector('[data-line="${line}"][data-here]'))`;
    await wait(`${landed(45)}&&document.documentElement.dataset.readerSection==='1'&&location.hash.startsWith('#s=1&line=R45')`, '⌘-click lands on drain');
    // A plain click does not follow it.
    assert.equal(await js(`${testHunk}.shadowRoot.querySelector('[data-symbol-target]').closest('a')`), null);

    // A name in the prose: the section that shows it, else its lines on GitHub at the PR's head.
    assert.match(
      await js<string>("document.querySelector('[data-snapshot-section=\"2\"] .snapshot-prose a[href^=\"https://github.com/\"]').href"),
      /^https:\/\/github\.com\/klang\/engine\/blob\/4f2c9e1a7b3d5f60\/src\/bounded-queue\.ts#L11$/
    );
    // Each prose link's code starts with its symbol kind's glyph, as in the tab (components/SymbolLink.tsx), and its
    // title names the kind; an unchanged name stays plain code. The glyph is not text and keeps the chip's height.
    const proseKinds = await js<{ text: string; kind: string | null; title: string | null; height: number }[]>(
      "[...document.querySelectorAll('[data-snapshot-section=\"2\"] .snapshot-prose :not(pre) > code')].map(c=>({text:c.textContent,kind:c.querySelector(':scope > .symbol-kind-icon')?.dataset.symbolKind??null,title:c.closest('a')?.getAttribute('title')??null,height:Math.round(c.getBoundingClientRect().height*10)/10}))"
    );
    console.log('Export prose code:', JSON.stringify(proseKinds));
    assert.deepEqual(
      ['dispatch', 'acquire', 'flush'].map((name) => proseKinds.find((c) => c.text === name)).map((c) => c && { kind: c.kind, title: c.title }),
      [{ kind: 'function', title: 'function dispatch' }, { kind: 'method', title: 'function acquire' }, { kind: null, title: null }]
    );
    // Only the named chips: the fixture's long escaping test string wraps on narrower fonts (Windows, macOS).
    const named = proseKinds.filter((c) => ['dispatch', 'acquire', 'flush'].includes(c.text));
    assert.equal(new Set(named.map((c) => c.height)).size, 1, 'Chips keep one height');
    assert.deepEqual(
      await js(
        "(()=>{const i=document.querySelector('[data-snapshot-section=\"2\"] .snapshot-prose .symbol-kind-icon');const c=getComputedStyle(i);return {select:c.userSelect,hidden:i.getAttribute('aria-hidden'),text:i.textContent,mask:c.maskImage.startsWith('url(\"data:image/svg+xml')}})()"
      ),
      { select: 'none', hidden: 'true', text: '', mask: true }
    );
    // A jump keeps the fragment's other keys (a shared link's `key=`), and Back returns to where the reader was.
    await js("history.replaceState(null, '', '#key=abc&s=2')");
    await js("document.querySelector('[data-snapshot-section=\"2\"] .snapshot-prose a[href^=\"#s=1\"]').click()");
    await wait(`${landed(1)}&&location.hash==='#key=abc&s=1&line=R1&path=src%2Fcommand-queue.ts'`, 'the prose link lands on dispatch');
    await js('history.back()');
    // Back: the section the reader was at, keys kept (the late-section case is below).
    await wait("/^#key=abc&s=\\d$/.test(location.hash)&&location.hash.endsWith('s='+document.documentElement.dataset.readerSection)", 'Back returns, the key kept');
    await js("history.replaceState(null, '', location.pathname + location.search)");
    await capture('symbols');

    // The count line's name goes to the tagged hunk (on a fresh page, so the checks after it start from the top).
    await open(fileUrl);
    await js("document.querySelector('.snapshot-outline .look-closely-line button[data-look-tag=concurrency]').click()");
    await wait(
      "document.documentElement.dataset.readerSection==='1'&&(()=>{const c=document.querySelector('[data-snapshot-section=\"1\"] .hunk-tag').getBoundingClientRect();const d=document.querySelector('.snapshot-document').getBoundingClientRect();return c.top>=d.top&&c.bottom<=d.bottom})()",
      'the count line goes to the tagged hunk'
    );
    assert.match(await js<string>("document.querySelector('.snapshot-outline .look-closely-line [data-look-position]').textContent"), /Concurrency 1 of \d/);
    await capture('hunk-tags');

    // Back returns to where the reader was: a late section, reached by scrolling, with no fragment.
    await open(fileUrl);
    await js("(()=>{const d=document.querySelector('.snapshot-document');d.scrollTop+=document.querySelector('[data-snapshot-section=\"3\"]').getBoundingClientRect().top-d.getBoundingClientRect().top})()");
    await wait("document.documentElement.dataset.readerSection==='3'&&document.querySelector('.snapshot-section-picker').textContent==='Verify cancellation and recovery'", 'scrolled to section 3');
    await js(`${testHunk}.shadowRoot.querySelectorAll('[data-symbol-target]')[0].dispatchEvent(new MouseEvent('click',{bubbles:true,composed:true,metaKey:true}))`);
    await wait(`${landed(1)}&&document.documentElement.dataset.readerSection==='1'`, 'the jump lands');
    await js('history.back()');
    await wait(
      "location.hash==='#s=3'&&document.documentElement.dataset.readerSection==='3'&&Math.abs(document.querySelector('[data-snapshot-section=\"3\"]').getBoundingClientRect().top-document.querySelector('.snapshot-document').getBoundingClientRect().top)<40",
      'Back returns to section 3'
    );

    // J and K move between sections and write the section into the fragment.
    const key = (k: string) => js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'${k}',bubbles:true}))`);
    // The reader scrolls back to the top on their own (a wheel): the page's position takes over from any earlier jump.
    await js("window.dispatchEvent(new WheelEvent('wheel',{deltaY:-1}));document.querySelector('.snapshot-document').scrollTo(0, 0)");
    await key('j');
    await wait("document.documentElement.dataset.readerSection==='1'&&location.hash==='#s=1'", 'J goes to section 1');
    await key('j');
    await wait("document.documentElement.dataset.readerSection==='2'&&location.hash==='#s=2'", 'J goes to section 2');
    await key('k');
    await wait("document.documentElement.dataset.readerSection==='1'&&location.hash==='#s=1'", 'K goes back to section 1');

    // A diagram node with a link lands on its line in this section's code.
    await js("document.querySelector('[data-snapshot-section=\"1\"] [data-diagram-id=t1-arch] .dg-linked').dispatchEvent(new MouseEvent('click',{bubbles:true}))");
    await wait(`${hunks}.some(h=>h.shadowRoot.querySelector('[data-here]'))`, 'the linked line is marked');

    // `#s=3` opens section 3, and the fragment keeps other keys, as a shared link's `key=` will be.
    await open(`${fileUrl}#key=abc&s=3`);
    await wait(
      `(()=>{const top=document.querySelector('[data-snapshot-section="3"]').getBoundingClientRect().top;return document.documentElement.dataset.readerSection==='3'&&top>=0&&top<200})()`,
      'the fragment opens section 3'
    );
    await key('k');
    await wait("location.hash==='#key=abc&s=2'", 'the key stays in the fragment');
    // A link with a section's stable id lands on that section in a later export, where it has another number; the
    // fragment then names the id of each section the reader goes to. A link to a section that is gone lands on the
    // number it named, and says so.
    await open(`${stableUrl}#s=1&sid=sc`);
    await wait(
      "document.documentElement.dataset.readerSection==='3'&&!document.querySelector('.snapshot-moved-notice')",
      'the stable id finds the section after renumbering'
    );
    await key('k');
    await wait("location.hash==='#s=2&sid=sb'", 'the fragment names the section id');
    await open(`${stableUrl}#s=2&sid=gone`);
    await wait(
      "document.documentElement.dataset.readerSection==='2'&&!!document.querySelector('.snapshot-moved-notice')",
      'a link to a section that is gone lands near it, with a notice'
    );
    // A link to a line opens on it, marked, and stays on it while the page above it mounts.
    await open(`${fileUrl}#key=abc&s=1&line=R45&path=src%2Fcommand-queue.ts`);
    // In-page links carry the page's keys, so a new tab opened from one works.
    assert.equal(
      await js("document.querySelector('[data-snapshot-section=\"2\"] .snapshot-prose a[data-target]').getAttribute('href')"),
      '#key=abc&s=1&line=R1&path=src%2Fcommand-queue.ts'
    );
    await wait(
      `${landed(45)}&&(()=>{const r=[...document.querySelectorAll('[data-snapshot-section="1"] .snapshot-aside [data-snapshot-hunk]')].map(h=>h.shadowRoot.querySelector('[data-line="45"][data-here]')).find(Boolean).getBoundingClientRect();return r.top>0&&r.bottom<innerHeight})()`,
      'a line link opens on its line'
    );
    // The illustration plays in its sandboxed frame.
    await wait("!!document.querySelector('[data-snapshot-section=\"3\"] iframe[sandbox=\"allow-scripts\"]')", 'the illustration has its frame');

    // The diagram stack folds as the tab's does: one place at a time, to a "Show N diagrams" button, never kept.
    const snapStack = (n: number) => `document.querySelector('[data-snapshot-section="${n}"] .explanation-diagrams')`;
    const snapShow = `${snapStack(1)}?.querySelector('.explanation-diagrams-show')`;
    assert.equal(await js("document.querySelectorAll('.explanation-diagrams[data-collapsed]').length"), 0, 'every stack opens');
    await js(`${snapStack(1)}.querySelector('.explanation-diagrams-toggle').click()`);
    await wait(`${snapStack(1)}.hasAttribute('data-collapsed')&&!!${snapShow}`, 'section 1 folds');
    assert.equal(await js(`${snapStack(2)}.hasAttribute('data-collapsed')`), false, "another section's diagrams stay open");
    assert.match(await js<string>(`${snapShow}.textContent`), /^Show \d+ diagrams?$/);
    assert.equal(await js(`${snapShow}.getAttribute('aria-expanded')`), 'false');
    await js(`${snapShow}.click()`);
    await wait(`!${snapStack(1)}.hasAttribute('data-collapsed')&&!!${snapStack(1)}.querySelector('.explanation-diagram-card')`, 'Show opens them');
    await js(`${snapStack(1)}.querySelector('.explanation-diagrams-toggle').click()`);
    await wait(`${snapStack(1)}.hasAttribute('data-collapsed')`, 'section 1 folds again');
    await js("localStorage.setItem('gnosis-explanation-diagrams-collapsed','1')");
    // A fresh page on the same storage: every stack open again.
    await win.loadURL('about:blank');
    await open(fileUrl);
    await wait(`!!${snapStack(1)}&&!document.querySelector('.explanation-diagrams[data-collapsed]')`, 'diagrams open on a fresh page');

    // A phone: prose first, the diagrams and code folded under each section.
    await setViewport(win, 390, 844);
    await open(fileUrl);
    await wait("document.querySelectorAll('.snapshot-fold').length===4&&[...document.querySelectorAll('.snapshot-fold')].every(f=>!f.open)", 'the code folds');
    await capture('phone');
    await js(`${topicsToggle}.click()`);
    await wait(`${topicButtons}.length===4 && document.querySelector('.snapshot-drawer').getBoundingClientRect().left===0`, 'the Topics drawer fits the phone');
    await js(`${topicButtons}[1].click()`);
    await wait("!document.querySelector('.snapshot-drawer') && document.documentElement.dataset.readerSection==='1'", 'choosing a topic closes the drawer and navigates');

    await js("document.querySelector('[data-snapshot-section=\"1\"] .snapshot-fold > summary').click()");
    await wait("document.querySelector('[data-snapshot-section=\"1\"] .snapshot-fold').open&&!!document.querySelector('[data-snapshot-section=\"1\"] .snapshot-aside [data-snapshot-hunk]')", 'the fold opens');
    // Inside the phone's fold, the stack has no fold of its own.
    assert.equal(await js("document.querySelectorAll('.snapshot-fold .explanation-diagrams-toggle, .snapshot-fold .explanation-diagrams-show').length"), 0, 'no fold inside a fold');

    // Without code: no diffs, the same sections.
    await setViewport(win, 1440, 900);
    await open(noCodeUrl);
    assert.equal(await js("document.querySelectorAll('[data-snapshot-section]').length"), 4);
    assert.equal(await js("document.querySelectorAll('[data-snapshot-hunk], [data-snapshot-file]').length"), 0);
    assert.equal(await js("document.querySelectorAll('[data-snapshot-excerpt]').length"), 0, 'no excerpts');
    assert.match(await js<string>("document.querySelector('[data-snapshot-section=\"1\"] .snapshot-prose').textContent"), /Code left out of this export\./);

    // What the tab shows beside the code, at the Windows runner's window size (the checks hold at any size above it).
    await setViewport(win, 1008, 655);
    await open(`${parityUrl}#s=2`);
    await wait("document.documentElement.dataset.readerSection==='2'", 'section 2 opens');
    // The section picker, as the tab's: the current section's title; a choice goes there, and J and K still step.
    const picker = "document.querySelector('.snapshot-section-picker')";
    assert.equal(await js(`${picker}.textContent`), 'Adapt batches without changing order');
    await js(`${picker}.click()`);
    await wait("document.querySelectorAll('.selection-popup [data-value]').length===4", 'the picker lists the overview and three sections');
    assert.deepEqual(await js("[...document.querySelectorAll('.selection-popup [data-value]')].map(o=>o.textContent)"), [
      'Change overview',
      'Bound work before it reaches the worker',
      'Adapt batches without changing order',
      'Verify cancellation and recovery',
    ]);
    await js("document.querySelector('.selection-popup [data-value=\"3\"]').click()");
    await wait(`document.documentElement.dataset.readerSection==='3'&&location.hash==='#s=3'&&${picker}.textContent==='Verify cancellation and recovery'&&!document.querySelector('.selection-popup')`, 'the picker goes to section 3');
    await js(`${picker}.dispatchEvent(new KeyboardEvent('keydown',{key:'k',bubbles:true}))`);
    await wait(`document.documentElement.dataset.readerSection==='2'&&location.hash==='#s=2'&&!document.querySelector('.selection-popup')`, 'K on the picker steps to section 2');

    // Each file's outline under its header, and the section's Symbols line under its prose.
    const section2 = "document.querySelector('[data-snapshot-section=\"2\"]')";
    assert.deepEqual(await js(`[...${section2}.querySelectorAll('.snapshot-file .diff-outline .diff-outline-go')].map(b=>b.textContent)`), ['function start', 'function pause']);
    assert.deepEqual(await js(`[...${section2}.querySelectorAll('.snapshot-prose .section-symbol-go')].map(b=>b.textContent)`), ['start', 'pause']);
    assert.equal(await js("!!document.querySelector('.diff-outline input, .diff-outline-progress')"), false, 'no ticks or progress in an export');
    const marked = (section: number, path: string, line: number) =>
      `[...document.querySelectorAll('[data-snapshot-section="${section}"] [data-snapshot-file="${path}"] [data-snapshot-hunk]')].some(h=>h.shadowRoot?.querySelector('[data-line="${line}"][data-here]'))`;
    await js(`[...${section2}.querySelectorAll('.snapshot-prose .section-symbol-go')][1].click()`);
    await wait(`${marked(2, 'src/worker.ts', 6)}&&location.hash.startsWith('#s=2&line=R6')`, 'a symbol opens the code at its change');

    // Gaps over changes the section does not show say where they went (#563): the code no section shows, as text; a
    // section, as a jump to its line.
    assert.deepEqual(
      await js(`[...${section2}.querySelectorAll('[data-snapshot-file="src/worker.ts"] [data-hidden-in]')].map(g=>[g.hasAttribute('data-trailing'),[...g.querySelectorAll('[data-hidden-target]')].map(t=>t.dataset.hiddenTarget+':'+t.textContent.replace(' ↗',''))])`),
      [
        [false, ['outside:1 line left out']],
        [true, ['section:fn stop: section 3']],
      ]
    );
    assert.equal(await js(`${section2}.querySelector('[data-hidden-target=outside]').tagName`), 'SPAN', 'code left out opens nothing');
    await js(`${section2}.querySelector('button[data-hidden-target=section]').click()`);
    await wait(`${marked(3, 'src/worker.ts', 9)}&&document.documentElement.dataset.readerSection==='3'`, 'the gap goes to section 3, at stop');
    assert.deepEqual(
      await js(`[...document.querySelectorAll('[data-snapshot-section="3"] [data-snapshot-file="src/worker.ts"] [data-hidden-target]')].map(t=>t.textContent.replace(' ↗',''))`),
      ['fn start, fn pause: section 2', '1 line left out']
    );
    // A gap over section 2's constants that also heads the struct below: the constants, by name, lead the bar in a
    // segment of their own; the struct's chip, lines and counts follow it, never inside it.
    const limitsBar = `[...document.querySelectorAll('[data-snapshot-section="3"] [data-snapshot-file="src/limits.rs"] .diff-gap[data-hunk-header]')].find(b=>b.querySelector('.diff-gap-lead'))`;
    await wait(`!!${limitsBar}`, 'section 3 shows the gap over the constants');
    const limits = await js<{ targets: string[]; chip?: string; at?: string; chipInLead: boolean; chipAfterLead: boolean; rangeInLead: boolean; range?: string; counts?: string; beside: boolean }>(
      `(()=>{const b=${limitsBar};const lead=b.querySelector('.diff-gap-lead');const chip=b.querySelector('.hunk-tag');const range=b.querySelector('[data-hunk-range]');
        return {targets:[...lead.querySelectorAll('[data-hidden-target]')].map(t=>t.textContent.replace(' ↗','')),chip:chip?.dataset.hunkTag,at:chip?.dataset.hunkTagAt,
          chipInLead:lead.contains(chip),chipAfterLead:!!chip&&!!(lead.compareDocumentPosition(chip)&Node.DOCUMENT_POSITION_FOLLOWING),rangeInLead:lead.contains(range),
          range:range?.querySelector('[aria-hidden]')?.textContent,counts:b.querySelector('.diff-gap-counts > [aria-hidden]')?.textContent,
          beside:!!chip&&chip.getBoundingClientRect().left>=lead.getBoundingClientRect().right}})()`
    );
    assert.equal(limits.targets.length, 1, JSON.stringify(limits));
    assert.match(limits.targets[0], /const LIMIT_CODE, const LIMIT_TEXT: section 2$/, 'the constants go by their names');
    assert.ok(!/[="]/.test(limits.targets[0]), `no value in the names: ${limits.targets[0]}`);
    assert.deepEqual(
      [limits.chip, limits.at, limits.range, limits.counts],
      ['security', 'a6', 'L6–8', '+3'],
      "the bar's chip, lines and counts are the struct's"
    );
    assert.equal(limits.chipInLead || limits.rangeInLead, false, 'the hunk heads its own part of the bar');
    assert.equal(limits.chipAfterLead && limits.beside, true, 'the chip follows the hidden constants');
    // Pinned, the bar is where the reader is: what the gap leaves out goes, and its chip starts where the chip of the
    // file's first bar, which has no lead, does. Room below, so the last file of the last section can scroll under.
    const limitsFile = `document.querySelector('[data-snapshot-section="3"] [data-snapshot-file="src/limits.rs"]')`;
    await js("document.querySelector('.snapshot-document').style.paddingBottom='2000px'");
    await js(`(()=>{const d=document.querySelector('.snapshot-document');d.scrollTop+=${limitsFile}.querySelectorAll('.diff-hunk')[1].getBoundingClientRect().top-d.getBoundingClientRect().top-10})()`);
    await wait(`${limitsBar}?.hasAttribute('data-stuck')`, 'the bar over the constants pins');
    const pinned = await js<{ width: number; opacity: string; chip: number; first: number }>(
      `(()=>{const b=${limitsBar};const first=${limitsFile}.querySelector('.diff-gap[data-hunk-header] .hunk-tag');const lead=b.querySelector('.diff-gap-lead');
        return {width:lead.getBoundingClientRect().width,opacity:getComputedStyle(lead).opacity,chip:Math.round(b.querySelector('.hunk-tag').getBoundingClientRect().left),first:Math.round(first.getBoundingClientRect().left)}})()`
    );
    assert.ok(pinned.width <= 1 && pinned.opacity === '0', `pinned, the lead folds away: ${JSON.stringify(pinned)}`);
    assert.ok(Math.abs(pinned.chip - pinned.first) <= 1, `pinned, the chip lines up with a bar without a lead: ${JSON.stringify(pinned)}`);
    await js("document.querySelector('.snapshot-document').style.paddingBottom=''");

    // The migration's schema view, first in the section's diagram stack, as the tab's: its table, the table it
    // references with the edge between them, and a row that opens its statement's line in the section's code.
    await open(`${parityUrl}#s=2`);
    const schema = `${section2}.querySelector('.explanation-diagrams-list > [data-kind=schema]')`;
    await wait(`!!${schema}&&${schema}===${section2}.querySelector('.explanation-diagrams-list').firstElementChild`, 'the schema card leads the stack');
    assert.deepEqual(await js(`[...${schema}.querySelectorAll('.schema-table')].map(t=>t.dataset.tableKey)`), ['public.queue_slot', 'public.worker']);
    await wait(`!!${schema}.querySelector('.schema-edges path')`, 'the foreign key is drawn');
    await js(`${schema}.querySelector('[data-col="worker_id"] button').click()`);
    await wait(marked(2, 'db/migrations/0042_queue_slots.sql', 3), "a row opens its statement's line");
    await capture('leftovers');
    await setViewport(win, 1440, 900);

    // Inline explanations, as the tab's diff shows them: the worker's symbol notes head their hunks, with the tab's own
    // note view, and the older line note fills its row's annotation slot. The header's checkbox hides them and closes
    // their rows.
    await open(`${parityUrl}#s=2`);
    const workerFile = `${section2}.querySelector('[data-snapshot-file="src/worker.ts"]')`;
    await wait(`${workerFile}.querySelectorAll('.diff-symbol-note-lead .diff-symbol-note').length===2`, 'the symbol notes head their hunks');
    assert.deepEqual(await js(`[...${workerFile}.querySelectorAll('.diff-symbol-note-lead .diff-symbol-note')].map(n=>n.textContent.includes('worker'))`), [true, true]);
    const lineNote = `${workerFile}.querySelector('[data-snapshot-hunk] > [slot="annotation-additions-2"] .inline-code-explanation')`;
    await wait(`!!${lineNote}?.parentElement?.parentElement?.assignedSlot&&${lineNote}.getBoundingClientRect().height>0`, 'the line note fills its row');
    // A name in a note that the export resolves shows its kind's glyph, as a prose link does, and links where the tab's
    // link goes.
    assert.equal(await js(`!!${workerFile}.querySelector('.diff-symbol-note .symbol-link > code > .symbol-kind-icon[data-symbol-kind]')`), true, "a note's link shows its glyph");
    await js(`${workerFile}.querySelector('.diff-symbol-note .symbol-link').click()`);
    await wait(`location.hash.startsWith('#s=1&line=R1')&&document.documentElement.dataset.readerSection==='1'`, "a note's symbol link goes to its section");
    await open(`${parityUrl}#s=2`);
    const firstHunk = `${workerFile}.querySelector('[data-snapshot-hunk]')`;
    const withNotes = Number(await js(`${firstHunk}.getBoundingClientRect().height`));
    await js("document.querySelector('[data-notes-toggle]').click()");
    await wait(`!${workerFile}.querySelector('.diff-symbol-note, .inline-code-explanation')&&${firstHunk}.getBoundingClientRect().height<${withNotes}`, 'the checkbox hides the notes and their rows');
    await js("document.querySelector('[data-notes-toggle]').click()");
    await wait(`!!${workerFile}.querySelector('.diff-symbol-note')&&${firstHunk}.getBoundingClientRect().height===${withNotes}`, 'and shows them again');

    // A linked name under the pointer: its uses in the section are marked, and its peek shows the definition's rows
    // from section 1, goes there, and lists the sections that change it.
    await open(`${parityUrl}#s=3`);
    const dispatchName = `[...document.querySelectorAll('[data-snapshot-section="3"] [data-snapshot-hunk]')].map(h=>h.shadowRoot?.querySelector('[data-symbol-target^="#s=1&"]')).find(Boolean)`;
    await wait(`!!${dispatchName}`, 'section 3 links dispatch');
    await js(`(${dispatchName}).dispatchEvent(new PointerEvent('pointerover',{bubbles:true,composed:true,pointerType:'mouse'}))`);
    await wait("document.documentElement.dataset.symbolUses==='1'&&!!document.querySelector('[data-snapshot-peek] [data-peek-preview]')", 'the peek opens with the definition');
    assert.equal(await js("document.querySelector('[data-snapshot-peek] .snapshot-peek-code').shadowRoot.querySelector('[data-content] > [data-line]').textContent.trim()"), 'export async function dispatch(command) {');
    assert.deepEqual(await js("[...document.querySelectorAll('[data-peek-changes] button')].map(b=>b.textContent)"), ['Section 1']);
    await capture('symbol-peek');
    await js("document.querySelector('[data-peek-go]').click()");
    await wait(`location.hash.startsWith('#s=1&line=R1')&&!document.querySelector('[data-snapshot-peek]')`, 'the peek goes to the definition');

    // The Brief: section 0, in place of the overview's summary, with the outline beside its parts and the diagrams under
    // both. "§ 2" goes to section 2 in the page and is a #s=2 link; the picker names section 0 "Brief".
    const intro = "document.querySelector('[data-snapshot-section=\"0\"]')";
    const briefChecks = async (label: string) => {
      await wait(`!!${intro}?.querySelector('[data-explanation-brief]')`, `${label}: section 0 is the Brief`);
      assert.equal(await js("!!document.querySelector('[data-explanation-view-toggle], .explanation-view-switch')"), false, 'no toggle');
      assert.equal(await js("document.activeElement===document.querySelector('.snapshot-document')"), true, 'the document has focus');
      assert.equal(await js(`${intro}.querySelector('h2').textContent`), 'Commands now wait for a free queue slot before they run');
      assert.equal(await js(`${intro}.textContent.includes('Change overview')`), false, 'no overview summary beside the Brief');
      assert.deepEqual(await js(`[...${intro}.querySelectorAll('.explanation-brief-part > h3, .explanation-brief-takeaways > h3')].map(h=>h.textContent)`), ['What changed', 'Why', 'What it means', 'Key takeaways']);
      assert.equal(await js(`${intro}.querySelectorAll('.explanation-outline li').length`), 3, 'the outline beside the Brief');
      assert.equal(await js(`${intro}.querySelector('.explanation-overview-aside').getBoundingClientRect().left>=${intro}.querySelector('.explanation-brief-body').getBoundingClientRect().right`), true, 'beside the parts');
      assert.equal(await js(`${intro}.querySelector('.explanation-brief-header').getBoundingClientRect().width>${intro}.querySelector('.explanation-brief-body').getBoundingClientRect().width+100`), true, 'the header spans both columns');
      assert.equal(await js(`${intro}.querySelector('.explanation-brief-section-link[data-brief-section="2"]').getAttribute('href')`), '#s=2');
      assert.equal(await js("document.querySelector('.snapshot-section-picker').textContent"), 'Brief');
    };
    await open(briefUrl);
    await briefChecks('a new export');
    // The header's left edge lines up with the text under it.
    const edges = await js<number[]>(
      `[document.querySelector('.snapshot-header-text').getBoundingClientRect().left, ${intro}.getBoundingClientRect().left + parseFloat(getComputedStyle(${intro}).paddingLeft)]`
    );
    assert.ok(Math.abs(edges[0] - edges[1]) <= 1, `header and body share a left edge: ${JSON.stringify(edges)}`);
    assert.equal(await js("!!document.querySelector('[data-cant-tell]')"), false, "no items: no Can't tell line");
    await wait(`!!${intro}.querySelector('.explanation-overview-diagrams [data-diagram-id=overview-arch] .explanation-diagram-mermaid svg')`, 'the architecture map draws under the Brief');
    assert.equal(await js(`${intro}.querySelector('.explanation-overview-diagrams').getBoundingClientRect().top>=${intro}.querySelector('.explanation-overview-aside').getBoundingClientRect().bottom`), true, 'the diagrams sit below');
    await capture('brief-desktop');
    await js("document.querySelector('[data-theme-toggle]').click()");
    await wait(`!!${intro}.querySelector('.explanation-diagram-mermaid[data-rendered] svg')`, 'the map draws after the theme toggles');
    await capture('brief-desktop-other-theme');
    await js("document.querySelector('[data-theme-toggle]').click()");
    await js(`${intro}.querySelector('.explanation-brief-section-link[data-brief-section="2"]').click()`);
    await wait("document.documentElement.dataset.readerSection==='2' && location.hash.startsWith('#s=2')", '§ 2 goes to section 2');
    assert.equal(await js(`!!${intro}.querySelector('[data-explanation-brief]')`), true, 'the Brief stays in the page');
    // A link to a section opens there.
    await open(`${briefUrl}#s=3`);
    await wait("document.documentElement.dataset.readerSection==='3'", 'a section link opens section 3');
    // An export made with Brief · Full, which saved `view: brief`: it still opens, as one document.
    await open(oldBriefUrl);
    await briefChecks('an old export with a view');
    // "Can't tell", as the tab shows it: the Brief lists the research timeout after What it means. The open question
    // shows only in Open points and the removals only in the verification note, which leaves the timeout to the item.
    await open(cantTellUrl);
    await wait(`!!${intro}?.querySelector('[data-cant-tell=brief]')`, "the Brief's Can't tell part");
    assert.deepEqual(
      await js(`[...${intro}.querySelectorAll('.explanation-brief-part > h3')].map(h=>h.textContent)`),
      ['What changed', 'Why', 'What it means', "What this can't tell you"]
    );
    const exportedItems = await js<string[]>(`[...${intro}.querySelectorAll('[data-cant-tell=brief] li')].map(li=>li.textContent)`);
    assert.equal(exportedItems.length, 1, JSON.stringify(exportedItems));
    assert.match(exportedItems[0], /^Research ran out of time/);
    assert.equal(await js<number>(`${intro}.textContent.split('old queue limit').length - 1`), 1, 'the open question shows once');
    const exportedNote = await js<string>(`${intro}.querySelector('.explanation-verification')?.textContent ?? ''`);
    assert.match(exportedNote, /2 claims removed/);
    assert.match(exportedNote, /\(from “/);
    assert.doesNotMatch(exportedNote, /Research/);
    assert.equal(await js("!!document.querySelector('[data-cant-tell=section]')"), false, 'removals are not unknowns');
    await js(`${intro}.querySelector('[data-cant-tell=brief]').scrollIntoView({block:'center'})`);
    await capture('cant-tell-brief');
    await js("document.querySelector('[data-theme-toggle]').click()");
    await capture('cant-tell-brief-other-theme');
    await js("document.querySelector('[data-theme-toggle]').click()");
    // Removals but no unknowns: no "Can't tell" at all.
    await open(removalsUrl);
    await wait(`!!${intro}?.querySelector('[data-explanation-brief]') && !!${intro}.querySelector('.explanation-verification')`, 'the Brief and its note');
    assert.equal(await js("!!document.querySelector('[data-cant-tell]')"), false, "removals only: no Can't tell");
    assert.match(await js<string>(`${intro}.querySelector('.explanation-verification').textContent`), /2 claims removed/);
    await open(cantTellOverviewUrl);
    await wait(`!!${intro}?.querySelector('[data-cant-tell=overview]')`, "the overview's Can't tell line without a Brief");
    assert.equal(await js(`${intro}.querySelector('[data-cant-tell=overview] h3').textContent`), "What this can't tell you");
    assert.match(await js<string>(`${intro}.querySelector('[data-cant-tell=overview]').textContent`), /Research ran out of time/);
    assert.equal(await js(`!!${intro}.querySelector('[data-explanation-brief]')`), false);
    await js(`${intro}.querySelector('[data-cant-tell=overview]').scrollIntoView({block:'center'})`);
    await capture('cant-tell-overview');

    // The dependency graph's change, as the app shows it (components/DependencyChange.tsx): the summary line, the
    // change named in words on the nodes, the fold opening and closing from the export's own drawings, and the list.
    await open(dependenciesUrl);
    const graph = "document.querySelector('[data-diagram-id=dependencies-modules]')";
    const graphDrawn = `!!${graph}?.querySelector('.explanation-diagram-mermaid[data-rendered] svg')`;
    await wait(graphDrawn, 'the exported dependency graph');
    const summary = await js<string[][]>(`[...${graph}.querySelectorAll('.dependency-summary-part')].map(p=>[p.dataset.kind,p.dataset.count,p.dataset.added,p.dataset.removed])`);
    // The overview's view: only what changed, so log.ts and the unchanged imports are not counted.
    assert.deepEqual(summary.slice(0, 2), [
      ['modules', '4', '1', '12'],
      ['imports', '3', '3', '13'],
    ], 'the summary line');
    assert.equal(await js(`!!${graph}.querySelector('svg g.node.added .dg-status-added')`), true, 'an added node says "Added"');
    assert.equal(await js(`!!${graph}.querySelector('svg g.node.removed .dg-status-removed')`), true, 'a removed node says "Removed"');
    // The export draws the same hues as the app.
    assertDiffHues(await js<Record<string, string>>(diffHues(graph)));
    await js(`${graph}.querySelector('svg g.node.dg-fold').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`${graphDrawn}&&!${graph}.querySelector('svg g.node.dg-fold')&&${graph}.querySelectorAll('svg g.node.removed').length===12`, 'the fold opens from its exported drawing');
    await js(`[...${graph}.querySelectorAll('.dependency-fold-controls button')].find(b=>b.textContent.startsWith('Hide 12')).click()`);
    await wait(`${graphDrawn}&&!!${graph}.querySelector('svg g.node.dg-fold')`, 'Hide closes it again');
    const pictureNodes = await js<number>(`${graph}.querySelectorAll('svg g.node').length`);
    const pictureEdges = await js<number>(`${graph}.querySelectorAll('svg path[data-edge]').length`);
    await js(`${graph}.querySelector('.dependency-list-switch').click()`);
    await wait(`!!${graph}.querySelector('.dependency-list')`, 'the list');
    assert.equal(await js<number>(`${graph}.querySelectorAll('.dependency-list-group').length`), pictureNodes, 'a group per module drawn');
    assert.equal(await js<number>(`${graph}.querySelectorAll('.dependency-list-row').length`), pictureEdges, 'a row per import drawn');
    assert.equal(await js(`[...${graph}.querySelectorAll('.dependency-glyph')].every(g=>g.getAttribute('aria-hidden')==='true'&&g.nextElementSibling?.classList.contains('sr-only'))`), true, 'each glyph has its word');
    await capture('export-dependencies-list');

    // The overview of a large app's PR: the three changes drawn, its notes under the summary, as in the app.
    await open(hubsUrl);
    await wait(graphDrawn, 'the exported hub overview');
    assert.equal(await js<number>(`${graph}.querySelectorAll('svg g.node').length`), 6, 'six modules drawn');
    const notes = await js<string[]>(`[...${graph}.querySelectorAll('.dependency-change-notes li')].map(l=>l.textContent)`);
    assert.equal(notes.length, 2, notes.join(' | '));
    assert.match(notes[0], /^2 test files\b/);
    assert.ok(notes[1].includes('audio/player.ts') && notes[1].includes('settings.ts'), notes[1]);
    assert.equal(await js(`!!${graph}.querySelector('.dependency-graph-full')`), false, 'no link to Changes in an export');
    await capture('export-dependency-hubs');

    // An encrypted file: a passphrase screen with nothing of the explanation on it; a wrong passphrase says so and the
    // field stays for another try; the right one shows the reader exactly as the plain file shows it.
    const readerView =
      "JSON.stringify({title:document.title,sections:[...document.querySelectorAll('[data-snapshot-section]')].map(s=>[s.dataset.snapshotSection,s.querySelector('h2')?.textContent,s.querySelector('.snapshot-prose')?.textContent]),diagrams:document.querySelectorAll('[data-diagram-id]').length})";
    const settled = `${hunks}.length===2&&${hunks}.every(h=>h.shadowRoot?.querySelector('[data-line]'))&&(()=>{const d=[...document.querySelectorAll('.explanation-diagram-mermaid')];return d.length===8&&d.every(e=>e.dataset.rendered&&e.querySelector('svg'))})()`;
    await open(fileUrl);
    await wait(settled, 'the plain file settles');
    const plainView = await js<string>(readerView);
    const openLocked = async (url: string) => {
      // A fresh document each time: the same file with another fragment would only scroll the unlocked page.
      await win.loadURL('about:blank');
      await win.loadURL(url);
      await wait("!!document.querySelector('[data-unlock-input]')&&document.documentElement.dataset.snapshotLocked!==undefined", 'the passphrase screen');
    };
    const tryPassphrase = (passphrase: string) =>
      js(`(()=>{const i=document.querySelector('[data-unlock-input]');i.value=${JSON.stringify(passphrase)};i.form.requestSubmit()})()`);
    await openLocked(encryptedUrl);
    assert.equal(await js('document.title'), 'Gnosis explanation', 'no title before unlock');
    assert.equal(await js("document.querySelectorAll('[data-snapshot-section]').length"), 0);
    assert.equal(await js("document.body.textContent.includes('Bound work before it reaches the worker')"), false);
    assert.equal(await js("document.activeElement===document.querySelector('[data-unlock-input]')"), true, 'the field has focus');
    await capture('unlock');
    await js("document.documentElement.classList.toggle('dark')");
    await capture('unlock-other-theme');
    await js("document.documentElement.classList.toggle('dark')");
    await tryPassphrase('orbit maple sincere unwind gravy tadpoles');
    await wait("document.querySelector('[data-unlock-error]')?.dataset.unlockError==='passphrase'&&!document.querySelector('[data-unlock-input]').disabled", 'a wrong passphrase says so');
    assert.equal(await js('document.documentElement.dataset.snapshotLocked'), '', 'still locked');
    await wait("document.activeElement===document.querySelector('[data-unlock-input]')", 'the field is ready for another try');
    await capture('unlock-wrong');
    await tryPassphrase(PASSPHRASE);
    await wait("document.documentElement.dataset.snapshotReady!==undefined&&document.documentElement.dataset.snapshotLocked===undefined", 'the passphrase unlocks');
    assert.equal(await js("document.activeElement===document.querySelector('.snapshot-document')"), true, 'the document has focus');
    await wait(settled, 'the unlocked file settles');
    assert.equal(await js<string>(readerView), plainView, 'the unlocked reader shows what the plain file shows');
    // `#s=3` after unlock opens section 3, and J and K still write the fragment.
    await openLocked(`${encryptedUrl}#s=3`);
    await tryPassphrase(PASSPHRASE);
    await wait(
      `(()=>{const s=document.querySelector('[data-snapshot-section="3"]');if(!s)return false;const top=s.getBoundingClientRect().top;return document.documentElement.dataset.readerSection==='3'&&top>=0&&top<200})()`,
      'the fragment opens section 3 after unlock'
    );
    await key('k');
    await wait("location.hash==='#s=2'", 'K moves to section 2 after unlock');
    // A link with the passphrase (`#pass=`, the dialog's Copy link ending): it opens without the passphrase screen, and
    // `pass` leaves the URL, other keys kept. A wrong one shows the screen, saying so. Nothing keeps the passphrase.
    const openFresh = async (url: string) => {
      await win.loadURL('about:blank');
      await win.loadURL(url);
    };
    const byLink = "document.documentElement.dataset.snapshotReady!==undefined&&document.documentElement.dataset.snapshotLocked===undefined&&document.documentElement.dataset.snapshotUnlockedBy==='link'";
    const passLink = `${encryptedUrl}#pass=${encodeURIComponent(PASSPHRASE)}`;
    await openFresh(passLink);
    await wait(byLink, '#pass= unlocks without the screen');
    assert.equal(await js("location.href.includes('pass=')"), false, 'pass leaves the URL');
    assert.equal(await js("!!document.querySelector('[data-unlock-input]')"), false);
    await wait(settled, 'the file opened by its link settles');
    assert.equal(await js<string>(readerView), plainView, 'the link opens the same reader');
    assert.equal(
      await js(`[document.documentElement.outerHTML,document.title,JSON.stringify({...localStorage}),JSON.stringify({...sessionStorage}),JSON.stringify(history.state)].some(t=>t.includes(${JSON.stringify(PASSPHRASE)})||t.includes(${JSON.stringify(encodeURIComponent(PASSPHRASE))}))`),
      false,
      'the passphrase is not in the page, title or storage'
    );
    await openFresh(`${passLink}&s=3`);
    await wait(
      `${byLink}&&/^#s=3(&|$)/.test(location.hash)&&(()=>{const s=document.querySelector('[data-snapshot-section="3"]');if(!s)return false;const top=s.getBoundingClientRect().top;return document.documentElement.dataset.readerSection==='3'&&top>=0&&top<200})()`,
      '#pass=…&s=3 opens section 3'
    );
    await openFresh(`${encryptedUrl}#pass=${encodeURIComponent('orbit maple')}&s=2`);
    await wait("document.querySelector('[data-unlock-error]')?.dataset.unlockError==='link'&&!!document.querySelector('[data-unlock-input]')", "a wrong #pass= shows the screen, saying so");
    assert.equal(await js('location.hash'), '#s=2', 'pass leaves the URL, s stays');
    assert.equal(await js("document.querySelector('[data-unlock-input]').value"), '', 'the field starts empty');
    // A `#pass=` added to the open page, after its fragment: taken out and tried while the screen shows.
    await js(`location.hash=${JSON.stringify(`#s=2#pass=${encodeURIComponent(PASSPHRASE)}`)}`);
    await wait(`${byLink}&&document.documentElement.dataset.readerSection==='2'&&!location.href.includes('pass=')`, 'a #pass= added to the page unlocks it, at section 2');
    // A plain file ignores `pass`, and drops it from the URL all the same.
    await openFresh(`${fileUrl}#pass=x&s=2`);
    await wait("document.documentElement.dataset.snapshotReady!==undefined&&document.documentElement.dataset.readerSection==='2'&&!location.hash.includes('pass')", 'a plain file ignores pass');
    // A `#pass=` added after the open reader's fragment: the reader still follows `s` (popstate comes first), and pass goes.
    await js("location.hash='#s=3#pass=abc'");
    await wait("document.documentElement.dataset.readerSection==='3'&&location.hash==='#s=3'", 'the open reader lands on section 3, pass removed');
    // No WebCrypto or gzip streams: a plain "can't decrypt in this browser", and no passphrase field.
    await win.loadURL(unsupportedUrl);
    await wait('document.documentElement.dataset.snapshotUnsupported!==undefined', "the browser can't decrypt");
    assert.equal(await js("!!document.querySelector('[data-unlock-input]')"), false);

    // Viewed (lib/explanation-snapshot-viewed.ts), as the tab marks it: a section's Section viewed checkbox marks it
    // (with files, every one of them), and a viewed section folds to its heading; a file's Viewed folds it to its header.
    // Marks are kept in the page's storage under opaque ids, and come back when the file opens again.
    const sectionAt = (n: number) => `document.querySelector('[data-snapshot-section="${n}"]')`;
    const progress = "(()=>{const p=document.querySelector('[data-viewed-progress]');return p?[p.dataset.sectionsViewed,p.dataset.sections,p.dataset.filesViewed,p.dataset.files].join('/'):''})()";
    const folded = (n: number) =>
      `(${sectionAt(n)}.dataset.collapsed!==undefined&&${sectionAt(n)}.querySelector('.snapshot-section-body').hidden&&!${sectionAt(n)}.querySelector('.explanation-section-code:not([hidden])')&&${sectionAt(n)}.querySelector('[data-section-fold]')?.getAttribute('aria-expanded')==='false')`;
    const openViewed = (n: number) =>
      `(${sectionAt(n)}.dataset.viewed==='all'&&${sectionAt(n)}.dataset.collapsed===undefined&&!${sectionAt(n)}.querySelector('.snapshot-section-body').hidden&&${sectionAt(n)}.querySelector('[data-section-fold]')?.getAttribute('aria-expanded')==='true')`;
    const viewedDump = `({progress:${progress},storage:document.documentElement.dataset.viewedStorage,sections:[...document.querySelectorAll('section[data-snapshot-section]')].map(s=>[s.dataset.snapshotSection,s.dataset.viewed,s.dataset.collapsed!==undefined]),files:[...document.querySelectorAll('[data-snapshot-file]')].map(f=>[f.dataset.snapshotFile,f.dataset.viewed,f.dataset.collapsed]),active:document.activeElement?.outerHTML.slice(0,120),hash:location.hash,section:document.documentElement.dataset.readerSection,stored:Object.keys(localStorage).length})`;
    const viewedWait = (expression: string, label: string) => waitFor(win.webContents, expression, { label, dump: viewedDump });
    const press = (keyCode: string, char?: string) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      if (char) win.webContents.sendInputEvent({ type: 'char', keyCode: char });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    };
    // Ready once the marks' ids are (WebCrypto answers after the first render): before that a tick does nothing.
    const opened = "document.documentElement.dataset.snapshotReady!==undefined&&document.documentElement.dataset.viewedStorage!==undefined";
    await openFresh(fileUrl);
    await wait(opened, 'the plain file opens');
    await js('localStorage.clear()');
    await openFresh(fileUrl);
    await viewedWait(`${opened}&&document.documentElement.dataset.viewedStorage==='local'&&${progress}.startsWith('0/3/0/')`, 'nothing is viewed, and the file has storage');
    // Section 2 (no files): marked, it folds to its heading, and the progress counts it.
    await js(`${sectionAt(2)}.querySelector('[data-section-viewed]').click()`);
    await viewedWait(`${folded(2)}&&${progress}.startsWith('1/3/')&&!!document.querySelector('.snapshot-outline a[href="#s=2"][data-viewed]')`, 'a viewed section folds and counts');
    assert.equal(await js(`${sectionAt(2)}.querySelector('h2').textContent`), 'Adapt batches without changing order', 'the heading stays');
    const stored = await js<string>('JSON.stringify({...localStorage})');
    for (const text of ['Adapt batches', 'command-queue', 'klang', 'slide-2'])
      assert.equal(stored.includes(text), false, `"${text}" is not stored`);
    // Opened again, the mark is back.
    await openFresh(fileUrl);
    await viewedWait(`${opened}&&${folded(2)}&&${sectionAt(2)}.querySelector('[data-section-viewed]').checked&&${progress}.startsWith('1/3/')`, 'the mark is restored');
    // The keyboard: Enter on the heading opens the section and closes it again; Space on the checkbox unmarks it.
    win.webContents.focus();
    await js(`${sectionAt(2)}.querySelector('[data-section-fold]').focus()`);
    press('Enter', '\r');
    await viewedWait(`${openViewed(2)}&&document.activeElement===${sectionAt(2)}.querySelector('[data-section-fold]')`, 'Enter opens the viewed section, focus kept');
    press('Enter', '\r');
    await viewedWait(folded(2), 'Enter folds it again');
    await js(`${sectionAt(2)}.querySelector('[data-section-viewed]').focus()`);
    press('Space', ' ');
    await viewedWait(`${sectionAt(2)}.dataset.viewed==='none'&&${sectionAt(2)}.dataset.collapsed===undefined&&!${sectionAt(2)}.querySelector('[data-section-fold]')&&${progress}.startsWith('0/3/')`, 'Space unmarks it, and it opens');
    await viewedWait(`document.activeElement===${sectionAt(2)}.querySelector('[data-section-viewed]')`, 'the checkbox keeps focus');
    // J goes on from section 2; to a viewed section, it opens it.
    await js(`${sectionAt(3)}.querySelector('[data-section-viewed]').click()`);
    await viewedWait(folded(3), 'section 3 is viewed and folded');
    await js("location.hash='#s=2'");
    await viewedWait("document.documentElement.dataset.readerSection==='2'", 'at section 2');
    await key('j');
    await viewedWait(`document.documentElement.dataset.readerSection==='3'&&${openViewed(3)}`, 'J opens a viewed section it goes to');
    // `#s=` to a viewed section opens it.
    await openFresh(`${fileUrl}#s=3`);
    await viewedWait(`${opened}&&document.documentElement.dataset.readerSection==='3'&&${openViewed(3)}`, '#s=3 opens the viewed section');
    // A file: its Viewed folds it to its header, which opens it again; the section with that one file is viewed too.
    await openFresh(fileUrl);
    await wait(opened, 'the file opens again');
    await js(`${sectionAt(3)}.querySelector('[data-section-viewed]').click()`);
    await viewedWait(`${progress}.startsWith('0/3/0/')`, 'section 3 unmarked by click');
    await openFresh(`${parityUrl}#s=2`);
    const workerBlock = `${sectionAt(2)}.querySelector('[data-snapshot-file="src/worker.ts"]')`;
    await viewedWait(`${opened}&&!!${workerBlock}`, 'the parity file opens');
    await js(`${workerBlock}.querySelector('[data-file-viewed]').click()`);
    await viewedWait(
      `${workerBlock}.dataset.collapsed!==undefined&&${workerBlock}.querySelector('.snapshot-diff').hidden&&${workerBlock}.querySelector('[data-file-fold]').getAttribute('aria-expanded')==='false'&&${sectionAt(2)}.dataset.viewed==='some'&&${sectionAt(2)}.querySelector('[data-section-viewed]').indeterminate&&${sectionAt(2)}.dataset.collapsed===undefined`,
      'a viewed file folds to its header; its section is part viewed and stays open'
    );
    await js(`${workerBlock}.querySelector('[data-file-fold]').click()`);
    await viewedWait(`!${workerBlock}.querySelector('.snapshot-diff').hidden&&${workerBlock}.querySelector('[data-file-fold]').getAttribute('aria-expanded')==='true'&&${workerBlock}.dataset.viewed!==undefined`, 'the header opens it again');
    await js(`${workerBlock}.querySelector('[data-file-viewed]').click()`);
    await viewedWait(`${workerBlock}.dataset.viewed===undefined&&${sectionAt(2)}.dataset.viewed==='none'`, 'unmarked');
    // A one-file section: ticking its file folds the section. Read from inside its code, the heading comes back into
    // view, and focus goes to its fold button.
    await openFresh(fileUrl);
    await wait(opened, 'the file opens for the one-file section');
    const queueBlock = `${sectionAt(1)}.querySelector('[data-snapshot-file]')`;
    await js(`(()=>{const d=document.querySelector('.snapshot-document');d.scrollTop+=${queueBlock}.getBoundingClientRect().top-d.getBoundingClientRect().top+200})()`);
    await viewedWait(`${sectionAt(1)}.getBoundingClientRect().top<document.querySelector('.snapshot-document').getBoundingClientRect().top`, 'read from inside section 1');
    await js(`${queueBlock}.querySelector('[data-file-viewed]').click()`);
    await viewedWait(
      `${folded(1)}&&document.activeElement===${sectionAt(1)}.querySelector('[data-section-fold]')&&(()=>{const d=document.querySelector('.snapshot-document').getBoundingClientRect();const h=${sectionAt(1)}.querySelector('h2').getBoundingClientRect();return h.top>=d.top-1&&h.bottom<=d.bottom})()`,
      'the section folds with its heading in view and focus on its button'
    );
    await js(`${sectionAt(1)}.querySelector('[data-section-viewed]').click()`);
    await viewedWait(`${sectionAt(1)}.dataset.viewed==='none'`, 'section 1 unmarked');

    // An encrypted file: marks made after unlock come back after the next unlock, under the same opaque ids.
    await js('localStorage.clear()');
    await openLocked(encryptedUrl);
    await tryPassphrase(PASSPHRASE);
    await viewedWait(`${opened}&&document.documentElement.dataset.snapshotLocked===undefined&&!!${sectionAt(2)}`, 'the encrypted file unlocks');
    await js(`${sectionAt(2)}.querySelector('[data-section-viewed]').click()`);
    await viewedWait(folded(2), 'marked in the encrypted file');
    const encryptedStored = await js<string>('JSON.stringify({...localStorage})');
    for (const text of ['Adapt batches', 'command-queue', 'klang', 'slide-2'])
      assert.equal(encryptedStored.includes(text), false, `"${text}" is not stored for an encrypted file`);
    await openLocked(encryptedUrl);
    assert.equal(await js("document.querySelectorAll('[data-snapshot-section]').length"), 0, 'nothing shows before unlock');
    await tryPassphrase(PASSPHRASE);
    await viewedWait(`${opened}&&document.documentElement.dataset.snapshotLocked===undefined&&!!${sectionAt(2)}&&${folded(2)}&&${progress}.startsWith('1/3/')`, 'the mark is restored after unlock');
    await js('localStorage.clear()');

    // Nothing but the files themselves was requested, and the policy refused nothing.
    const remote = requests.filter((url) => !/^(?:file|data|about|blob):/.test(url));
    assert.deepEqual(remote, [], 'no network requests');
    assert.deepEqual(policy, [], 'no policy violations');
    win.destroy();

    // The same snapshot as a shared link (gnosis.to/e/<id>#key=…), in the Worker's pages (tests/share-reader-check.ts).
    if (!diffsSnapshot) throw new Error('The diffs snapshot was not built.');
    await checkSharedReader(diffsSnapshot, template, process.env.GNOSIS_SHARE_CLIENT ?? '');
    console.log('explanation-export: all checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
