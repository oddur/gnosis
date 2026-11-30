# Local work

Local work lets you review your own branch before you push it. You open a worktree of a linked clone and read its
diff the way you read a PR, then fix what you find. This note is the agreed v1 spec, shortened, plus the decisions made
while building it.

## Spec (v1)

1. **Model.** A new `local` subject kind beside `pr` and `stack`, with the same tabs, Viewed progress, chat and notes. If
   the worktree's branch has an open PR, there is one subject: the PR row gets a local badge ("3 unpushed · 2
   uncommitted") and a scope switch: PR (GitHub), Local branch, Uncommitted. Comments and Viewed stay on the PR.
2. **Placement.** A "Local work" sidebar section under Reviews. It lists each repository with a linked clone (Settings ›
   Repositories) and nests its worktrees (`git worktree list --porcelain`): branch, unpushed count, dirty dot. Active
   worktrees (uncommitted or unpushed) come first. Clean ones fold under "N up to date". Detached and locked worktrees
   show their state. Prunable worktrees are hidden.
3. **Base (Branch scope).** The PR's base if the branch has an open PR, else the merge base with
   `<remote>/<default branch>`. A base menu in the header overrides it. It has "Compare commits…" and, when the branch
   sits on another local branch, a suggestion ("Compare against feature-1?").
4. **Scopes.** Branch (default): base → working tree, including untracked files that are not ignored. Uncommitted:
   HEAD → working tree.
5. **Viewed.** Working-tree files are keyed by their content hash (`git hash-object`) as the head side. A file opens
   again when you edit it, and stays Viewed when you commit it unchanged.
6. **Explanations** (phase 4): only on demand, for the Branch scope, with a stale banner and section-level updates.
7. **Privacy** (phase 4): untracked secret-like files are left out of explanations, with a preview.
8. **Refresh.** No file watching. `git status --porcelain=v2 -b` per worktree on app focus, when the section opens,
   every 60 s while it is shown, and on Refresh. An open diff shows "Changes on disk · Refresh" instead of
   re-rendering under the reader.
9. **Actions** (phase 5): line notes and Open in editor. No commit or push.
10. **Old tool** (phase 5): "Local changes" becomes "Add a repository folder…" under Local work. Its commit-range
    picker becomes "Compare commits…". Saved `local:` reviews still open.

Phases: 1 discovery and sidebar; 2 the `local` subject and Changes; 3 the PR link; 4 Explain; 5 notes and the old tool.

## Phase 1: discovery

- `src/local-work-service.ts` runs Git for each linked clone (`localClones.status()`): one `git worktree list
  --porcelain -z`, and per worktree one `git status --porcelain=v2 --branch -z --untracked-files=normal` and one
  `git rev-list --left-right --count <remote>/<default>...HEAD`. The commands take no optional locks
  (`--no-optional-locks`, `GIT_OPTIONAL_LOCKS=0`), never prompt, and time out after 15 s. At most 4 Git processes run
  at once.
- Passes are coalesced. One runs at a time. Requests during a pass share one queued pass, and a poll during a pass is
  dropped. Focus refreshes closer than 5 s apart are dropped. `dispose` aborts the pass in progress.
- IPC: `getLocalWork()` returns the last snapshot. `refreshLocalWork(reason)` runs a pass and resolves with the new
  snapshot. `onLocalWorkChanged(callback)` receives every snapshot main publishes. Types are in `lib/local-work.ts`.
- The renderer (`lib/use-local-work.ts`) asks for a pass when the section is shown, and every 60 s while the section is
  open, the sidebar is expanded and the window is visible. Main asks on app focus and when clones are linked or
  unlinked.

### Decisions

- **Default branch.** It is `refs/remotes/<remote>/HEAD`, else the first of `main`, `master`, `trunk` and `develop`
  that exists on the remote. It is read once per session, and again on Refresh.
- **Fetching the base.** The spec says the base is "fetched on refresh". Gnosis fetches only the default branch
  (`git fetch --no-tags --no-write-fetch-head <remote> <branch>`, 30 s timeout, SSH in batch mode). It fetches on
  Refresh, and on open or focus at most every 10 minutes, never on the 60 s poll. The fetch runs after the statuses
  are shown, so the list never waits on the network. A failed fetch keeps the old counts.
- **"Unpushed"** means commits ahead of the upstream when the branch has one. Without an upstream, it means commits
  ahead of the base (a branch that was never pushed).
- **Untracked count** comes from `--untracked-files=normal`: an untracked folder counts once. This keeps the status
  cheap in big repositories. The diff (phase 2) lists every file.
- **Other tools' worktrees** (for example agents' temporary worktrees) are listed. A worktree's context menu (right
  click, Shift+F10) hides it, per repository and folder, on this computer. "N hidden · Show" brings them back. A
  detached worktree goes by its folder name, with "detached" beside it.
- **Linking a clone.** Repositories in your watch list with no linked clone get a quiet "Link a clone…" entry at the
  end of the section. It opens Settings › Repositories, where the existing Local clone flow lives.
- **Collapsed sidebar.** The rail does not show Local work, and the poll stops while it is not shown.

## Phase 2: the `local` subject

See the section below once phase 2 lands.
