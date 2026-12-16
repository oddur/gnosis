import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/globals.css';
import { applyTheme } from '../../lib/theme';
import { applyFixtureTheme } from './fixture-theme';
import { QUEUE_DEFINITIONS, exportFixtureReview, exportFixtureSymbols, exportParityDefinitions, exportParityFixtureReview, exportSchemaReport } from './explanation-export';
import { buildExplanationSnapshot } from '../../lib/explanation-snapshot-build';
import { appSnapshotRenderers } from '../../lib/explanation-snapshot-render';
import { ExplanationExportDialog } from '../../components/ExplanationExportDialog';
import { ShareLinkDialog } from '../../components/ShareLinkDialog';
import { SharedLinksSettings } from '../../components/SharedLinksSettings';
import { GITHUB_DEVICE_PAGE } from '../../lib/share-client';
import type { ExplanationSnapshot, SnapshotCode } from '../../lib/explanation-snapshot';
import { overviewDependencyDiagrams } from '../../lib/dependency-graph';
import { dependencyGraphFixture, hubGraphFixture } from './dependency-graph';
import { fixtureBrief } from './explanation-brief';

/**
 * Export as HTML on synthetic data (tests/explanation-export-browser.ts): builds the fixture explanation's snapshot
 * with the app's own renderers (Mermaid in both themes, Pierre's highlighting) and the fixture's symbol links, as the
 * Explanation tab's menu does, and
 * leaves its JSON on `window.__snapshotJson`. `?code=none` builds it without code; `?dialog` shows the export dialog,
 * whose Export records what it would send on `window.__saves` (and reports a save to `window.__savePath` when set);
 * `?fixture=parity` builds the explanation whose sections show what the tab shows beside the code: file outlines and
 * the Symbols line, focused sections' gaps (#563), and a migration's schema view, read as the tab reads it.
 * `?fixture=dependencies` adds the overview's dependency graph (tests/fixtures/dependency-graph.ts), built from the code;
 * `?fixture=dependency-hubs` the hub fixture's, with its notes (test files left out, hub imports).
 * `?fixture=brief` adds a Brief (lib/explanation-brief.ts): section 0 of the export is the Brief.
 * `?share` shows the Share link dialog (components/ShareLinkDialog.tsx) on a fake gnosis.to that records what it is
 * asked on `window.__share`: signed out until a check calls `window.__shareApprove()` (`&signed-in` starts signed in).
 * Sign in with GitHub waits as the browser sign-in does: `window.__shareReturn()` is the browser coming back,
 * `window.__shareTimeout()` its 10 minutes running out, and Cancel or Use a code instead end it as main does.
 * `&code-only` answers that browser sign-in isn't available, so Sign in with GitHub goes straight to the code.
 * `&public` makes the repository public; `&comment-fail` makes posting the link as a PR comment fail until
 * `window.__commentFix()`. `&plaintext` reports the sign-in as kept without keychain encryption, as an unsigned build
 * does. `&hold` keeps Create link waiting until `window.__shareRelease()`; `window.__shareBump()` gives the dialog a new
 * `version`, as a changed explanation does.
 * `&attach` makes the explanation one PR at a full commit, so the dialog offers Attach to PR; the fake GitHub records
 * each attach on `window.__share.attaches`. `&attach-moved` answers the first attach that the PR moved, and
 * `&attach-404` that the account has no artifacts preview, and `&attach-hold` holds the answer until
 * `window.__attachRelease()`. `&attached` says an artifact was attached before.
 * `?shared-links` shows Settings › Shared links (components/SharedLinksSettings.tsx) with two links, one whose key is
 * not on this device, and one posted in a PR comment; Delete records on `window.__shareDeleted` and its options on
 * `window.__shareDeleteOptions`.
 * `&cant-tell` adds "Can't tell" items (lib/explanation-cant-tell.ts): research timed out and left an open question, and
 * the grounding check removed claims from section 2 (named in the verification note, not an item). `&cant-tell=removals`
 * keeps the removals and the open question with research finished: no item at all.
 */
applyTheme('system');
applyFixtureTheme();
const params = new URLSearchParams(location.search);
const parity = params.get('fixture') === 'parity';
const brief = params.get('fixture') === 'brief';
const fixtureReview = parity ? exportParityFixtureReview() : brief ? { ...exportFixtureReview(), brief: fixtureBrief() } : exportFixtureReview();
// `&attach`: one PR (the stack's second) at a full commit, as Attach to PR needs (a stack is never attached).
const review = params.has('attach')
  ? {
      ...fixtureReview,
      headSha: '4f2c9e1a7b3d5f604f2c9e1a7b3d5f604f2c9e1a',
      snapshot: fixtureReview.snapshot && { ...fixtureReview.snapshot, subject: { ...fixtureReview.snapshot.subject, kind: 'pr' as const, members: fixtureReview.snapshot.subject.members.slice(-1) } },
    }
  : fixtureReview;
if (params.has('cant-tell')) {
  const finished = params.get('cant-tell') === 'removals';
  review.openPoints = ['Does any caller rely on the old queue limit?'];
  review.verification = {
    context: { definitions: true },
    grounding: { checked: 3, grounded: 2, rewritten: 0, removed: 2, ungrounded: 2 },
    research: true,
    researchRun: finished
      ? { topics: 2, planned: 2, lookups: 3, kept: 2, dropped: 0, downgraded: 0 }
      : { topics: 0, planned: 2, lookups: 0, kept: 0, dropped: 0, downgraded: 0, skipped: 'timeout' },
  };
  review.slides[1].groundingRemoved = 2;
}
const build = (code: SnapshotCode) =>
  buildExplanationSnapshot(
    review,
    // The tab's symbol links for the fixture, and the queue file's definitions as tree-sitter reads them: this page has
    // no file reads (lib/explanation-snapshot-render.ts reads through the app's cache), and no schema service.
    { code, gnosisVersion: 'fixture', now: new Date('2026-11-20T12:00:00Z'), symbols: exportFixtureSymbols() },
    {
      ...appSnapshotRenderers(),
      definitions: (file) =>
        Promise.resolve(parity ? exportParityDefinitions(file.path) : file.path.endsWith('src/command-queue.ts') ? { after: QUEUE_DEFINITIONS } : undefined),
      schema: () => (parity ? Promise.resolve(exportSchemaReport()) : Promise.reject(new Error('No schema service in this page.'))),
      // The overview's own view, as the tab shows it (lib/dependency-graph-cache.ts exportDependencyDiagrams).
      dependencies: () =>
        Promise.resolve(
          params.get('fixture') === 'dependencies'
            ? overviewDependencyDiagrams(dependencyGraphFixture('', { legacy: true }))
            : params.get('fixture') === 'dependency-hubs'
              ? overviewDependencyDiagrams(hubGraphFixture())
              : []
        ),
    }
  );
const state = window as unknown as { __snapshotJson?: string; __snapshotError?: string; __saves?: { args: number; passphrase?: string }[]; __savePath?: string };
build(params.get('code') === 'none' ? 'none' : 'diffs').then(
  (snapshot: ExplanationSnapshot) => {
    state.__snapshotJson = JSON.stringify(snapshot);
    document.documentElement.dataset.snapshotBuilt = '';
  },
  (error: unknown) => {
    state.__snapshotError = String(error);
    document.documentElement.dataset.snapshotBuilt = 'error';
  }
);
const root = document.getElementById('root');
let commentFails = params.has('comment-fail');
(window as unknown as { __commentFix: () => void }).__commentFix = () => {
  commentFails = false;
};
const share: {
  signedIn: boolean;
  opened: string[];
  created: { options: unknown; repos: string[]; title: string }[];
  signOuts: number;
  webStarts: number;
  cancelled: string[];
  comments: { linkId: string; prUrl: string }[];
  attaches: { linkId: string; prUrl: string; head: string | undefined; options: unknown }[];
  attachesAnswered: number;
} = {
  signedIn: params.has('signed-in'),
  opened: [],
  created: [],
  signOuts: 0,
  webStarts: 0,
  cancelled: [],
  comments: [],
  attaches: [],
  attachesAnswered: 0,
};
let attachRelease: (() => void) | undefined;
(window as unknown as { __attachRelease: () => void }).__attachRelease = () => attachRelease?.();
/** The browser sign-in waiting, as main keeps it: ended by the return, the timeout or a cancel. */
const webFlows = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
const fixtureWindow = window as unknown as { __shareReturn: () => void; __shareTimeout: () => void };
fixtureWindow.__shareReturn = () => {
  for (const [id, flow] of webFlows) {
    webFlows.delete(id);
    share.signedIn = true;
    flow.resolve();
  }
};
fixtureWindow.__shareTimeout = () => {
  for (const [id, flow] of webFlows) {
    webFlows.delete(id);
    flow.reject(new Error('GitHub didn’t send you back to Gnosis within 10 minutes. Try again, or use a code instead.'));
  }
};
(window as unknown as { __share: typeof share }).__share = share;
let release: (() => void) | undefined;
(window as unknown as { __shareRelease: () => void }).__shareRelease = () => release?.();
function ShareFixture() {
  const [version, setVersion] = useState(0);
  (window as unknown as { __shareBump: () => void }).__shareBump = () => setVersion((n) => n + 1);
  // After each version renders: the checks wait for it before reading the dialog.
  useEffect(() => {
    document.documentElement.dataset.shareVersion = String(version);
  }, [version]);
  return (
    <ShareLinkDialog
      open
      onOpenChange={() => {}}
      review={review}
      version={String(version)}
      actions={{
        build,
        info: (repos) => Promise.resolve({ readerBytes: 0, repos: repos.map((repo) => ({ repo, private: !params.has('public') })) }),
        status: () => Promise.resolve({ signedIn: share.signedIn, login: share.signedIn ? 'octo' : null, ...(params.has('plaintext') ? { plaintext: true } : {}) }),
        // `&code-only`: gnosis.to has no client secret yet, or a development build: Sign in with GitHub shows a code.
        signInMethod: () => Promise.resolve(params.has('code-only') ? 'code' : 'web'),
        beginWebSignIn: () => Promise.resolve({ id: `web-${++share.webStarts}`, expiresAt: Date.UTC(2026, 11, 7, 12, 10) }),
        completeWebSignIn: (id) =>
          new Promise((resolve, reject) => {
            webFlows.set(id, { resolve: () => resolve({ signedIn: true, login: 'octo' }), reject });
          }),
        beginSignIn: () => Promise.resolve({ id: 'flow-1', userCode: 'WXYZ-1234', verificationUri: GITHUB_DEVICE_PAGE, expiresAt: Date.UTC(2026, 11, 7, 12, 15) }),
        // Approved when the check says so.
        completeSignIn: () =>
          new Promise((resolve) => {
            (window as unknown as { __shareApprove: () => void }).__shareApprove = () => {
              share.signedIn = true;
              resolve({ signedIn: true, login: 'octo' });
            };
          }),
        cancelSignIn: (id) => {
          if (id) share.cancelled.push(id);
          const flow = id ? webFlows.get(id) : undefined;
          if (id && flow) {
            webFlows.delete(id);
            flow.reject(new Error('The sign-in was cancelled.'));
          }
          return Promise.resolve();
        },
        signOut: () => {
          share.signOuts++;
          share.signedIn = false;
          return Promise.resolve();
        },
        resetSignIn: () => Promise.resolve(),
        // A fake GitHub for "Post the link as a comment": records each post; `&comment-fail` refuses until
        // `window.__commentFix()`.
        postComment: (linkId, prUrl) => {
          if (commentFails) return Promise.reject(new Error('GitHub refused the comment'));
          share.comments.push({ linkId, prUrl });
          return Promise.resolve({ commentId: 77 });
        },
        commentChoice: () => Promise.resolve(false),
        saveCommentChoice: () => Promise.resolve(),
        create: async (snapshot, options, repos) => {
          share.created.push({ options, repos, title: snapshot.meta.title });
          if (params.has('hold')) await new Promise<void>((resolve) => (release = resolve));
          // A new id for each link: L000000000000000000001, then …02.
          const id = `L${String(share.created.length).padStart(21, '0')}`;
          return { id, url: `https://gnosis.to/e/${id}#key=${'k'.repeat(43)}`, expiresAt: null };
        },
        openExternal: (url) => {
          share.opened.push(url);
          return Promise.resolve();
        },
        attach: async (linkId, prUrl, snapshot, options) => {
          share.attaches.push({ linkId, prUrl, head: snapshot.meta.headSha, options });
          // `&attach-hold`: the answer waits for `window.__attachRelease()`, as a slow GitHub would.
          if (params.has('attach-hold')) await new Promise<void>((resolve) => (attachRelease = resolve));
          share.attachesAnswered++;
          if (params.has('attach-404'))
            return Promise.resolve({ ok: false, code: 'unavailable', message: 'GitHub didn’t find pull request artifacts for your account. Turn on the preview in GitHub’s Feature preview › Pull Request Artifacts, then try again. Your link still works.' });
          if (params.has('attach-moved') && !(options as { allowOlder?: boolean }).allowOlder)
            return Promise.resolve({ ok: false, code: 'moved', message: 'The PR has new commits since this explanation (4f2c9e1 → 0123456).', head: '0123456789012345678901234567890123456789' });
          return Promise.resolve({ ok: true, created: !params.has('attached'), number: 4, url: `${prUrl}/artifacts/4`, headSha: snapshot.meta.headSha ?? '', attachedAt: Date.UTC(2026, 11, 16) });
        },
        attached: () =>
          Promise.resolve(params.has('attached') ? { number: 4, url: `${review.prUrl}/artifacts/4`, headSha: '0'.repeat(40), attachedAt: Date.UTC(2026, 11, 15) } : null),
      }}
    />
  );
}
if (root && params.has('share')) createRoot(root).render(<ShareFixture />);
if (root && params.has('shared-links')) {
  const deleted: string[] = [];
  (window as unknown as { __shareDeleted: string[] }).__shareDeleted = deleted;
  const deleteOptions: unknown[] = [];
  (window as unknown as { __shareDeleteOptions: unknown[] }).__shareDeleteOptions = deleteOptions;
  const rows = [
    { id: 'L000000000000000000001', title: 'Bound work before it reaches the worker', repos: ['klang/engine'], createdAt: Date.UTC(2026, 11, 1), expiresAt: null, expired: false, views: 12, hasKey: true, hasComment: true, hasArtifact: true },
    { id: 'L000000000000000000002', title: 'Untitled link', repos: [], createdAt: Date.UTC(2026, 10, 20), expiresAt: Date.UTC(2026, 11, 20), expired: false, views: 0, hasKey: false, hasComment: false },
  ];
  createRoot(root).render(
    <SharedLinksSettings
      actions={{
        list: () => Promise.resolve({ signedIn: true, login: 'octo', rows: rows.filter((row) => !deleted.includes(row.id)) }),
        // The main process copies; here the fake records what it would copy.
        copy: (id) => {
          if (!id.endsWith('1')) return Promise.reject(new Error('The link key is not on this device.'));
          (window as unknown as { __copied: string[] }).__copied.push(`https://gnosis.to/e/${id}#key=${'k'.repeat(43)}`);
          return Promise.resolve();
        },
        delete: (id, options) => {
          deleted.push(id);
          deleteOptions.push(options ?? null);
          return Promise.resolve({});
        },
        signOut: () => Promise.resolve(),
      }}
    />
  );
}
if (root && params.has('dialog'))
  createRoot(root).render(
    // Stable actions: new ones would build again (components/ExplanationExportDialog.tsx).
    <ExplanationExportDialog
      open
      onOpenChange={() => {}}
      review={review}
      actions={{
        build,
        info: (repos) => Promise.resolve({ readerBytes: 1_890_000, repos: repos.map((repo) => ({ repo, private: params.has('public') ? false : true })) }),
        // What Export sent, for the dialog's checks (tests/explanation-export-browser.ts): how many arguments, and the passphrase.
        // Cancelled, unless a check sets `__savePath` to stand for a saved file.
        save: (...args) => {
          (state.__saves ??= []).push({ args: args.length, passphrase: args[1]?.passphrase });
          return Promise.resolve(state.__savePath ?? null);
        },
      }}
    />
  );
