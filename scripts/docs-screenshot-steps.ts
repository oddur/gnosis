// Named step functions for documentation screenshots whose scenes need more than the simple steps in
// scripts/docs-screenshots.json: fixture mocks, shadow-DOM clicks, filled fields. A recipe names one with "scene"; it
// runs after the recipe's simple steps and before its "ready" condition. Each function drives the fixture page through
// the context only, and waits on conditions, never on time (AGENTS.md). The setups follow the browser suites named
// beside each scene, which check the same screens.
//
// Some scenes substitute fixture data that the suites keep as it is, and their recipes say so in "substitutes", which
// goes into each image's provenance: explanationBrief substitutes the showcase Brief
// (tests/fixtures/explanation-brief-showcase.ts) for the suites' fixtureBrief(), whose sentences repeat to reach a word
// count; explanationSection and d2Explanation serve the contents the explanation's hunks come from.
//
// This module must stay free of Electron imports: tests/docs-screenshots.test.ts loads it to check recipe names.

export interface SceneContext {
  /** The recipe being captured, for error messages. */
  recipe: string;
  theme: 'light' | 'dark';
  /** Runs an expression in the page and returns its value (awaited when it is a promise). */
  js<T = unknown>(expression: string): Promise<T>;
  /** Runs one simple step, written as in the recipes file ("click text:Merge", "wait .x", "key Mod+K"). */
  step(step: string): Promise<void>;
  /** Waits until a synchronous page expression is truthy; fails naming `what` after the timeout. */
  until(expression: string, what: string, timeoutMs?: number): Promise<void>;
}

export type Scene = (context: SceneContext) => Promise<void>;

const q = (value: string) => JSON.stringify(value);

/** The seven queue items of tests/fixtures/workbench.tsx have rendered (tests/workbench-ready.ts waitForWorkbenchQueue). */
async function queue(c: SceneContext) {
  await c.until(`document.querySelectorAll('.queue-item').length===7`, 'the queue to list its seven fixture PRs', 60_000);
}

/** Selects the queue row whose text includes `title` (a single click selects; it opens the briefing panel). */
async function selectRow(c: SceneContext, title: string) {
  const row = `[...document.querySelectorAll('[data-workspace-active=true] .queue-row-main, .queue-row-main')].find(b=>b.textContent.includes(${q(title)}))`;
  await c.until(row, `the queue row "${title}"`);
  await c.js(`${row}.click()`);
}

/** Clicks the visible element under `scope` whose text or aria-label is `text`, as the suites click (mousedown first). */
async function clickIn(c: SceneContext, scope: string, text: string) {
  const find = `window.__docs.all(${q(scope)}).filter(window.__docs.visible).find(e=>{const t=e.textContent.trim();return t===${q(text)}||e.getAttribute('aria-label')===${q(text)}||(t.startsWith(${q(text)})&&/^\\d+$/.test(t.slice(${q(text)}.length)))})`;
  await c.until(find, `"${text}" in ${scope}`);
  await c.js(`window.__docs.press(${find})`);
}

/** Opens a PR's overview from the queue (tests/pr-changes-browser.ts, pr-actions-browser.ts). */
async function openPr(c: SceneContext, title = 'Fix reconnect') {
  await queue(c);
  await selectRow(c, title);
  // The drawer's Open PR: byText falls back to a prefix match, which the header's Open PR by URL would win.
  await c.until("!!document.querySelector('.briefing-panel .briefing-actions button')", 'the drawer');
  await clickIn(c, '.briefing-panel .briefing-actions button', 'Open PR');
  await c.step('wait [data-workspace-active=true] .pr-overview-tabs');
}

/** Switches the PR page to one of its tabs: Conversation, Changes, Commits, Checks, Explanation, Local notes. */
async function prTab(c: SceneContext, label: string) {
  await clickIn(c, '[data-workspace-active=true] .pr-overview-tabs [role=tab]', label);
  await c.until(
    // A tab with a count reads "Checks3": the label, then digits.
    `(()=>{const t=document.querySelector('[data-workspace-active=true] .pr-overview-tabs [role=tab][data-state=active]')?.textContent.trim()??'';return t===${q(label)}||(t.startsWith(${q(label)})&&/^\\d+$/.test(t.slice(${q(label)}.length)))})()`,
    `the ${label} tab to be active`
  );
}

/** Opens a file in Changes from the file tree, which lives in a shadow root (tests/pr-changes-browser.ts). */
async function openFile(c: SceneContext, name: string, path: string) {
  await c.step('wait .changes-file-tree');
  const item = `window.__docs.all('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${q(name)})`;
  await c.until(item, `the file tree item ${name}`);
  await c.js(`${item}.click()`);
  await c.until(`!!document.querySelector('.commit-stream-row[data-file=${q(path)}] .changes-diff')`, `the diff of ${path}`, 30_000);
}

/** Opens the stack's AI explanation and goes to a section (tests/explanation-tab-browser.ts, d2-browser.ts). */
async function openExplanation(c: SceneContext, section?: number) {
  await queue(c);
  await c.until(`document.querySelector('.queue-item:has(.queue-disclosure:not(:disabled)) .queue-row-main')`, 'the stack row');
  await c.js(`document.querySelector('.queue-item:has(.queue-disclosure:not(:disabled)) .queue-row-main').click()`);
  await c.step('click text:Open AI explanation');
  await c.step('wait .explanation-reader');
  if (section !== undefined) {
    await c.until(`document.querySelector('[aria-label="Explanation section"]')`, 'the explanation section picker');
    await c.js(`window.selectOption('[aria-label="Explanation section"]', ${q(String(section))})`);
    await c.until(`document.querySelector('[aria-label="Explanation section"]')?.value===${q(String(section))}`, `explanation section ${section}`);
  }
}

/**
 * Going to an explanation section focuses the section picker, then the section or its heading. Waits for the
 * navigation to settle, then blurs the focused control, so the capture shows no focus ring.
 */
async function unfocusSectionHeading(c: SceneContext) {
  // The reader settles 'explanation-navigation' once the navigation has landed and moved focus (lib/test-settled.ts).
  // Going to the section that is already open moves no focus, so the wait is on the navigation, not on the focus.
  await c.step('wait settled:explanation-navigation');
  await c.js(`document.activeElement?.blur(); true`);
  await c.until(`document.activeElement === document.body`, 'no focused control');
}

/**
 * The explanation's files, with the contents their hunks come from: src/command-queue.ts (section 1,
 * tests/fixtures/command-queue-hunk.ts) and queue.ts (sections 2 and 3, tests/fixtures/explainer.ts). The fixture
 * serves 90 "const valueN" lines for any other file, which match neither hunk, so their diffs would end in "Couldn't
 * match this file to its diff".
 */
async function explanationFileContents(c: SceneContext) {
  await c.js(`(async()=>{
    const {COMMAND_QUEUE_BEFORE,COMMAND_QUEUE_AFTER}=await import('/tests/fixtures/command-queue-hunk.ts');
    const files=[
      [/(^|\\/)src\\/command-queue\\.ts$/,COMMAND_QUEUE_BEFORE,COMMAND_QUEUE_AFTER],
      [/(^|\\/)queue\\.ts$/,'runAll();\\n','queue.shift();\\n'],
    ];
    const find=(request)=>files.find(([path])=>path.test(request.path));
    const read=window.electronAPI.getPrChangeFile,readAfter=window.electronAPI.getPrChangeFileAfter;
    window.electronAPI.getPrChangeFile=(request,...rest)=>{const file=find(request);return file?Promise.resolve({before:{kind:'text',content:file[1]},after:{kind:'text',content:file[2]}}):read(request,...rest);};
    window.electronAPI.getPrChangeFileAfter=(request,...rest)=>{const file=find(request);return file?Promise.resolve({kind:'text',content:file[2]}):readAfter(request,...rest);};
    return true;
  })()`);
}

/** Sets a text field's value as a person typing would, so React sees the change. */
async function fill(c: SceneContext, selector: string, text: string) {
  await c.until(`document.querySelector(${q(selector)})`, selector);
  await c.js(
    `(()=>{const e=document.querySelector(${q(selector)});e.focus();const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${q(text)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`
  );
}

/** Mocks for the PR header actions; every write stays in the page (tests/pr-actions-browser.ts). */
async function prActionMocks(c: SceneContext) {
  await c.js(`(async()=>{
    const q=await window.electronAPI.workbenchQueue();
    window.actionState=url=>{const m=q.items.flatMap(i=>i.subject.members).find(m=>m.url===url);if(!m)throw Error('Unknown fixture PR');return {...m,account:'oddur',id:'PR_'+m.number,checkedAt:Date.now(),state:'OPEN',headRepo:m.repo,repository:m.repo,archived:false,canWrite:true,mergeable:'MERGEABLE',mergeState:'CLEAN',reviewDecision:'APPROVED',checkState:'SUCCESS',methods:['SQUASH','MERGE','REBASE'],defaultMethod:'SQUASH',autoMerge:null,canEnableAuto:true,canDisableAuto:true,canUpdateBranch:true,canChangeDraft:true,mergeQueue:false,inMergeQueue:false,stack:null};};
    const status=window.electronAPI.getPrStatus;
    window.electronAPI.getPrStatus=async(...args)=>{const r=await status(...args);const s=window.actionState(args[0]);return {...r,isDraft:s.isDraft,signals:{...r.signals,checkedAt:Date.now(),readiness:{...r.signals.readiness,isDraft:s.isDraft,mergeable:s.mergeable,mergeState:s.mergeState}}};};
    window.electronAPI.getPrActionState=async url=>window.actionState(url);
    window.electronAPI.conflictHeader=async()=>null;
    window.electronAPI.onConflictHeaderChanged=()=>()=>{};
    window.electronAPI.performPrAction=async()=>({status:'completed',message:'GitHub action completed.'});
    return true;
  })()`);
}

/** The PR header with every action in its row: wider than 1280, so nothing collapses into the overflow menu. */
async function prHeader(c: SceneContext) {
  await queue(c);
  await prActionMocks(c);
  await openPr(c);
  await c.until(
    `(()=>{const a=document.querySelector('[data-workspace-active=true] .pr-header-actions');const m=a?.querySelector('[data-merge-action]');return !!m&&m.getAttribute('aria-disabled')!=='true'&&a.dataset.collapse==='0'})()`,
    'the PR header actions to load, uncollapsed'
  );
}

/** Opens a Settings section (tests/repository-settings-browser.ts: Cmd/Ctrl+, then Enter on the section tab). */
async function settings(c: SceneContext, label: string) {
  await queue(c);
  await c.step('key Mod+,');
  await c.step('wait .settings-tabs');
  const tab = `[...document.querySelectorAll('.settings-sections [role=tab]')].find(t=>t.textContent.trim()===${q(label)})`;
  await c.until(tab, `the Settings section tab "${label}"`);
  await c.js(`${tab}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  await c.until(
    `document.querySelector('.settings-sections [role=tab][data-state=active]')?.textContent.trim()===${q(label)}`,
    `the Settings section "${label}" to be active`
  );
}

const settingsScene =
  (label: string): Scene =>
  (c) =>
    settings(c, label);

/** The worktree screenshot's reconnect fix (worktreeTerminal): src/transport/reconnect.ts before and after, and its test. */
const RECONNECT_BEFORE = `import type { Outbox } from './outbox';
import type { Transport } from './transport';

export async function reconnect(transport: Transport, outbox: Outbox) {
  await transport.close();
  outbox.clear();
  const next = await transport.open();
  return next;
}
`;
const RECONNECT_AFTER = `import type { Outbox } from './outbox';
import type { Transport } from './transport';

export async function reconnect(transport: Transport, outbox: Outbox) {
  await transport.close();
  const next = await transport.open();
  // Send what waited during the shutdown, in order, on the new transport.
  await outbox.flush(next);
  return next;
}
`;
const RECONNECT_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconnect } from '../src/transport/reconnect';
import { fakeOutbox, fakeTransport } from './fakes';

test('reconnects after the transport shuts down', async () => {
  const outbox = fakeOutbox(['ping', 'subscribe']);
  const next = await reconnect(fakeTransport(), outbox);
  assert.deepEqual(next.sent, ['ping', 'subscribe']);
});
`;

export const scenes: Record<string, Scene> = {
  /** A PR selected in the queue, with its briefing beside it. */
  async queueSelected(c) {
    // No settled:queue-list wait: that key is registered only when the queue is long enough to be virtual.
    await queue(c);
    await selectRow(c, 'Introduce a bounded');
  },

  /** The command palette searching for a PR number (tests/command-center-browser.ts). */
  async commandPalette(c) {
    await queue(c);
    await c.step('key Mod+K');
    await c.step('wait .global-command-dialog input[role=combobox]');
    await fill(c, '.global-command-dialog input[role=combobox]', '#150');
  },

  /** Four workspace tabs: the queue and three PRs opened in the background with Cmd/Ctrl+click; the second is active. */
  async workspaceTabs(c) {
    await queue(c);
    await c.js(
      `[...document.querySelectorAll('[data-workspace-active=true] .queue-row-main')].slice(1,4).forEach(b=>b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0,metaKey:true})))`
    );
    await c.until(`document.querySelectorAll('.workspace-tab').length===4`, 'four workspace tabs');
    await c.js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await c.step('wait [data-workspace-active=true] .pr-summary-page');
  },

  /** The Open tabs menu, over the tabs of workspaceTabs (tests/workspace-tabs-hardening-browser.ts). */
  async workspaceTabsMenu(c) {
    await scenes.workspaceTabs(c);
    // The trigger is see-through until hovered, so it is not "visible" to a click step; the suite clicks it directly.
    await c.until(`!!document.querySelector('[aria-label="Open tabs"]')`, 'the Open tabs button');
    await c.js(`document.querySelector('[aria-label="Open tabs"]').click(); true`);
  },

  async prSummary(c) {
    await openPr(c);
    await c.step('wait [data-workspace-active=true] .pr-description');
  },

  /** Changes in the split layout: `s` sets it (lib/diff-layout.ts DIFF_LAYOUT_KEYS.split). */
  async changesSplit(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await openFile(c, 'worker.ts', 'src/worker.ts');
    // Switch to split first: d keeps the top line in place after the switch, which would move a scroll made before it.
    const stream = `document.querySelector('.commit-diff-stream')`;
    const row = `document.querySelector('.commit-stream-row[data-file="src/worker.ts"]')`;
    if ((await c.js<string>(`document.querySelector('.pr-changes').dataset.diffLayout`)) !== 'split')
      await c.js(`${stream}.dispatchEvent(new KeyboardEvent('keydown',{key:'d',bubbles:true,cancelable:true,composed:true}))`);
    await c.until(`document.querySelector('.pr-changes').dataset.diffLayout==='split'`, 'the split layout');
    await c.step('wait settled:diff-stream');
    // The stream re-measures rows as they render, so scroll again on each check until src/worker.ts stays in view.
    // It is near the end of the stream, so it can only reach the top half.
    const inView = `(()=>{const s=${stream};const t=s.getBoundingClientRect();let r=${row}.getBoundingClientRect();if(r.top<t.top-1||r.top>=t.top+t.height/2){s.scrollTop+=r.top-t.top;r=${row}.getBoundingClientRect();}return r.top>=t.top-1&&r.top<t.top+t.height/2})()`;
    await c.until(inView, 'src/worker.ts in the top half of the stream');
    await c.until(`!!${row}.querySelector('diffs-container')?.shadowRoot?.querySelector('[data-code][data-deletions]')`, 'the split diff of src/worker.ts');
    await c.step('wait settled:diff-stream');
    await c.until(inView, 'src/worker.ts still in the top half of the stream');
    await c.step('wait settled:diff-stream');
  },

  async commits(c) {
    await openPr(c);
    await prTab(c, 'Commits');
  },

  /** Checks as a workflow graph (tests/pr-checks-browser.ts, workflow-graph-browser.ts). */
  async checksGraph(c) {
    await openPr(c);
    await prTab(c, 'Checks');
    await c.until(`document.querySelectorAll('.check-row').length>=6`, 'the check rows');
    await c.step('click text:Graph');
  },

  /** A failing check opened in the list, with its steps (tests/workflow-graph-browser.ts). */
  async checksFailure(c) {
    await openPr(c);
    await prTab(c, 'Checks');
    await c.until(`document.querySelectorAll('.check-row').length>=6`, 'the check rows');
    await c.js(`[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Lint')).click()`);
  },

  async localNotes(c) {
    await openPr(c);
    await prTab(c, 'Local notes');
  },

  /**
   * Review with V in the Changes file tree (tests/tree-symbols-browser.ts): store.ts open to its symbols, Imports and
   * flush marked with V, and the review on gone, its row lit.
   */
  async reviewWithV(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await c.step('wait .changes-file-tree');
    // Row names carry invisible marks (lib/tree-symbol-paths.ts).
    const row = (name: string) =>
      `window.__docs.all('[role=treeitem]').find(e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'')===${q(name)})`;
    const decoration = (name: string) => `${row(name)}?.querySelector('[data-item-section=decoration]')?.textContent.trim()`;
    const lit = (name: string) => `${row(name)}?.getAttribute('data-item-git-status')==='untracked'`;
    const line = (text: string) =>
      `(()=>{const s=document.querySelector('.commit-diff-stream').getBoundingClientRect();const l=window.__docs.all('[data-line]',document.querySelector('.commit-stream-row[data-file="src/symbols/store.ts"]')).find(e=>e.textContent.includes(${q(text)}));if(!l)return false;const b=l.getBoundingClientRect();return b.top>=s.top&&b.bottom<=s.top+s.height/2})()`;
    const press = (key: string) => c.js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:${q(key)},bubbles:true,cancelable:true}))`);
    await c.until(row('store.ts'), 'the file tree row store.ts');
    if ((await c.js<string | null>(`${row('store.ts')}.getAttribute('aria-expanded')`)) !== 'true') await c.js(`${row('store.ts')}.querySelector('[data-item-section=icon]').click()`);
    await c.until(row('Imports'), 'the Imports row of store.ts');
    await c.js(`${row('Imports')}.querySelector('[data-item-section=content]').click()`);
    await c.until(lit('Imports'), 'Imports lit');
    await c.until(line("import { b } from 'b';"), 'the import on screen');
    await press('v');
    await c.until(`${lit('flush')}&&${decoration('Imports')}==='✓'`, 'Imports marked, flush lit');
    await c.until(line('flush()'), 'flush on screen');
    await press('v');
    await c.until(`${lit('gone')}&&${decoration('flush')}==='✓'`, 'flush marked, gone lit');
    await c.js(`document.activeElement?.blur()`);
  },

  /** A draft inline comment on a changed line (tests/pr-changes-browser.ts, comments-composer capture). */
  async inlineComment(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await openFile(c, 'worker.ts', 'src/worker.ts');
    const line = `window.__docs.all('[data-column-number]',document.querySelector('.commit-stream-row[data-file="src/worker.ts"]')).find(e=>e.getAttribute('data-column-number')==='36'&&e.getAttribute('data-line-type')==='change-addition')`;
    await c.until(line, 'line 36 of src/worker.ts');
    await c.js(`${line}.click()`);
    await c.step('wait .changes-comment-composer textarea');
    await fill(c, '.changes-comment-composer textarea', 'Keep the cancellation boundary explicit: a late acknowledgement should not resurrect a cancelled command.');
    await c.js(`document.querySelector('.changes-comment-composer').scrollIntoView({block:'center'})`);
  },

  /** Review threads in an explanation section, with Reply and Resolve (tests/review-threads-browser.ts). */
  async reviewThreads(c) {
    await openExplanation(c, 1);
    await c.until(`document.querySelectorAll('.github-thread').length===5`, 'the five fixture threads');
    await c.step('click text:View 2 threads below diff');
    await c.js(`document.querySelector('.github-discussion-toolbar')?.scrollIntoView({block:'center'})`);
  },

  async prHeader(c) {
    await prHeader(c);
  },

  /** The merge confirmation: Cmd/Ctrl+Shift+M (components/PrActions.tsx). */
  async mergeConfirm(c) {
    await prHeader(c);
    await c.js(`document.activeElement?.blur()`);
    await c.step('key Mod+Shift+M');
  },

  /** The Update menu: Cmd/Ctrl+Shift+U. */
  async updateMenu(c) {
    await prHeader(c);
    await c.js(`document.activeElement?.blur()`);
    await c.step('key Mod+Shift+U');
  },

  /** Review PR, to approve, comment or request changes: Cmd/Ctrl+Shift+V. */
  async submitReview(c) {
    await prHeader(c);
    await c.js(`document.activeElement?.blur()`);
    await c.step('key Mod+Shift+V');
  },

  async explanationSection(c) {
    await queue(c);
    await explanationFileContents(c);
    await openExplanation(c, 1);
    await unfocusSectionHeading(c);
  },

  /**
   * The Brief, section 0 of an explanation with a saved Brief and a "Can't tell" item (tests/explanation-tab-browser.ts).
   * It substitutes the showcase Brief (tests/fixtures/explanation-brief-showcase.ts) for the suites' fixtureBrief(),
   * whose sentences repeat to reach a word count.
   */
  async explanationBrief(c) {
    await queue(c);
    await c.js(`(async()=>{
      const {showcaseBrief}=await import('/tests/fixtures/explanation-brief-showcase.ts');
      const load=window.electronAPI.loadReview;
      window.electronAPI.loadReview=async(...args)=>{const review=await load(...args);return review?.brief?{...review,brief:showcaseBrief()}:review;};
      return true;
    })()`);
    await openExplanation(c, 0);
    await unfocusSectionHeading(c);
  },

  /** Triage from the Overview's "Triage · N" button, with its list beside the card (tests/triage-browser.ts). */
  async triage(c) {
    await c.until(`!!document.querySelector('[data-workspace-active=true] [data-triage-start]')`, 'the Overview Triage button', 60_000);
    await c.js(`document.querySelector('[data-workspace-active=true] [data-triage-start]').click(); true`);
    await c.until(`!!document.querySelector('[data-workspace-active=true] [data-guided-session] [data-triage-card] [data-session-step]')`, 'the Triage card');
  },

  /** Focused sections: a slice with labelled gaps (tests/explanation-parity-browser.ts, section 4). */
  async focusedSection(c) {
    await openExplanation(c, 4);
  },

  /** "Code outside the explanation", listed at the end of a focused explanation. */
  async outsideCode(c) {
    await openExplanation(c, 4);
    await c.step('click .explanation-outside-code summary');
    await c.step('wait .explanation-outside-code li li button');
    await c.step('scroll .explanation-outside-code');
  },

  /** A D2 diagram in an explanation section; the fixture review gets one of the D2 gallery's examples (tests/d2-browser.ts). */
  async d2Explanation(c) {
    await queue(c);
    await c.js(`(async()=>{
      const {D2_EXAMPLES}=await import('/tests/fixtures/d2-examples.ts');
      const load=window.electronAPI.loadReview;
      window.electronAPI.loadReview=async(...args)=>{const review=await load(...args);const diagram=structuredClone(D2_EXAMPLES[0].diagram);const h=review.slides[0].diffHunks[0];diagram.steps[0].evidence={filePath:h.filePath,startLine:parseInt(h.hunkHeader.split('+')[1])};return {...review,slides:[{...review.slides[0],title:'Architecture with annotations',d2Diagram:diagram,mermaidDiagram:null}]};};
      return true;
    })()`);
    await explanationFileContents(c);
    await openExplanation(c, 1);
    await unfocusSectionHeading(c);
  },

  /** The section chat beside an explanation: `c` opens it (tests/chat-browser.ts, integrated-topic capture). */
  async sectionChat(c) {
    await queue(c);
    await c.js(
      `window.electronAPI.sendSlideChat=async()=>'The queue bounds work **before** it reaches the worker: \`enqueue\` waits for capacity, so a slow worker slows producers instead of growing memory.\\n\\n- Cancellation releases the slot it held.\\n- Retries go back through the same bound.';true`
    );
    await openExplanation(c, 1);
    await c.js(`document.activeElement?.blur()`);
    await c.step('key c');
    await c.step('wait .chat-sheet textarea');
    await fill(c, '.chat-sheet textarea', 'Why does the queue need a bound?');
    await c.step('click text:Send question');
  },

  /** File chat in Changes: "Ask about this" on a file header (tests/chat-browser.ts, integrated-file capture). */
  async fileChat(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await c.step('wait .commit-stream-row');
    await clickIn(c, '.changes-file-header button', 'Ask about this');
    await c.until(`document.activeElement?.id==='changes-question'`, 'the file question field');
    await fill(c, '#changes-question', 'What happens to a command that is cancelled while it waits?');
    await c.step('click text:Send question');
  },

  /** The conflicts view for PR #120, with a session the page mocks (tests/conflict-resolution-browser.ts). */
  async conflicts(c) {
    await queue(c);
    await c.js(`(()=>{
      const original='export function retryDelay(attempt: number) {\\n<<<<<<< feature/retry\\n  return Math.min(attempt * 200, 5000);\\n||||||| ancestor\\n  return attempt * 200;\\n=======\\n  return Math.max(100, attempt * 200);\\n>>>>>>> main\\n}\\n<<<<<<< feature/retry\\nexport const retries = 5;\\n=======\\nexport const retries = 3;\\n>>>>>>> main\\n';
      window.conflictFixture={id:'a'.repeat(64),account:'oddur',url:'https://github.com/klang/engine/pull/120',title:'Bound retry delays',headRepo:'klang/engine',baseRepo:'klang/engine',headBranch:'feature/retry',baseBranch:'main',headSha:'a'.repeat(40),baseSha:'b'.repeat(40),tree:'c'.repeat(40),version:1,status:'editing',files:[{path:'src/retry.ts',mode:'100644',base:'export function retryDelay(attempt: number) {\\n  return attempt * 200;\\n}\\nexport const retries = 4;\\n',ours:'export function retryDelay(attempt: number) {\\n  return Math.min(attempt * 200, 5000);\\n}\\nexport const retries = 5;\\n',theirs:'export function retryDelay(attempt: number) {\\n  return Math.max(100, attempt * 200);\\n}\\nexport const retries = 3;\\n',original,result:original,resolved:false,source:'manual'}]};
      window.electronAPI.conflictTypeCheck=async()=>null;
      window.electronAPI.cancelConflictTypeCheck=async()=>{};
      window.electronAPI.onConflictTypeCheckChanged=()=>()=>{};
      window.electronAPI.conflictResolution=async req=>{const s=window.conflictFixture;if(req.kind==='open')return {session:structuredClone(s)};if(req.kind==='preview')return {session:structuredClone(s),preview:{token:'reviewed',patch:'',validation:'',files:[]}};return {session:structuredClone(s)};};
      window.dispatchEvent(new CustomEvent('gnosis-resolve-conflicts',{detail:window.conflictFixture.url}));
      return true;
    })()`);
    await c.step('wait .conflict-block[data-state=open]');
    // The first open per account shows a short guide to Merged, Check and Decide; the docs show the view itself.
    await c.js(`(()=>{const b=[...document.querySelectorAll('[data-conflict-guide] button')].find(b=>b.textContent.trim()==='Got it');if(b){b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));b.click()}return true})()`);
    await c.step('wait gone:[data-conflict-guide]');
  },

  /** The stack's merge plan and details (tests/stack-merge-details-browser.ts), with read-only mocks. */
  async stackMergePlan(c) {
    await queue(c);
    await c.js(`(async()=>{
      const stack=(await window.electronAPI.workbenchQueue()).items.find(i=>i.subject.kind==='stack');
      const read=window.electronAPI.getQueueSignals;
      window.electronAPI.getQueueSignals=async requests=>(await read(requests)).map(value=>{const n=Number(value.url.split('/').pop());return {...value,readiness:n===121?undefined:{...value.readiness,isDraft:n===122,mergeable:n===120?'CONFLICTING':'MERGEABLE',mergeState:n===120?'DIRTY':'CLEAN',reviewDecision:'APPROVED',behindBy:n===122?5:0}};});
      window.electronAPI.getPrActionState=async url=>{const m=stack.subject.members.find(m=>m.url===url);return {...m,account:'oddur',state:'OPEN',isDraft:true,canChangeDraft:true,canWrite:true,archived:false,methods:['SQUASH'],defaultMethod:'SQUASH',mergeable:'MERGEABLE',mergeState:'CLEAN',stack:null};};
      window.electronAPI.getPrActionStates=async(urls,force)=>Promise.all(urls.map(url=>window.electronAPI.getPrActionState(url,force).then(state=>({state}),error=>({error:error.message}))));
      window.electronAPI.performPrAction=async()=>({message:'Ready for review',status:'completed'});
      const {publishQueueSignals}=await import('/lib/use-queue-signals.ts');
      publishQueueSignals('oddur',await window.electronAPI.getQueueSignals(stack.subject.members.map(({url,headSha})=>({url,headSha}))));
      return true;
    })()`);
    await c.js(
      `document.querySelector('.queue-disclosure').closest('.queue-item').querySelector('.queue-row-main').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`
    );
    await c.until(`document.querySelectorAll('.stack-member-disclosure').length===3`, 'the three stack members');
    await c.step('scroll .stack-merge-plan');
  },

  /** In-diff breadcrumbs: the symbols a hunk sits in (tests/breadcrumb-nav-browser.ts, deep.ts). */
  async breadcrumbs(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await openFile(c, 'deep.ts', 'src/nav/deep.ts');
  },

  /** A moved function, noted where it landed (tests/moved-symbols-browser.ts). */
  async movedSymbols(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await openFile(c, 'queue.ts', 'src/moves/queue.ts');
  },

  /** Quiet changes: a hunk whose formatting-only lines are collapsed into a bar (tests/noise-filter-browser.ts). */
  async quietChanges(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await openFile(c, 'mixed.ts', 'src/noise/mixed.ts');
  },

  /** The Diff appearance popover with the quiet-changes toggles. */
  async diffAppearance(c) {
    await openPr(c);
    await prTab(c, 'Changes');
    await openFile(c, 'mixed.ts', 'src/noise/mixed.ts');
    await c.step('click text:Diff appearance');
  },

  /** A "Checks failed" notification with its first-time introduction (tests/notifications-browser.ts). */
  async notificationToast(c) {
    await queue(c);
    await c.js(
      `window.dispatchEvent(new CustomEvent('fixture-notification',{detail:{type:'show',delivery:{kind:'checks-failed',title:'Checks failed',body:'Introduce a bounded command queue',subtitle:'klang/engine #120',url:'https://github.com/klang/engine/pull/120',target:{kind:'pr',pr:{host:'github.com',owner:'klang',repo:'engine',number:120},tab:'checks'},keys:['checks-failed|docs'],types:['checks-failed'],introduce:true}}}))`
    );
  },

  /** The keyboard shortcut overlay. `?` is handled by the explanation reader (src/pages/ReviewPage.tsx). */
  async shortcutOverlay(c) {
    await openExplanation(c, 1);
    await c.js(`document.activeElement?.blur()`);
    await c.js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'?',shiftKey:true,bubbles:true}))`);
  },

  /**
   * A PR open in its worktree, with the terminal drawer showing a test run (tests/sidebar-browser.ts phase 3,
   * tests/open-in-worktree-browser.ts). The local-work fixture checks out PR #150's branch in engine-wt/fix-0; its
   * sidebar row opens the PR on its Worktree tab. The fixture's worktree changes are filler (`const valueN` lines), so
   * this scene answers fix-0's changes and file reads with a small reconnect fix and its test, without changing the
   * shared fixture. The fixture has no shells, so the terminal calls answer with one terminal whose saved output is a
   * synthetic `npm test` run: the drawer draws it as it draws a shell's replay.
   */
  async worktreeTerminal(c) {
    await queue(c);
    await c.js(`(()=>{
      const api=window.electronAPI;
      const fix0=(path)=>/\\/fix-0(#worktree)?$/.test(path??'');
      const before=${q(RECONNECT_BEFORE)},after=${q(RECONNECT_AFTER)},test=${q(RECONNECT_TEST)};
      const lines=(text)=>text.replace(/\\n$/,'').split('\\n');
      const reconnect={path:'src/transport/reconnect.ts',status:'modified',additions:2,deletions:1,changeId:'docs-reconnect',blobSha:'1'.repeat(40),
        patch:'@@ -4,6 +4,7 @@\\n export async function reconnect(transport: Transport, outbox: Outbox) {\\n   await transport.close();\\n-  outbox.clear();\\n   const next = await transport.open();\\n+  // Send what waited during the shutdown, in order, on the new transport.\\n+  await outbox.flush(next);\\n   return next;\\n }'};
      const added={path:'test/reconnect.test.ts',status:'added',additions:lines(test).length,deletions:0,changeId:'docs-reconnect-test',blobSha:'2'.repeat(40),
        patch:'@@ -0,0 +1,'+lines(test).length+' @@\\n'+lines(test).map(l=>'+'+l).join('\\n')};
      const changes=api.getLocalWorkChanges,read=api.getPrChangeFile,readAfter=api.getPrChangeFileAfter;
      api.getLocalWorkChanges=async(request,...rest)=>{
        const result=await changes(request,...rest);
        if(!fix0(request.path))return result;
        const files=request.scope==='branch'?[reconnect,added]:[reconnect];
        return {...result,files,metadata:{...result.metadata,changedFileCount:files.length},local:{...result.local,totalFiles:files.length}};
      };
      const contents=(request)=>!request.url?.startsWith('local:')||!fix0(request.url)?undefined
        :request.path===reconnect.path?{before:{kind:'text',content:before},after:{kind:'text',content:after}}
        :request.path===added.path?{before:{kind:'absent'},after:{kind:'text',content:test}}:undefined;
      api.getPrChangeFile=(request,...rest)=>{const file=contents(request);return file?Promise.resolve(file):read(request,...rest);};
      api.getPrChangeFileAfter=(request,...rest)=>{const file=contents(request);return file?Promise.resolve(file.after):readAfter(request,...rest);};
      return true;
    })()`);
    const row = `document.querySelector('[data-local-worktree$="/fix-0"]')`;
    await c.until(row, 'the fix-0 worktree in Local work');
    await c.js(`${row}.click()`);
    await c.until(
      `document.querySelector('.pr-overview-tabs [aria-selected=true]')?.hasAttribute('data-pr-worktree-tab') && !!document.querySelector('.pr-local-scope .changes-file-header, .pr-local-scope [data-viewed-next]')`,
      'the PR on its Worktree tab',
      30_000
    );
    await c.until(
      `!!document.querySelector('.pr-local-scope .commit-stream-row[data-file="src/transport/reconnect.ts"] .changes-diff')`,
      'the reconnect fix in the worktree'
    );
    // Short enough that the command stays in view in the drawer's default height.
    const output = [
      '\x1b[1mfix-0\x1b[0m $ npm test',
      '\x1b[32m✔\x1b[0m reconnects after the transport shuts down \x1b[2m(14ms)\x1b[0m',
      '\x1b[32m✔\x1b[0m drops queued commands when the socket closes \x1b[2m(3ms)\x1b[0m',
      '\x1b[32m✔\x1b[0m backs off between reconnect attempts \x1b[2m(41ms)\x1b[0m',
      '\x1b[32m✔\x1b[0m keeps the session id across a reconnect \x1b[2m(6ms)\x1b[0m',
      '\x1b[34mℹ\x1b[0m pass 4',
      '\x1b[34mℹ\x1b[0m fail 0',
      '\x1b[1mfix-0\x1b[0m $ ',
    ].join('\r\n');
    await c.js(`(()=>{
      const output=${q(output)};
      const terminal={id:'docs-terminal-1',title:'Terminal 1'};
      window.electronAPI.listTerminals=()=>Promise.resolve([terminal]);
      window.electronAPI.openTerminal=()=>Promise.resolve(terminal);
      window.electronAPI.attachTerminal=()=>Promise.resolve({data:output,end:output.length,replay:true,exited:false});
      return true;
    })()`);
    await c.js(`document.querySelector('.pr-worktree-tab [data-terminal-toggle]').click()`);
    await c.until(`!!document.querySelector('.pr-worktree-tab [data-terminal-id][data-attached]')`, 'the terminal drawer');
    await c.until(
      `(document.querySelector('.pr-worktree-tab [data-terminal-id]')?.gnosisTerminalText?.()??'').includes('fail 0')`,
      'the test run in the terminal'
    );
    await c.js(`document.activeElement?.blur(); true`);
  },

  settingsQueue: settingsScene('Queue & briefings'),
  settingsRepositories: settingsScene('Repositories'),
  settingsReview: settingsScene('Review'),
  settingsAppearance: settingsScene('Appearance'),
  settingsNotifications: settingsScene('Notifications'),
  settingsIntegrations: settingsScene('Integrations'),
  settingsUpdates: settingsScene('Updates'),
  settingsDiagnostics: settingsScene('Diagnostics'),
};

export const sceneNames = Object.keys(scenes);
