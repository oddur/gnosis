# Local work

Local work lets you review your own branch before you push it. You open a worktree of a linked clone and read its
diff the way you read a PR, then fix what you find. This note is the agreed v1 spec, shortened, plus the decisions made
while building it.

## Reviewing a worktree

On its own page, **Changes** opens one file at a time. Pick a file in the tree or press **J** and **K** to move
forward and back. **Viewed & next** goes to the next unviewed file in the comparison. Select **Continuous diff**
to scroll through the files together. Gnosis remembers this choice for each worktree. The search button beside
**Files** also opens the symbol and Viewed settings.

The **…** menu in the header shows the repository and folder. From there you can copy the path, open an external
terminal or start the removal check for a linked worktree. For the built-in shell, use **Terminal**.
The **Worktree** tab inside a PR keeps its continuous diff and its own controls.

## Spec (v1)

1. **Model.** A new `local` subject kind beside `pr` and `stack`, with the same tabs, Viewed progress, chat and notes. If
   the worktree's branch has an open PR, there is one subject: the PR row gets a local badge ("3 unpushed · 2
   uncommitted") and a **Worktree** tab with the worktree's Local branch and Uncommitted scopes (until 2026-12-10 a scope
   switch in the PR's Changes; see "Open in worktree"). Comments and Viewed stay on the PR.
2. **Placement.** A "Local work" sidebar section under Reviews. It lists each repository with a linked clone (Settings ›
   Repositories) and nests its worktrees (`git worktree list --porcelain`): branch, unpushed count, dirty dot. Active
   worktrees (uncommitted or unpushed) come first. Clean ones fold under "N up to date". Detached and locked worktrees
   show their state. Prunable worktrees are hidden.
3. **Base (Branch scope).** The PR's base if the branch has an open PR, else the merge base with
   `<remote>/<default branch>`. A base menu in the header overrides it. It has "Compare commits…" and, when the branch
   sits on another local branch, a suggestion ("Compare against feature-1?").
4. **Scopes.** Branch (default): base → working tree, including untracked files that are not ignored. Uncommitted:
   HEAD → working tree.
5. **Viewed.** Working-tree files are keyed by their content hash (the Git blob SHA of the bytes on disk) as the head side. A file opens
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

- `ReviewSubject.kind` has a third value, `local` (`lib/workbench.ts`). A local subject has one member whose url is a
  worktree url, `local:<absolute path>#worktree` (`worktreeUrl` and `isWorktreeUrl` in `lib/local-url.ts`). Local
  subjects never enter the queue. Queue-only code that maps a subject's kind to a document or row kind treats
  `local` as `pr`.
- `src/local-work-changes.ts` reads a worktree's changes into a PR-shaped inventory (`LocalChanges`: `PrChanges`
  plus `local` details). Changes renders it through `PrChangesView` with the new `local` prop, the same components a
  PR uses. GitHub-only parts are off: comments, review, new-commit checks and read state.
  - Branch scope: `git diff <from>` (working tree against a commit, renames on) plus
    `git ls-files --others --exclude-standard`. Ignored files are left out. A new file's patch is built in process,
    not with one `git diff --no-index` per file.
  - Uncommitted scope: the same, from HEAD (the empty tree on an unborn branch).
  - The 3,000-file limit of PR file lists applies. Tracked changes come first, then untracked files. The view shows
    "Partial changes · Showing 3,000 of N files".
- **Base** (`lib/local-work-base.ts`): `openPrForBranch` finds the open PR among the PRs the workbench knows, by head
  branch, and by head repository or base repository, so fork clones work too. `chooseBase` picks the override, else
  that PR's base, else the default branch. Main resolves the base to a commit:
  - PR base: merge base with `<remote>/<base branch>`, else with the PR's base SHA.
  - Default branch: merge base with `<remote>/<default>`.
  - Another branch: merge base with it.
  - Compare commits…: exactly the chosen commit.

  A base the clone lacks falls back to the default branch with a warning, then to HEAD.
- **Base menu**: the PR base, the default branch, the local parent branch, and "Compare commits…", which lists the
  branch's last 50 commits and shows the changes after the chosen one. The local parent is the nearest local branch
  whose tip is in HEAD's history and not in the default branch (`for-each-ref --merged=HEAD --no-merged=<default>`).
  It appears as "Compare against feature-1?" when no PR base applies. Scope and override are kept per worktree in
  `localStorage`.
- **Viewed** (item 5): each working-tree file's head side is the Git blob SHA of its raw bytes on disk (a symlink's
  target), hashed in process. No `.gitattributes` filters run, so Git LFS never copies files into the repository, and
  nothing is written. The same hash pins the file in the list and in the read check. `changeId` is
  `hash(path, previous path, status, base blob, head hash)`, so `registerChangeProgress` aliases every revision of a
  file with the same content to one mark. An edit opens the file again. A commit that leaves the content alone keeps
  the mark. The url is the same for both scopes, so the same diff in Branch and Uncommitted shares its mark. A file
  that cannot be read when listed is unpinned: it gets a one-off `changeId`, so no mark sticks, and it never opens.
- **Revision key**: the inventory's `headSha` is a hash of HEAD and the base only, so a refresh after an edit
  re-aliases only the files that changed (Viewed aliases do not grow with every refresh). The revision key
  (`fileRevisionKey`) therefore stays the same when a file is edited. Everything keyed on contents adds the file's
  `changeId`: `PrFileInspection` keys its loaded contents, unsupported-preview notes and diff on
  `revision key + changeId`, and patch previews (`previewFor`) include `changeId`. On each refresh the workspace calls
  `forgetInspection([url])`, which drops the cached file reads, definitions, tree symbols and moved symbols for the
  worktree.
- **Fail closed**: a file read (`pr-change-file` and `pr-change-file-after` route worktree urls to Local work) finds
  the inventory by url and revision. It checks that the bytes on disk still hash to what the list showed, and fails
  with "This file changed on disk. Refresh to see the current changes." otherwise. Paths outside the worktree are
  refused. Only folders that discovery listed as a linked clone's worktree are read.
- **Changes on disk**: the inventory records a fingerprint: HEAD, `git status --porcelain=v2 --untracked-files=all`,
  and the size and modification time of each listed file. The open view compares it on window focus and every 60 s
  while visible. When it differs, the view shows "Changes on disk · Refresh" and the diff stays as it is.
- **Open in editor** opens the file in the worktree's folder, not the clone's, and skips the PR-head check. Chat and
  suggestions refuse local files with a message: chat arrives with Explain in phase 4.

### For phases 3–5

- Renderer API: `getLocalWorkChanges({ repo, path, scope, base })` returns `LocalChanges`.
  `getLocalWorkState(repo, path)` returns the fingerprint. `getLocalWorkBases(repo, path)` returns
  `{ defaultBranch, parent, commits, mergeBase }`.
- `localSubject(changes)` builds the subject. `openPrForBranch(knownPrs, repo, branch)` links a worktree to its PR,
  which phase 3 needs for the PR row badge. `worktreeSummary(worktree)` gives the badge text ("3 unpushed · 2
  uncommitted").
- `LocalChanges.local.from`, `head`, `branch` and `baseLabel` describe the comparison an explanation covers
  (phase 4). `local.state` is the staleness key for the "files changed since" banner.

## Phase 3: the PR link

- **One subject.** `linkPrWorktrees(snapshot, knownPrs)` (`lib/local-pr-link.ts`) maps each open PR to the worktree
  its head branch is checked out in, through `openPrForBranch`. The status pass does not read where each branch
  pushes, so only PRs whose head repository is the clone's repository link (a same-repository PR, or a clone of the
  fork the PR comes from). A branch that pushes to a fork from an upstream clone does not link in v1.
  Later: read each branch's upstream remote in the status pass (`LocalWorkBases.upstreamRepo` per worktree) and pass
  it to `openPrForBranch`, so fork pushes link too.
- **Badge.** The PR's queue row, a stack member's row and every Overview PR row show a quiet badge when the worktree
  has work GitHub lacks: `prLocalBadge`, "2 unpushed · 1 uncommitted". It differs from `worktreeSummary` in one case:
  a branch with no upstream has no unpushed count (its commits ahead of the default branch are mostly the PR's), so
  it says "not at PR head" when HEAD is not the PR's head. No local work, no badge. Clicking the badge opens the PR's
  Worktree tab. Only the badge reads the links (`LocalPrLinksContext`), so a status pass
  re-renders badges, not rows.
- **Worktree tab** (replaced the scope switch, 2026-12-10). A linked PR has a Worktree tab after Explanation, shown
  only while the link holds. The PR's Changes tab is always the PR as GitHub has it. The Worktree tab renders
  `LocalWorkspace` in its `embedded` mode: the worktree's path and state, Open in editor, Open in terminal, the
  Terminal toggle (⌃\`) and Remove worktree…, the sync line, then Changes with Local branch / Uncommitted, the PR's
  base pinned as in phase 2 and the same base menu, and the terminal drawer at the bottom, with live refresh while it
  runs. The shells are the worktree's (keyed by folder in main), so the same ones show here and on the worktree's own
  page, and they survive tab switches. The sidebar's row for a PR-linked worktree opens the PR on this tab; a worktree
  with no PR opens its own page.
- **Comments.** The PR's tabs keep comments, drafts and the review. In the Worktree tab every way to post is off:
  Comment, Suggest change and the gutter's + are not shown, and briefs, drafted suggestions and chat's suggestion offers
  are refused. The toolbar says "Comments: in the PR’s Changes", with the reason in its tooltip. The header's Review PR stays:
  it reviews the PR on GitHub.
- **Jumps and links.** A jump to a PR line (Checks, Feedback, Explanation, the first unviewed file) and any deep link
  or notification open the PR's Changes: they name GitHub's lines. Deep links have no local scope; a link to a tab on
  the Worktree tab names the PR's Conversation.
- **Tabs.** The scope belongs to the subject it was chosen on (`shownScope`). It is saved in the tab's location as
  `HomeLocation.localScope`, so a tab and its history entries keep it, and a restored tab returns to it (a saved `pr`
  scope shows as Local branch). A restored Worktree tab whose worktree is gone says so.
- **Viewed.** The PR's Changes keeps PR keys. The Worktree tab's scopes keep phase 2's content keys, except that a local file that reads
  exactly as the PR shows it shares the PR's mark (`sharedViewedKeys`): same path, status and old path, the local
  diff starts at the PR's merge base (`local.from === comparisonBase`), and the working-tree content hash equals the
  PR head's full blob SHA. It uses the PR's file list from the inspection cache, only for the revision now open (`currentChanges`), read in
  the background otherwise. A mark carries into the PR's key only from the file's current local content, never from an
  older version.
  Anything else (Uncommitted, another base, an edited file, a deleted file) keeps its own key.

## The worktree list (after phase 4)

A clone used by agents can have a hundred worktrees. The list is built for that (`listWorktrees`, `lib/local-work.ts`):

- **Rows go by folder**, relative to the folder that holds the main clone (`gnosis-wt/local-work-explain`), or the
  clone's own folder name (`gnosis`). The parent path gives way first when the row is narrow. The branch is quiet
  second text, left out when it repeats the folder name or does not fit. The full path is in the row's title and at
  the top of its context menu.
- **Newest activity first.** Activity is the latest of the HEAD commit's committer date, the index file's mtime and
  the mtimes of the changed and untracked paths `git status` already listed (at most 50 per worktree, no tree walk;
  `lastActivity`, `statusPaths`). Commit dates are cached per HEAD, so a poll adds no Git process for an unchanged
  HEAD. Work in progress before clean is only the tiebreak. The order can change between polls when you edit a
  worktree; that is the point (the one you touched last rises), and rows only move when activity changes.
- **Five show.** The rest fold under "N more" ("Show fewer" once open). Detached worktrees always fold. The open
  worktree always shows, even when it would fold, is hidden or is ignored. This replaces the old "N up to date" fold.
- **Ignored worktrees.** A worktree inside the main clone whose folder the clone ignores (`.claude/worktrees/…`,
  `.worktrees/…`) is left out until the repository's "N ignored · Show" (then "Hide N ignored"). One
  `git check-ignore --stdin -z` per repository marks them; folders outside the clone are never ignored. The choice is
  saved per repository in `localStorage` and shared by every window, like hidden worktrees. There is no global
  setting.

## Phase 4: explanations

- **On demand.** The worktree's Explanation tab offers "Explain…". Nothing is briefed: local subjects never enter the
  queue, and the briefing scheduler also skips `local` subjects explicitly. An explanation always covers the Branch
  scope with the base chosen in the header.
- **Pipeline.** The request carries `localWork: { repo, path, base, state?, update? }` with the worktree url as
  `prUrl`. `prepareReviewSource` routes worktree urls to `src/worktree-diff-source.ts`, a `DiffSource` over the same
  inventory Changes shows (`getLocalWorkChanges`): its patches as a Git-format diff, and file contents through the
  pinned `file()` reads. Tool mode is always off, so the model cannot read the worktree itself.
- **Privacy** (`lib/local-explanation.ts`). Every file new relative to the base (untracked, staged, or committed on
  the branch) is checked by name (`.env*`, `*.pem`, `*.key`, SSH keys, `credentials*`, `*.p12`, `*.pfx`, keystores,
  `.netrc`/`.npmrc`/`.pypirc`/`.pgpass`) and by content (private key headers, AWS, GitHub, Slack, Stripe live, Google,
  Anthropic, OpenAI and npm tokens). Renamed and modified files are checked by the lines they add (and renames by
  their new name). A new file with no text patch (binary, over 1 MB, not UTF-8) is left out as "could not be checked".
  A file the inventory could not pin (no content hash) is always left out, even if included. Withheld files are not in
  the diff, their contents are never read (also not as neighbours), and the prompt does not name them.
- **Explain dialog.** The existing setup dialog, with "N files left out for privacy" listed first and Choose files
  open. A flagged file is included only by its own checkbox; Include all and folder checkboxes skip it, and a choice restored from an
  earlier explanation does not carry over. The dialog pins the worktree state it listed; generation refuses a worktree
  that moved since ("Open Explain again").
- **Saved with the explanation** (`ReviewGuide.local`): base, `from`, the worktree state, each file's `changeId`, and
  every left-out file with its reason. The overview's "N files left out · M for privacy" note lists them.
- **Stale banner.** When `getLocalWorkState` differs from the saved state, the tab reads the Branch inventory for the
  explanation's base and counts files whose `changeId` differs, plus files added or gone (a rename once; a file that
  could not be hashed only when it appears or goes): "Out of date with your working tree · N files changed", with
  **Regenerate** (never automatic, also while a terminal runs: docs/terminal.md). It checks on open,
  on focus and every 60 s while shown, and only for the newest explanation: an older one selected shows no count. The
  tab works from the saved explanation, so it renders while Changes loads or fails. Opening a file from it switches
  Changes to the explanation's base; lines and revision go along only when that listing has the same head and base and
  no file changed since, and they apply once, not again on refresh.
- **Update.** Opens the dialog, then generates with `update`. On the two-phase path, sections whose files all have
  the same `changeId` and whose hunks are still exactly current hunks are kept as written. Only the remaining hunks
  are planned and written, numbered after the kept sections; the overview is written again over all sections. "Other changes", sections with Focused
  slices, a different base, and the single-shot path write everything again (fail closed).
- **Reading.** The Explanation tab renders through `PrExplanation` and `ReviewPage`, like a PR. Comments and Submit
  review are off for worktree urls (line notes are phase 5).
- **Only standalone worktrees explain.** Embedded in a linked PR (phase 3's local scopes), `LocalWorkspace` shows
  Changes only: the PR has its own Explanation tab, which explains the PR as GitHub has it. A worktree without a PR
  (or opened on its own) has the local Explanation tab.

## Iteration 2: folding, symbol review, changes since you viewed

- **Folding a repository.** Each repository heading in Local work is a toggle (chevron, Enter or Space, Left folds,
  Right opens). The choice is kept per repository in `localStorage` (`gnosis-local-work-collapsed:v1`) and shared by
  every window, like hidden worktrees. A folded repository shows its worktree count and still shows the open worktree.
  The rail's Local work picker and the narrow layout's sidebar render the same section, so they follow the same choice.
- **Symbol review.** A local diff has the PR's changed-symbol tree, outline, breadcrumbs and `v` walk. Three things kept
  them off: the diff asked the file cache without the listed blob SHA, so it never found the contents the tree and the
  prefetch read; the PR preparation's background reads evicted the worktree's files (the worktree is not in the queue's
  ranking; an open worktree now holds its files, `inspectionFiles.hold`); and the old side was read only for hunks that
  only delete (a PR's preparation reads it in the background; a worktree reads it whenever it deletes lines, which
  names removed symbols). The symbol tree also re-reads a file whose change id moved, since a worktree file keeps its
  revision key. Symbol ticks follow the content alias, as file marks do, so an edit reopens what changed.
- **Changes since you viewed.** When a worktree file is marked Viewed (the file or a symbol of it), main keeps the viewed
  text in the app's folder (`local-viewed/` in the app data, `src/local-viewed-store.ts`): blobs named by their Git
  blob SHA and checked against it, at most 1 MB each and 64 MB together, least recently used out first, plus an index of
  which content key was viewed as which blob. Nothing is written to the repository. Main reads the bytes the listing
  pinned and stores them only if they still hash to that SHA. The renderer loads a worktree's viewed versions before its
  files show (`lib/local-viewed.ts`). Those versions are the worktree's earlier revisions: symbol carry-over keeps
  unchanged ticks and marks the rest Changed, and the purple lines, the removed-lines note and `y` compare the version
  viewed last with the bytes shown now. A version whose text was evicted, or a file that moved on before it was kept,
  has no lines (fail closed). Viewed text is stored as the raw bytes read (a BOM included); on start the store
  reconciles its folder with its index, and reads save their use later, batched.
- **Explanation diffs.** A worktree explanation saves each file's blob SHA. Its diffs read the listing it was written
  from, pinned to those bytes, so they get the structure, outline and purple lines Changes has. A file edited since the
  explanation reads nothing and says that its since-viewed lines show in Changes.
- **Chat.** File chat works on worktree files, from the listing on screen (the new side only). Explanation chat uses
  the listing the explanation was written from only while the worktree is in the same state; otherwise the topic's
  saved diff stands alone. A worktree's context is cached under its state too. Files that look like secrets (the
  explanation's privacy check) stay out of the context, and the file asked about is checked whole; asking about a
  flagged one is refused. Local chat offers no suggestion blocks.
- **PR-only parts** say so: "Comments: PRs only" in a worktree's Changes toolbar, "Comments and reviews: PRs only" in its
  Explanation toolbar.

## Iteration 3: the Commits tab

A worktree's commit messages explain its changes, so a standalone worktree has a Commits tab beside Changes and
Explanation. It is shaped as a PR's Commits tab (`PrCommitsView`), in `components/LocalCommitsView.tsx`.

- **The list.** The branch's commits after the Branch scope's base, the same base the header's base menu chose (the PR
  base, the default branch, another branch, or Compare commits…). Newest first: title, author, relative time and short
  SHA. Main reads them with one `git rev-list --count` and one `git log --topo-order --reverse -n 250` (`commits` in
  `src/local-work-changes.ts`, IPC `getLocalWorkCommits`). At most 250 list; the rest are counted ("N older commits not
  shown"). The heading says what the list starts from ("Since origin/main"), and a detached HEAD says so.
- **Uncommitted changes.** When the worktree has uncommitted or untracked files, a row on top shows the Uncommitted
  scope (HEAD → working tree), the same listing Changes reads, with the same content-keyed Viewed marks.
- **A commit's diff.** Selecting a commit shows its message (the body as plain text, never markup) and its diff through
  the same `PrChangesView` commit path a PR's commit uses. Shift-click or "Compare a range" shows a consecutive range,
  from the first commit's parent to the last. A merge commit can compare with another parent. Main reads the diff from
  Git objects only (`commit`, IPC `getLocalWorkCommit`): `git diff <parent> <commit>`, and each file's sides with
  `git cat-file blob`, the after side checked against the listed blob SHA. Edits on disk never change what a commit
  shows. The SHAs must be full commit SHAs of the clone, a range's last commit must contain its first, and a chosen
  parent must be a parent of the first commit; anything else is refused.
- **Viewed.** As for a PR's commits: a commit's files key on the commit and its parent (`commit:` revision keys), and a
  commit whose files are all viewed gets its `commitViewedKey` mark, which drives the row's unviewed dot. A range never
  marks its commits. Commit marks do not change the branch's Changes marks.
- **Reading only.** Nothing writes to the repository. Every command runs through `runLocalGit` (no optional locks, no
  prompts). File chat, since-viewed lines and the viewed-text store stay off for commit comparisons (fail closed).
- **Changes on disk.** The list records the worktree's state. The open tab checks it on focus and every 60 s, and
  offers "Changes on disk · Refresh"; the list never moves under the reader. A failed read keeps the list shown with a
  quiet notice, or says it can't read the commits.
- **Empty states.** An unborn branch, a branch at its base with nothing uncommitted, and a detached HEAD with no
  commits since the base each say so.
- **Not here.** A worktree shown inside its PR (phase 3's local scopes) uses the PR's own Commits tab. The tab is not
  in deep links; the choice of commit is kept per worktree in `localStorage` (`gnosis-local-commits:v1:<path>`). The tab
  label has no count, as a PR's has none. Summary and Checks stay PR-only.
- **Main's copy.** Main keeps the last 40 commit comparisons for file reads, shared by every window. A file read for a
  comparison it no longer holds reads it again from the SHAs in the request, with the same checks, and only for a
  worktree whose commits it read and that Local work still lists (`knownWorktree`); the result must be the revision
  asked for. Reads of the same comparison share one rebuild. Retry and Refresh also read again.
- **Submodules.** A submodule pointer (a gitlink) shows as Git shows it, `Subproject commit <sha>`, and is never read as
  a blob. Untracked nested repositories do not count as uncommitted files, as Changes leaves them out.
- **Root commits** compare with the repository's own empty tree (`git hash-object -t tree --stdin`, not written), so
  SHA-256 repositories work too.

## Open in worktree

Open in worktree checks a PR out in its own worktree of a linked clone, to work on it, run it and test it. The agreed
design is from 2026-12-10 (one PR). Main runs all the Git work (`src/pr-worktree-service.ts`), through `runLocalGit`
with argument arrays, timeouts, no prompts and no optional locks. The renderer names a PR, a listed worktree
(`knownWorktree`) or a repository, nothing else. The pure rules are in `lib/pr-worktree.ts`.

### What gets checked out

- **The clone.** The linked clone of the PR's base repository, else of its head repository (a clone of the fork). With
  none, a dialog offers **Link an existing clone…** (the folder needs a remote that points at the repository, as in
  Settings) or **Clone it…**: `git clone` into a folder you choose, by default beside the other linked clones or in
  `~/code`, with Git's progress shown. Then it carries on. The hidden research clone is never used.
- **The remote.** Matched by URL (`git config --get-regexp ^remote\..*\.url$`, so `insteadOf` does not hide the GitHub
  URL; https, ssh and `.git` spellings alike). A remote of the head repository tracks the branch; else, for a fork, the
  base repository's remote serves `refs/pull/N/head`. The clone's configured remote wins a tie. When nothing matches,
  you pick a remote; it is kept on the new branch (`branch.<name>.gnosis-remote`), so the PR link fetches from it and
  you are not asked again. A PR whose fork was deleted (GitHub reports no head repository, `headRepoUnknown`) is a
  fork: its head is fetched from `refs/pull/N/head`, and a taken name becomes `pr-N/<branch>`.
- **Same-repository PRs:** `git fetch <remote> +refs/heads/<branch>:refs/remotes/<remote>/<branch>`, then
  `git worktree add --track -b <branch> <folder> <remote>/<branch>`. A local branch that exists is checked out as it
  is, never moved. An unmarked branch with the head branch's name counts as the PR's only for a same-repository PR, or
  when it tracks `<remote>/<branch>`; a fork's `main` is never your `main`, also when the fork is a remote.
- **Fork PRs without the fork as a remote:** `refs/pull/N/head` is fetched into `refs/gnosis/pull/N/head` (not a
  branch, not under a remote), and the worktree gets a local branch named after the head branch. When that name is
  taken by a branch that is not this PR's (often `main`), the branch is `<head owner>/<head branch>`. No remote is
  added. In the PR link, **Add fork remote** shows only when GitHub reports `maintainerCanModify` (main asks GitHub
  again before it adds it); it adds the fork in the clone remote's URL form and makes the branch track it.
- **The marker.** A branch Gnosis makes gets `branch.<name>.gnosis-pr = <PR url>`. The status pass reads all of them
  with one `git config --get-regexp` per repository (`LocalWorktree.pr`), so a fork PR's worktree links to its PR, and
  Clean up merged finds it.
- **Reuse first.** When the branch is checked out in a worktree of the clone (the main checkout included), that one
  opens. Prunable records hold nothing.
- **The folder.** `<parent>/<clone>.worktrees/<slug>`, the slug being the branch with `/` turned into `-`, or the
  folder in Settings › Repositories › Worktrees. A folder that exists, or that Git has registered, gets `-2`, `-3` and
  on. Nothing is overwritten.
- **Progress.** Main sends each step as it starts (`pr-worktree-progress`): Fetching `<branch>`, Creating worktree,
  Copying setup files; the renderer adds Starting setup. The dialog lists the steps, marks the running one, shows the
  seconds once a step runs past 3 s, and offers **Cancel** while it fetches (main aborts the fetch; nothing is checked
  out). A failure keeps the dialog open on the step it happened in, with Git's message and Try again.

### After it's created

- Local work refreshes before the answer comes back. The tab on screen then opens the PR's **Worktree** tab (a reused
  worktree too); a PR the workbench does not hold opens the worktree on its own page. (The design first switched the
  PR's Changes to Local branch; the user chose the Worktree tab on 2026-12-10.)
- **The notice** (a toast): Open in editor (the folder: VS Code, Cursor and Zed through their `file` URL, a custom
  command with the folder as `{path}`; JetBrains has no folder URL and says so) · Open in terminal · Open terminal drawer
  (the PR's Worktree tab, or the worktree's own page when it has no PR, with the drawer open).
- **Setup** (Settings › Repositories › Worktrees, both empty at first): files copied from the main checkout with
  `COPYFILE_EXCL` (never over a file, never a symlink, never from outside the clone or into a folder that points out of
  the worktree; every existing folder on the way is checked before any is made; a file that fails is skipped and never
  fails the open), and a setup command. The command runs in a new terminal of the worktree, typed by main from the saved
  settings; main asks once per command (`setup-commands.json` keeps the confirmed hashes). The lockfile suggests a
  command (`suggestSetupCommand`), which runs only once saved.
- No agent starts.

### Removal

- **Remove worktree…** is in the Local work row's menu, the worktree's own page, and the PR's menu while it is linked.
- Main lists what would be lost: tracked changes and untracked files (`git status --porcelain=v2
  --untracked-files=all`) and commits on no remote-tracking ref and not in `refs/gnosis` (`git rev-list HEAD --not
  --remotes --glob=refs/gnosis`). Ignored files are not work; they go with the folder, and the dialog says so.
- Clean: one confirmation, then `git worktree remove`. Anything to lose: the lists, **Keep worktree**, and **Remove
  anyway (discard N changes)**, which asks again. The forced removal carries a token of the state shown; main refuses
  it if anything changed since (the dialog shows the new state).
- After a squash merge and a deleted, pruned branch, the commits are on no remote. "PR merged · Remove worktree" and
  Clean up merged pass the PR's head SHA, and main counts commits up to it as pushed (`--not <head>`, only for a commit
  the clone has), so the header and main agree.
- A worktree with checked-out submodules is refused with that reason: `git worktree remove` refuses those, so nothing
  closes first.
- The main checkout and locked worktrees are refused in main. The worktree's terminals close first, with the usual
  notification.
- Then **Delete the branch too?** Main deletes it only when no worktree has it and every commit is on a remote or in
  `refs/gnosis` (or is the PR's head, when the removal came from a merged or closed PR), with
  `git update-ref -d <ref> <tip>`, and drops its config section. Otherwise it stays, and says why.
- **After merge or close:** the PR header shows "PR merged · Remove worktree" when the worktree is clean and pushed
  (`cleanAndPushed`); one click removes it, through the same checks. **Clean up merged…** under each repository in
  Local work (shown when a worktree was made by Open in worktree or holds a known closed PR's branch) asks GitHub for
  each PR's state and lists the merged and closed ones as a checklist. Only clean, pushed ones can be ticked; their
  branches go too when every commit is on a remote. Nothing is removed by itself.

### Keeping in step

- The PR link's local scopes, and the worktree's own page, show "PR has N new commits · Pull" or "Diverged: X here, Y
  on GitHub" (`WorktreeSyncBar`). The PR's branch is fetched on the Local work rule: on open and on focus at most every
  10 minutes, and after the reader's Refresh in Local work; a Local work pass recounts without fetching.
- **Pull** is `git merge --ff-only <the commit shown>`. It is off, with the reason, when uncommitted or untracked files
  are among the files the pull would change, when a merge, rebase, cherry-pick or revert is in progress, or when HEAD
  is detached. A commit the reader did not see is refused ("look again").
- **Diverged:** a hint and Open terminal drawer. Gnosis never merges, rebases or pushes.

### Entry points

The PR header ("Open in worktree", or "Go to worktree" when linked), the PR's menu and each queue row's menu, the
command palette, and ⌘⇧W. Go to worktree, from any of them, opens the PR's Worktree tab. (It used to switch the PR's
Changes to Local branch, which changed nothing visible when that scope already showed: the bug users saw as "does
nothing".) ⌘⇧W (Ctrl+Shift+W elsewhere; free before, and left to the shell inside a terminal on Windows and
Linux). A stack offers its top PR (`stackTopMember`); each member's own menu opens that member. Only the tab on screen
answers a request. Menus read the PR links when they open (`LocalPrLinksRefContext`), so a status pass does not
re-render rows.

### Decisions

- The design's "N up to date" fold no longer exists (the list shows the five most recent worktrees and folds the rest
  under "N more"), so Clean up merged… is a quiet line under each repository instead.
- A fork PR's branch takes `<owner>/<branch>` when its plain name is taken; Gnosis never reuses or moves a branch that
  is not marked as this PR's.
- Clone it… uses `https://github.com/<repo>.git`. A private repository needs a credential helper; the error says what
  Git said, and Link an existing clone… stays available.

### Tests

- Unit: `tests/pr-worktree.test.ts`: planning (same-repository, fork, an existing branch, a branch checked out
  elsewhere), slugs and folder collisions, remote matching, removal safety, pull safety, the setup suggestion and the
  copy that never overwrites, with real Git in temporary folders.
- Browser: `node scripts/test-workbench.mjs --open-in-worktree` (`tests/open-in-worktree-browser.ts`): a synthetic
  clone and the fixture's PR, with real shells: the steps and Cancel, landing on the Worktree tab (shown only while
  linked), no scope switch in Changes, the drawer in the tab, Local work's row opening the tab, Go to worktree
  shows, Remove refuses while dirty and works when clean, and Pull shows when the PR's branch moves.
