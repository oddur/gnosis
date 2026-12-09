import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SelectedLineRange } from '@pierre/diffs';
import { SuggestionBatchBar } from '../../components/SuggestionApply';
import { useQuickEdit } from '../../components/QuickEdit';
import { CommandCenter, useCommandCenter } from '../../lib/command-center';
import { diffThemeName } from '../../lib/diff-worker-pool';
import type { PrActionState } from '../../lib/pr-actions';
import type { PrFileContents } from '../../lib/pr-changes';
import type { Preferences } from '../../lib/types';
import { commitMessage, SUGGESTION_HEAD_MOVED, type SuggestionCommitPreview, type SuggestionCommitRequest, type SuggestionCommitWrite } from '../../lib/suggestion-commit';
import {
  carryEdit,
  editDiff,
  preserveFormat,
  openedEdit,
  type StagedEdit,
  type StagedEditDiscardRequest,
  type StagedEditListRequest,
  type StagedEditOpenRequest,
  type StagedEditSaveRequest,
} from '../../lib/staged-edits';
import '../../src/globals.css';
import { applyFixtureTheme } from './fixture-theme';

/**
 * Quick edits (#405, phase 6), synthetic, with main mocked: three text files of a PR you can commit to, a deleted file
 * and a file in Git LFS, each with Edit file and (after a selection) Edit here, and the shared batch bar. Main's side
 * is an in-memory copy of src/staged-edit-store.ts's rules (lib/staged-edits.ts). tests/quick-edits-browser.ts drives
 * it. `window.moveHead()` moves the PR to a new head where src/worker.ts changed; `window.scenario='moved'` makes the
 * commit fail as if the branch moved.
 */
const PR = 'https://github.com/acme/queue/pull/12';
const HEAD = '1234567'.padEnd(40, '0');
const NEW = '89abcde'.padEnd(40, '0');
const at: Record<string, Record<string, string>> = {
  [HEAD]: {
    'src/queue.ts': 'export function drain(queue: Queue) {\r\n  const pending = queue.take();\r\n  for (const task of pending) run(task);\r\n}\r\n',
    'src/worker.ts': 'export const LIMIT = 4;\nexport function start() {\n  return spawn(LIMIT);\n}\n',
    'README.md': '# Queue\n\nDrains tasks in order.\n',
  },
};
at[NEW] = { ...at[HEAD], 'src/worker.ts': 'export const LIMIT = 8;\nexport function start() {\n  return spawn(LIMIT);\n}\n' };

const fixture = {
  head: HEAD,
  edits: [] as StagedEdit[],
  commits: [] as SuggestionCommitWrite[],
  opens: [] as StagedEditOpenRequest[],
  scenario: '',
  palette: undefined as (() => void) | undefined,
};
Object.assign(window, { fixture });

const state = (): PrActionState => ({
  url: PR,
  number: 12,
  title: 'Drain in order',
  headBranch: 'feature/drain',
  headSha: fixture.head,
  baseSha: 'c'.repeat(40),
  baseBranch: 'main',
  state: 'OPEN',
  isDraft: false,
  id: 'PR_12',
  account: 'author',
  checkedAt: 0,
  headRepo: 'acme/queue',
  repository: 'acme/queue',
  archived: false,
  canWrite: true,
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  methods: ['SQUASH'],
  defaultMethod: 'SQUASH',
  autoMerge: null,
  canEnableAuto: false,
  canDisableAuto: false,
  canUpdateBranch: true,
  canChangeDraft: true,
  mergeQueue: false,
  inMergeQueue: false,
  stack: null,
  canPushToHead: true,
});
const reply = <T,>(make: () => T) =>
  new Promise<T>((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(make());
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    }, 10);
  });
const carry = (head: string) => {
  fixture.edits = fixture.edits.map((edit) => carryEdit(edit, head, at[head][edit.path]));
  return fixture.edits;
};

Object.assign(window, {
  electronAPI: {
    // The fixture platform (tests/fixtures/workbench.tsx), so keys and labels do not follow the runner.
    platform: 'darwin',
    openExternal: async () => {},
    getGitHubProfile: () => Promise.resolve(null),
    getAuthState: () => Promise.resolve({ authenticated: true, login: 'author', scopes: ['repo', 'read:org', 'workflow'], tokenKind: 'oauth' }),
    getPrActionState: () => Promise.resolve(state()),
    // Read by shared preference consumers the dialog and editor load (lib/startup-preferences.ts and others).
    loadPreferences: () => Promise.resolve({ codeTheme: 'github-dark', theme: 'light', diffLayout: 'unified' } as unknown as Preferences),
    savePreferences: () => Promise.resolve(),
    onPreferencesChanged: () => () => {},
    commandSearch: () => Promise.resolve({ account: 'author', hits: [], total: 0, ignoreBots: true, warnings: [] }),
    openStagedEdit: (req: StagedEditOpenRequest) => {
      fixture.opens.push(req);
      return reply(() => {
        if (req.headSha !== fixture.head) throw new Error('This PR has new commits. Refresh Changes, then edit the latest version.');
        const base = at[fixture.head][req.path];
        return openedEdit(carry(fixture.head).find((edit) => edit.path === req.path), fixture.head, base);
      });
    },
    saveStagedEdit: (req: StagedEditSaveRequest) =>
      reply(() => {
        const base = at[req.headSha][req.path];
        const text = preserveFormat(base, req.text);
        fixture.edits = fixture.edits.filter((edit) => edit.path !== req.path);
        if (text !== base) fixture.edits.push({ path: req.path, headSha: req.headSha, base, text, savedAt: Date.now() });
        return fixture.edits;
      }),
    stagedEdits: (req: StagedEditListRequest) => reply(() => (req.headSha === fixture.head ? carry(fixture.head) : fixture.edits)),
    discardStagedEdits: (req: StagedEditDiscardRequest) =>
      reply(() => {
        fixture.edits = req.paths ? fixture.edits.filter((edit) => !req.paths?.includes(edit.path)) : [];
        return fixture.edits;
      }),
    previewSuggestionCommit: (req: SuggestionCommitRequest) =>
      reply((): SuggestionCommitPreview => {
        const files = (req.edits ?? []).map((path) => {
          const edit = fixture.edits.find((e) => e.path === path);
          if (!edit || edit.stale) throw new Error(`${path}: The file changed. Re-apply your edit.`);
          return { path, suggestions: [], edit: editDiff(edit.base, edit.text) };
        });
        return {
          prUrl: req.prUrl,
          headSha: fixture.head,
          headBranch: 'feature/drain',
          headRepo: 'acme/queue',
          repository: 'acme/queue',
          files,
          message: commitMessage([], req.edits ?? []),
          workflowFiles: [],
          needsWorkflow: false,
          digest: 'f'.repeat(64),
        };
      }),
    commitSuggestions: (req: SuggestionCommitWrite) => {
      fixture.commits.push(req);
      return reply(() => {
        if (fixture.scenario === 'moved') throw new Error(`Error invoking remote method 'suggestion-commit': Error: ${SUGGESTION_HEAD_MOVED}`);
        fixture.edits = fixture.edits.filter((edit) => !req.edits?.includes(edit.path));
        return { oid: 'abc1234'.padEnd(40, '0'), url: '', resolved: [], unresolved: [], edits: req.edits };
      });
    },
  },
});

const contents = (path: string): PrFileContents => ({
  before: { kind: 'text', content: '' },
  after: { kind: 'text', content: at[HEAD][path] ?? '' },
});
const lfs: PrFileContents = {
  lfs: true,
  before: { kind: 'absent' },
  after: { kind: 'lfs', pointer: { oid: '1'.repeat(64), size: 12 } },
};
const theme = diffThemeName(undefined);

function FileCard({ id, path, head, status = 'modified', file }: { id: string; path: string; head: string; status?: string; file?: PrFileContents }) {
  const [range, setRange] = useState<SelectedLineRange | null>(null);
  const quick = useQuickEdit({
    prUrl: PR,
    headSha: head,
    path,
    status,
    contents: file ?? contents(path),
    range,
    theme,
    enabled: true,
    commandKey: id,
    active: !!range,
  });
  return (
    <section id={id} aria-label={path} style={{ border: '1px solid var(--border)', borderRadius: 6 }}>
      <header style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px' }}>
        <code style={{ marginRight: 'auto' }}>{path}</code>
        <button type="button" data-select-new={3} onClick={() => setRange({ start: 3, end: 3, side: 'additions' })}>
          Select new line 3
        </button>
        <button type="button" data-select-old onClick={() => setRange({ start: 2, end: 2, side: 'deletions' })}>
          Select old line 2
        </button>
        {quick.actions}
      </header>
      {quick.pane}
    </section>
  );
}

function Palette() {
  const center = useCommandCenter();
  fixture.palette = center?.open;
  return null;
}

function Fixture() {
  const [head, setHead] = useState(HEAD);
  Object.assign(window, {
    moveHead: () => {
      fixture.head = NEW;
      setHead(NEW);
    },
  });
  return (
    <CommandCenter navigate={() => Promise.resolve()} commands={[]}>
      <Palette />
      <main style={{ maxWidth: 900, margin: '0 auto', padding: 16, display: 'grid', gap: 16 }}>
        <div id="bar">
          <SuggestionBatchBar urls={[PR]} heads={{ [PR]: head }} />
        </div>
        <FileCard head={head} id="queue" path="src/queue.ts" />
        <FileCard head={head} id="worker" path="src/worker.ts" />
        <FileCard head={head} id="readme" path="README.md" />
        <FileCard head={head} id="deleted" path="src/old.ts" status="deleted" />
        <FileCard head={head} id="lfs" path="assets/logo.psd" file={lfs} />
      </main>
    </CommandCenter>
  );
}
const container = document.getElementById('root');
applyFixtureTheme();
if (container) createRoot(container).render(<Fixture />);
