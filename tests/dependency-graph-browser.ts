import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, settleStill, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import { assertDiffHues, diffHues } from './dependency-graph-hues';
import type { ExplanationSnapshot } from '../lib/explanation-snapshot';

/**
 * The dependency and call-graph diff (components/DependencyGraphCard.tsx), on the workbench fixture's
 * `?dependency-graph` scenario (tests/fixtures/dependency-graph.ts): Changes' Dependencies view draws the module graph
 * with its legend, its summary line and its changes named in words, folds the 12 removed files and opens them in
 * place, shows the same graph as a list, switches to the call graph, and a node opens its file; the Explanation's overview shows the same
 * graph, marked as built from the code; and an export carries it drawn in light and dark. On a large app's PR
 * (`?dependency-graph=hubs`), the overview draws only the three real changes, small, with tests and hubs as notes, and
 * "Full graph in Changes" opens the full view, where Show tests takes the tests out.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((e: unknown) => {
      throw new Error(`${code}: ${String(e)}`);
    }) as Promise<T>;
  const dump =
    "({tab:document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent,error:document.querySelector('details pre')?.textContent,tabs:[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].map(t=>t.textContent+'='+t.dataset.state),buttons:[...document.querySelectorAll('.changes-toolbar button')].map(b=>b.getAttribute('aria-label')||b.textContent.trim()),dialog:!!document.querySelector('.dependency-graph-dialog'),status:[...document.querySelectorAll('.dependency-graph-status')].map(e=>e.textContent),cards:[...document.querySelectorAll('.explanation-diagram-card')].map(c=>c.dataset.diagramId+':'+(c.querySelector('.explanation-diagram-mermaid')?.dataset.rendered??'-')),sections:[...document.querySelectorAll('section[aria-label^=\"src/\"]')].map(s=>s.getAttribute('aria-label'))})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  /** Presses a visible button by its text, as a pointer does: a Radix tab switches on mousedown. */
  const press = (label: string, within = 'document') =>
    js(
      `(()=>{const e=[...${within}.querySelectorAll('button')].find(b=>b.checkVisibility({visibilityProperty:true})&&b.textContent.trim()===${JSON.stringify(label)});if(!e)throw Error('Missing button '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/dependencies/build');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const card = (id: string, within = 'document') => `${within}.querySelector('[data-diagram-id=${id}]')`;
  const drawn = (id: string, within = 'document') => `!!${card(id, within)}?.querySelector('.explanation-diagram-mermaid[data-rendered] svg')`;
  try {
    // ── Changes: the Dependencies view ──
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?dependency-graph&keep-progress&theme=light`);
    await js("document.title='Gnosis — dependency graph checks'; localStorage.removeItem('gnosis-explanation-diagrams-collapsed')");
    await waitForWorkbenchQueue(win.webContents);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR')", 'Open PR');
    await press('Open PR');
    await wait("!!document.querySelector('.pr-description')", 'the PR page');
    await press('Changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent==='Changes'", 'the Changes tab');
    const graphButton = "document.querySelector('.changes-toolbar button[aria-label=Dependencies]')";
    await wait(`!!${graphButton}`, 'the Dependencies button');
    await js(`${graphButton}.click()`);
    const dialog = "document.querySelector('.dependency-graph-dialog')";
    await wait(drawn('dependencies-modules', dialog), 'the module graph in the dialog');
    // Built from the code, with its legend, the new cycle named, and new and removed edges marked by more than colour.
    assert.equal(await js(`${card('dependencies-modules', dialog)}.querySelector('.explanation-diagram-kind').textContent`), 'Built from the code');
    assert.ok((await js<number>(`${dialog}.querySelectorAll('.dependency-legend li').length`)) >= 3, 'the legend');
    assert.match(await js<string>(`${card('dependencies-modules', dialog)}.querySelector('.explanation-diagram-takeaway').textContent`), /cycle/);
    const labels = await js<string[]>(`[...${card('dependencies-modules', dialog)}.querySelectorAll('.edgeLabel')].map(e=>e.textContent.trim()).filter(Boolean)`);
    assert.ok(labels.some((label) => label.startsWith('added')), `an added edge: ${labels.join(', ')}`);
    assert.ok(labels.includes('removed'), `a removed edge: ${labels.join(', ')}`);
    // The summary line under the picture: each kind with its signed change, said in words too.
    const modules = card('dependencies-modules', dialog);
    const summary = await js<string[][]>(
      `[...${modules}.querySelectorAll('.dependency-summary-part')].map(p=>[p.dataset.kind,p.dataset.count,p.dataset.added,p.dataset.removed,String(!!p.querySelector('.sr-only')?.textContent)])`
    );
    assert.deepEqual(summary, [
      ['modules', '5', '1', '12', 'true'],
      ['imports', '5', '3', '13', 'true'],
      ['cycles', '1', '0', '0', 'true'],
    ], 'the summary line, each part with its words');
    // Changes named in words on the nodes: Added, Removed (struck, dashed), and the reserved row on unchanged ones.
    const words = await js<Record<string, string>>(
      `Object.fromEntries([...${modules}.querySelectorAll('svg g.node')].map(n=>[n.querySelector('.nodeLabel')?.textContent.split(/Added|Removed|Changed|Moved|Old place/)[0].trim(),n.querySelector('.dg-status')?.textContent+(n.querySelector('.dg-status-none')?':hidden':'')]))`
    );
    assert.equal(words['batch.tsdeps/'], 'Added', JSON.stringify(words));
    assert.equal(words['12 files removeddeps/legacy/'], 'Removed', JSON.stringify(words));
    assert.equal(words['log.tsdeps/'], 'Old place:hidden', JSON.stringify(words));
    assert.equal(await js(`getComputedStyle(${modules}.querySelector('svg g.node.removed .nodeLabel')).textDecorationLine`), 'line-through', 'a removed node is struck');
    assertDiffHues(await js<Record<string, string>>(diffHues(modules)));
    assert.equal(await js(`getComputedStyle(${modules}.querySelector('svg g.node.dg-fold .dg-fold-label')).display`), 'inline-block', "a fold's count label takes no strike-through");
    await capture('changes-dependencies-modules');

    // The fold: one node for the 12 removed files, opened in place, closed again with Hide.
    const drawnModules = drawn('dependencies-modules', dialog);
    assert.equal(await js(`${modules}.querySelector('svg g.node.dg-fold').getAttribute('aria-expanded')`), 'false');
    await js(`${modules}.querySelector('svg g.node.dg-fold').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`${drawnModules}&&!${modules}.querySelector('svg g.node.dg-fold')&&${modules}.querySelectorAll('svg g.node.removed').length===12`, 'the fold opens');
    // Focus moves to the counterpart: the Hide button, then back to the fold's node.
    await wait(`document.activeElement?.textContent==='Hide 12 files removed'`, 'focus on Hide');
    await capture('changes-dependencies-fold-open');
    await press('Hide 12 files removed', modules);
    await wait(`${drawnModules}&&!!${modules}.querySelector('svg g.node.dg-fold')`, 'Hide closes the fold');
    await wait(`document.activeElement?.matches?.('svg g.node.dg-fold')`, 'focus on the fold node');

    // Show as list: the same graph, a group per module drawn and a row per import drawn, glyphs with words.
    const pictureNodes = await js<string[]>(`[...${modules}.querySelectorAll('svg g.node .nodeLabel')].map(l=>l.textContent.split(/Added|Removed|Changed|Moved|Old place/)[0].replace(/\\s+/g,''))`);
    const pictureEdges = await js<number>(`${modules}.querySelectorAll('svg path[data-edge]').length`);
    await js(`${modules}.querySelector('.dependency-list-switch').click()`);
    await wait(`!!${modules}.querySelector('.dependency-list')`, 'the list');
    assert.equal(await js(`${modules}.querySelector('.dependency-list-switch').getAttribute('aria-checked')`), 'true');
    const listNodes = await js<string[]>(`[...${modules}.querySelectorAll('.dependency-list-heading')].map(h=>[...h.querySelectorAll('.dependency-list-name,.dependency-list-note')].map(e=>e.textContent).join('').replace(/\\s+/g,''))`);
    assert.deepEqual([...listNodes].sort(), [...pictureNodes].sort(), 'the list names the modules the picture draws');
    assert.equal(await js<number>(`${modules}.querySelectorAll('.dependency-list-row').length`), pictureEdges, 'a row per import drawn');
    assert.equal(await js(`[...${modules}.querySelectorAll('.dependency-glyph')].every(g=>g.getAttribute('aria-hidden')==='true'&&g.nextElementSibling?.classList.contains('sr-only'))`), true, 'each glyph has its word');
    // The fold opens in the list too, and closes again.
    await press('Show 12 files', modules);
    await wait(`${modules}.querySelectorAll('.dependency-list-group').length===${pictureNodes.length - 1 + 12}`, 'the fold opens in the list');
    await wait(`document.activeElement?.textContent==='Hide 12 files removed'`, 'focus on the list Hide');
    await press('Hide 12 files removed', modules);
    await wait(`${modules}.querySelectorAll('.dependency-list-group').length===${pictureNodes.length}`, 'and closes');
    await wait(`document.activeElement?.textContent==='Show 12 files'`, 'focus on Show');
    // Expand has nothing to show for a list.
    assert.equal(await js(`!!${modules}.querySelector('.explanation-diagram-expand')`), false, 'no Expand in list mode');
    await capture('changes-dependencies-list');
    await js(`${modules}.querySelector('.dependency-list-switch').click()`);
    await wait(drawnModules, 'the picture again');

    // The call graph, a switch away, shows the moved function where it went.
    await press('Calls', dialog);
    await wait(drawn('dependencies-calls', dialog), 'the call graph');
    assert.match(await js<string>(`${card('dependencies-calls', dialog)}.querySelector('.explanation-diagram-mermaid svg').textContent`), /moved from worker\.ts/);
    await capture('changes-dependencies-calls');

    // A node of a changed file opens it in Changes.
    await press('Modules', dialog);
    await wait(drawn('dependencies-modules', dialog), 'the module graph again');
    await js(`[...${dialog}.querySelectorAll('g.node.dg-linked')].find(e=>e.getAttribute('aria-label').startsWith('batch.ts')).dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`!${dialog}`, 'the dialog to close');
    await wait("!!document.querySelector('section[aria-label=\"deps/batch.ts\"]')", 'the file the node opened');

    // ── Explanation: the overview's graph ──
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?dependency-graph&theme=light`);
    await waitForWorkbenchQueue(win.webContents);
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open AI explanation')", 'Open AI explanation');
    await press('Open AI explanation');
    await wait("!!document.querySelector('.explanation-reader')", 'the reader');
    const overview = "document.querySelector('.explanation-introduction')";
    await wait(drawn('dependencies-modules', overview), 'the overview graph');
    assert.equal(await js(`${card('dependencies-modules', overview)}.querySelector('.explanation-diagram-kind').textContent`), 'Built from the code');
    await js(`${card('dependencies-modules', overview)}.scrollIntoView({block:'start'})`);
    await capture('explanation-dependencies');
    for (const theme of ['dark', 'light'] as const) {
      await js(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
      await wait(`${card('dependencies-modules', overview)}?.querySelector('.explanation-diagram-mermaid')?.dataset.rendered==='${theme}'`, `the overview graph in ${theme}`);
      await capture(`explanation-dependencies-${theme}`);
    }

    // ── The overview's own view of a large app's PR (`?dependency-graph=hubs`, tests/fixtures/dependency-graph.ts) ──
    // 40 modules with hubs and test files, three real import changes: the overview draws those three, small; tests and
    // hubs are notes. "Full graph in Changes" opens the full view, where Show tests takes the tests out.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?dependency-graph=hubs&theme=light`);
    await js("localStorage.removeItem('gnosis-explanation-diagrams-collapsed')");
    await waitForWorkbenchQueue(win.webContents);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR')", 'Open PR');
    await press('Open PR');
    await wait("[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].some(t=>t.textContent.trim()==='Explanation')", 'the Explanation tab');
    await press('Explanation');
    await wait(drawn('dependencies-modules', overview), 'the overview of the hub fixture');
    const hubs = card('dependencies-modules', overview);
    const hubNodes = await js<string[]>(`[...${hubs}.querySelectorAll('svg g.node .nodeLabel')].map(l=>l.textContent.split(/Added|Removed|Changed|Moved|Old place/)[0].trim())`);
    assert.equal(hubNodes.length, 6, `the three changes and their six modules: ${hubNodes.join(', ')}`);
    assert.ok(hubNodes.every((label) => !/\.test\.ts|^(?:log|errors|settings)\.ts/.test(label)), `no test file and no hub: ${hubNodes.join(', ')}`);
    assert.equal(await js<number>(`${hubs}.querySelectorAll('svg path[data-edge]').length`), 3, 'only the changed imports');
    const height = await js<number>(`${hubs}.querySelector('.explanation-diagram-mermaid svg').getBoundingClientRect().height`);
    const screen = await js<number>('innerHeight');
    assert.ok(height > 0 && height < screen, `the picture fits one screen: ${height}px of ${screen}px`);
    const notes = await js<string[]>(`[...${hubs}.querySelectorAll('.dependency-change-notes li')].map(l=>l.textContent)`);
    assert.equal(notes.length, 2, notes.join(' | '));
    assert.match(notes[0], /^2 test files\b/);
    assert.ok(notes[1].includes('audio/player.ts') && notes[1].includes('settings.ts'), notes[1]);
    await js(`${hubs}.scrollIntoView({block:'start'})`);
    for (const theme of ['dark', 'light'] as const) {
      await js(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
      await wait(`${hubs}?.querySelector('.explanation-diagram-mermaid')?.dataset.rendered==='${theme}'`, `the hub overview in ${theme}`);
      await capture(`explanation-dependency-hubs-${theme}`);
    }
    // "Full graph in Changes": the Dependencies view, with one hop of context, the hubs and the tests.
    await press('Full graph in Changes', overview);
    await wait(drawn('dependencies-modules', dialog), 'the full graph in Changes');
    const full = card('dependencies-modules', dialog);
    const testNodes = `[...${full}.querySelectorAll('svg g.node')].filter(n=>n.textContent.includes('.test.ts')).length`;
    assert.ok((await js<number>(`${full}.querySelectorAll('svg g.node').length`)) > 6, 'the full view draws more than the overview');
    assert.ok((await js<number>(testNodes)) > 0, 'with the tests');
    const testsSwitch = `${dialog}.querySelector('.dependency-tests-switch')`;
    assert.equal(await js(`${testsSwitch}.getAttribute('aria-checked')`), 'true', 'Show tests is on in Changes');
    await capture('changes-dependency-hubs');
    await js(`${testsSwitch}.click()`);
    await wait(`${testsSwitch}.getAttribute('aria-checked')==='false'&&${drawn('dependencies-modules', dialog)}&&${testNodes}===0`, 'Show tests off takes the tests out');
    await capture('changes-dependency-hubs-no-tests');
    await js(`${testsSwitch}.click()`);
    await wait(`${testsSwitch}.getAttribute('aria-checked')==='true'&&${drawn('dependencies-modules', dialog)}&&${testNodes}>0`, 'and on again brings them back');

    // ── Export: the overview graph, drawn in both themes ──
    await loadWorkbenchPage(win, `${(process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-export.html')}?code=diffs&fixture=dependencies`, {
      ready: 'document.documentElement.dataset.snapshotBuilt !== undefined',
    });
    assert.equal(await js('window.__snapshotError ?? ""'), '', 'the snapshot builds');
    const snapshot = JSON.parse(await js<string>('window.__snapshotJson')) as ExplanationSnapshot;
    const exported = snapshot.overview?.diagrams.filter((diagram) => diagram.computed) ?? [];
    assert.deepEqual(exported.map((diagram) => diagram.id), ['dependencies-modules', 'dependencies-calls']);
    for (const diagram of exported) {
      assert.match(diagram.mermaid?.svg.light ?? '', /<svg/);
      assert.match(diagram.mermaid?.svg.dark ?? '', /<svg/);
      assert.notEqual(diagram.mermaid?.svg.light, diagram.mermaid?.svg.dark, 'each theme is drawn');
      assert.ok(diagram.dependency?.nodes.length, 'the view the summary, folds and list are read from');
    }
    // The open fold is drawn too, in both themes, so it opens in the exported file (tests/explanation-export-browser.ts).
    const variants = exported[0].dependency?.variants ?? [];
    assert.deepEqual(variants.map((variant) => variant.open), [['fold:removed:deps/legacy']]);
    assert.match(variants[0].svg.light, /<svg/);
    assert.match(variants[0].svg.dark, /<svg/);
    console.log('Dependency graph checks passed.');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
