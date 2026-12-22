# Resolve PR conflicts

Open **Resolve conflicts…** in the PR actions, in a PR's context menu, or beside a conflicted PR in the stack overview. The workspace brings the base branch into the PR branch with a merge commit. It does not merge the PR.

The heading names the task, such as "Bring main into @ana's feature/retry". Below it, one sentence says where you are: "3 files have conflicts. 7 of 9 conflicts are merged and checked. 2 need you." When nothing is left to decide or check, it names the files that wait for **Mark reviewed** ("1 file is ready for review."). The footer counts the files you reviewed. There is no step rail and no guide.

## Resolve each file

**Nothing unproven is accepted for you.** A conflict is **Merged** only when the checks prove its proposal; that proposal is in the draft, with **Decide myself** to take it out and choose yourself. Every other proposal is **Check**: the draft keeps the conflict's markers, and the card shows the proposal as one of the choices, **Use the proposal**, beside the Keep actions and **Edit**. Until you choose, the file can't be marked reviewed: **Mark reviewed** and M wait (M says so and moves to the conflict), and so does **Review and push…**. A resolution you made before in this repository (a remembered resolution) is your own and doesn't wait. The same holds for every source: structural merge, the rules that keep both sides or the same change, the move rule, a model's proposal and a whole-file proposal.

Each conflict shows two labelled versions side by side: **This PR · branch** and the base branch. The common ancestor is under a collapsed **Before both changes**. Git's markers and commit IDs are never shown as labels.

1. Choose **Keep PR change**, **Keep main's change** or **Keep both** for each conflict. The block then shows a short note, such as "Kept PR change · Undo", even when the proposal had the same text: a choice you make is yours. Undo works per block and survives switching files.
2. To write a conflict's result yourself, select **Edit** on its card. The conflict's lines open in an editor under them, in the diff: an open conflict starts with both sides, PR first. **Save edit** (Cmd+Enter, Ctrl+Enter on Windows and Linux) puts your text into that conflict's lines and nowhere else; **Cancel** (Escape) changes nothing. The card then says "Edited by you · Undo", and Undo returns the conflict to what it was before your first edit, such as the proposal or a Keep. An edit is yours: it clears your Keep for the conflict, and the file is saved as your edit. If Gnosis can't keep an edit to the conflict's lines, for example because the draft was changed around the conflicts, it says so and changes nothing. A conflict marker left in your edit keeps the conflict in **Decide** and the file conflicted.
3. To change lines outside the conflicts, such as an import the type check asks for, select **Edit whole file** beside **Reset**. The draft opens in the editor in place of the diff, markers and all. **Save file** (Cmd+Enter, Ctrl+Enter on Windows and Linux) saves the file as your edit, and what you changed is your decision. A Merged proposal in it is yours too. A proposal that still needs a choice, such as one the type check moved to Check, stays in Check while your edit leaves its lines as they were: choose on its card, change them in the editor, or Undo and choose for it first. Where your edit leaves the conflicts without cards of their own, the note offers **Accept my edit**: select it to make those proposals your decision as your edit left them. Nothing else takes them out of Check, and any later change to the file puts them back in Check. Save stays off until you change something, and **Cancel** (Escape) changes nothing. An edit back to the file as it was before is its Undo. Over the diff, "Edited by you" offers **Edit again** and **Undo**. Undo returns the file to what it was before your first whole-file edit, with your Keeps and edits on each conflict; when you changed the file again after that edit, Undo first says it discards that too, and the second Undo goes on. Another view's change to the file while the editor is open holds your edit, as for any edit. A conflict marker you leave keeps the file conflicted until you edit it again. A Keep on a conflict your edit left open keeps the whole-file edit, with its note and Undo; Undo then discards that Keep too. Only your **Reset file**, **Start from Git's conflict** or Undo ends a whole-file edit, never a draft whose text happens to match one. A model proposal that arrives for a conflict after your edit stays on its card after Undo, and is never put in the draft for you. **Reset file** and **Start from Git's conflict** end the whole-file edit, and each conflict waits for your choice again. The type check runs again on the new draft. After main moves, the edit is carried with a text merge, without its Undo.
4. When no conflict is left, the file is **Resolved · needs review**. Its result is in the diff: **Compare with: PR** shows what changes on the PR's branch. **Mark reviewed** saves the file as **Reviewed** and opens the next file that needs work. The confirmation shows the whole update again before anything is pushed.
5. When every file is reviewed, the confirmation opens directly.

### Compare with

The file header has a switch, **Compare with: PR · main · both**. Gnosis remembers the choice for every file and PR while the window stays open.

- **PR** (the default) compares the result with the PR's version: what the author sees change on their branch.
- **main** compares the result with the base branch's version: what the PR still changes after the merge.
- **both** shows each conflict as three rows: the PR's side, the base branch's side and the result, each compared with the version before both changes. Only the conflicts show, with every line of each row; PR and main show the whole file. When the draft has no conflicts left, **both** is off and the view shows PR.

The switch never hides a conflict. Each Check and Decide card stays under its conflict's lines in every mode. A conflict you have not decided shows its two sides, never one of them as the result: against main, the PR's lines stand in for it, and in both its result row says "Nothing is chosen yet." Lines you reveal in PR or in main, and definitions you show whole or collapse, stay that way when you switch to another mode and back. Each mode keeps its own, because its line numbers are those of the version it compares with.

Structural merge runs on every file while the merge is prepared, so there is no engine to choose. **Ask <model>…** (the Bot icon) asks the selected model about the open file, with optional instructions. Its result is offered, never written over your work: each conflict still open gets its part as a proposal to check, a conflict you already decided keeps your text (the footer says when the suggestion differed), and a result that also changes code around the conflicts is a whole-file proposal you can use, offered only while you have decided none of them. It never marks a file reviewed. The model gets the three versions, your draft and the PR context, without a checkout or test runner.

### Proposals from the model, per conflict

Nothing goes to a model until you ask. The summary offers **Ask <model> about N conflicts** (the Bot icon) for the conflicts that have no proposal and that you have not decided. It asks the selected model (Settings: provider, model and effort) about each one, up to 4 at once. Each card shows both sides and the Keep actions throughout, with "Asking <model> for a proposal… You can decide now." while it waits. The proposal replaces that line when it arrives. A proposal Gnosis refuses to use says why on its card, such as "This conflict changed, so the proposal wasn't used." Your own choice on a conflict cancels its request, and so does closing the view. Moving to another tab of the PR does not: requests keep running, and their proposals are there when you come back. Each conflict is asked about once per prepared merge, at most 30 per PR, counting the requests still running: asking again after reopening shows the earlier answer or question without a new request. A failed, cancelled or paused request can be asked again. Preparing the merge again (Load latest changes or Start over) forgets the cards.

- **What is sent:** the conflict's PR side, main side and common ancestor, the code around it inside its enclosing definition (tree-sitter; a few lines on each side when it is not inside one), the file path, the branch names and the PR title. Not the rest of the file, your draft or other conflicts. A title or branch name that looks like a secret is sent as "(title hidden)" or "(branch hidden)".
- **What comes back:** one JSON object. Either a replacement for that conflict, with one sentence on what each side meant and one on how the replacement keeps both, and the lines it says neither side wrote; or a question, when the model can't tell what both sides meant. The lines it says it wrote are informational only.
- **How it is used:** a reply that isn't exactly that JSON is not used. Nor is a replacement with conflict markers, other line endings, far more text than both sides, or first or last lines that repeat the code just before or after the conflict. Gnosis offers a replacement only for that conflict, only while it is still open, and checks it like any other proposal. It is shown on the card, never written into the draft: **Use the proposal** puts it there. A model proposal is always **Check**, never Merged, with "Check · Proposed by <model>", what the model said each side meant, and the first check it failed. A question leaves the conflict in **Decide**, with the question on its card.
- **When it is not asked:** files whose path may hold secrets (`.env`, `.envrc` and `.dev.vars` files, keys, certificates and keystores, `.npmrc`, `.yarnrc.yml`, `.netrc`, `auth.json`, `credentials*`, `gradle.properties`, `config/database.yml`, Firebase admin SDK keys, Terraform state and `.terraformrc`, `.ssh` and `.aws` folders, names with "secret", "credential" or "password"); conflicts with text that looks like a private key, an access token, a JSON Web Token, a `Bearer` or `Authorization` header, a URL with a password, a webhook URL, Django's `SECRET_KEY`, or a value assigned to a name with `password`, `pwd`, `secret`, `token`, `key` or `auth` in it (`token = getToken()` is refused too: when in doubt, Gnosis refuses); conflicts over 60,000 characters; conflicts you already decided; and files behind a whole-file proposal. The main process checks all of these itself. **Ask <model>…** for a whole file refuses the same files, and any file whose text looks like a secret.
- **When the provider is paused:** a usage limit, a rate limit or an expired sign-in, the same pause that stops automatic briefings, skips the model. The summary says so once, such as "Claude is paused until 2:00 PM. Gnosis didn't ask it about these conflicts." A limit a conflict request runs into pauses briefings too.
- **When main moves:** a conflict whose text in the draft was the model's proposal, not a Keep or an edit of yours, is never carried over as your decision. After a base move or **Load latest changes**, it is open again with both sides, and its card says "The model's proposal was from before main moved; ask again."

When one side moved or renamed a function and the other side edited it, and structural merge proposed nothing for the file, Gnosis may propose the moved function with the other side's edit applied at its new place. It proposes this only when the move is unambiguous (one source, one target, the same body apart from the edit), every open conflict is at that function, the edit applies to lines the moving side did not change, and the result parses and keeps every line of both sides. The proposal covers the whole file and is always **Check**, never Merged: call sites in other files were not checked. The file list shows **Whole file to check**, and **Use the proposal for this file** puts it in the draft as it is. It is only an extra: a file with other proposals gets none, the draft stays as Git wrote it until you use it, and **Try structural merge again** stays where structural merge timed out. A move into another file is not proposed: that file merged cleanly and is not part of the resolution.

A conflict Gnosis can't write as text, such as a rename on both sides, a deletion or a binary file, shows **Needs a local merge tool** in the file list and the file header. Gnosis pushes only a merge it can resolve completely, so a note under the summary says at once to merge this PR on your computer, and the file says to merge the PR on your computer and gives the commands to start (**Copy commands**).

Each file has one main action in the footer: **Next conflict**, **Mark reviewed**, **Next file** or **Review and push…**. Drafts save automatically; the summary row shows "Saving…" or "Saved". **Start over with latest code…** asks before it replaces the draft with a fresh merge; Cancel has focus, so Enter never discards your resolutions.

### Lines a resolver wrote

A line that neither side had gets a steady mark: a soft blue band under its text and its line number in blue on the same band. Structural merge, the rules that keep both sides or the same change, the move rule, a remembered resolution and a model suggestion can all write such lines. Read the marked lines most carefully. The conflict's card counts them and names who wrote them: "1 line written by structural merge (neither side had it)", "…by Claude" for a model's proposal, "…by Gnosis's rule" for the rules, or "…by you in an earlier merge" for a remembered resolution. A file that a resolver wrote whole, where Gnosis can't separate its conflicts, shows the count above its diff. The mark shows in PR, main and both (on the result row), in a whole-file proposal before you use it, and in the confirmation's diffs. A screen reader reads "Neither side had this line. Read it carefully." for each marked line, and the line number shows the same tooltip.

When in doubt, Gnosis marks the line. It compares each conflict's result with both sides' lines exactly, line endings included, so a re-indented line or a line changed from CRLF to LF is a new line. A result that has a line more often than both sides together marks every copy of that line. In a file written whole, a line is a side's only where a line diff against that side keeps it. When there is no time for that diff, for example in a confirmation of many large files, Gnosis marks every copy of a line the result has more often than the side with the most copies.

Gnosis keeps the text the resolver wrote. When you then keep a conflict or edit the draft, the resolver's lines that neither side had stay marked. A line you type, saved or not, is never marked, and neither is a Keep or an open conflict. In a conflict you edit, only the resolver's lines you leave as they were keep their mark; a line you change or add is yours. The mark never hides a line or its change colour.

### Type check (opt-in)

A repository with a linked local clone can turn on **Type-check conflict resolutions** in **Settings → Local clones**. It is off by default, and choosing another folder turns it off again. When it is on, Gnosis type-checks the merge after it prepares it, in the background. The summary row shows one line: "Type check: waiting for your changes", "running…", "passed", "3 new errors", "stopped" or "skipped (reason)". **Stop** ends a running or waiting check.

Running a repository's type checker runs the repository's code, so the check is narrow:

- Only TypeScript, with a `tsconfig.json` at the repository root that checks files of its own. Other projects show "not supported yet", and so does a solution tsconfig with only project references: a check of no files never reads as passed.
- Only the compiler that is already installed in your clone (`node_modules/typescript/lib/tsc.js`), with `--noEmit` and no build info. Gnosis never runs `npm install`, a package script or a shell. Without `node_modules` in the clone, the check is skipped: "dependencies aren't installed in your clone".
- Never for a PR from a fork, and never when the clone has no GitHub remote for the PR's repository.
- The compiler runs in a private worktree of the PR's Git cache at the merge result, with the clone's `node_modules` linked in. In a monorepo, each workspace package that the clone links in `node_modules` resolves to the worktree's own copy of that package, not to your clone's working copy. A package the tree doesn't have is not linked, so its import fails there and is compared like any other error. When a package's types are not in the tree, such as untracked build output in `dist`, or its own imports can't be resolved, the check says it couldn't check, and nothing is demoted or passed. Your clone is only read. Each run has its own folder, and removes only its own worktrees, also after the account changed. Startup removes what a quit or crash left.
- The whole run, Git included, stops after 2 minutes, and never blocks the view. A new preparation, Discard, turning the setting off, or another clone folder stops a running check at once, and nothing it finds is used.
- Output that is cut off, an exit code that doesn't match the output, or a compiler that crashes skips the check; it never counts as errors. An options error, an error in a tsconfig file or a syntax error in either run reads "couldn't check (reason)": the compiler may not have checked types, so it is never "passed", and nothing moves to Check. A skipped or stopped check runs again the next time the conflicts open.

A conflict that is still open is checked with the PR's side. When the merge has errors, Gnosis checks the PR head the same way, and only errors the head does not have count. Errors left outside every conflict are then compared with the base too, so an error the base already has, such as an import of generated code that isn't built, doesn't count. Errors inside a conflict are compared with the head only: the base may have an error with the same text for another reason, and that must not hide the conflict's. The trade-off is that an error the base has inside a conflict's lines still counts as new. A base that can't be checked, for any reason but **Stop**, is no baseline, and the head comparison stands. An error is its file, code and message, without the folder it was checked in, because lines move in a merge, and with the members of each union in one order. The compiler checks the whole program, so an error in one file can come from a Merged proposal in another: a new error in any file puts every Merged conflict in the PR in Check, with a note that names the first error, such as "The type check found a new error in b.ts:12 (TS2322)." The status line lists the errors on hover or focus.

When you change the draft, a running check stops, and the status line reads "Type check: waiting for your changes". The draft is checked again 2 seconds after your last change. A result counts only for the whole draft it checked: one for an earlier draft is dropped, and never shows as "passed". Until a run for the current draft finishes, the demotions stay. A run without new errors, or turning the check off, puts the conflicts back to the checks' own result. The PR header's conflict line applies the same demotions, so it never offers **Review and push…** while one is in Check.

Without a linked clone, with dependencies missing, or for a fork, there is no type check: watch the PR's own checks after the push, and undo the push if they fail.

### Keyboard

| Key | Action |
| --- | --- |
| J / K | Next / previous conflict |
| A | Use the proposal on the focused conflict and go to the next conflict that needs you |
| 1 / 2 / 3 | Keep PR change / the base branch's change (such as main's) / both, for the focused conflict |
| U | Undo: right after A, that choice; otherwise the choice on the focused conflict |
| V | Compare with PR, the base branch or both |
| G | Turn on **Review Merged-only files myself** |
| M | Mark the file reviewed and open the next file |
| N / P | Next / previous file |
| Cmd+Enter (Ctrl+Enter) | **Review and push…**: opens the confirmation, never pushes |
| Esc | Close the Conflicts view |

Opening a file focuses the first conflict that needs you, or the file's next action when none does. While focus is on the view's own controls (the **Compare with** switch, **Review Merged-only files myself** or the next action), A and U act on the conflict you were on last. Anywhere else, A uses the first conflict that needs you and has a proposal, and U undoes only the last A. When Gnosis moves focus itself, for example after a check finishes, U still undoes the last A. Shortcuts pause in text fields, in a conflict's editor and in the confirmation. The keyboard button in the summary row lists them on hover or focus, as does the keyboard shortcut overlay (?).

## Confirm and push

The confirmation is the only place that pushes. It names the author's branch and says that approvals may be dismissed if the repository requires it. It shows the final update in three groups, in the same diff as the Conflicts view, with Quiet off:

- **You decided** (open): every conflict you resolved. That is a Keep, **Use the proposal**, an edit of yours, or a file whose conflicts can't be told apart from the rest of its draft. A proposal nobody chose is never here: it can't reach the push. A note under each conflict says what you chose. A whole file's note says what produced it: your edit, the suggestion, structural merge or the proposal for moved code you used, or a remembered resolution. A file you changed with **Edit whole file** also lists every line you changed in it, those outside the conflicts too, such as "With Edit whole file you changed lines 1 and 14."
- **Merged for you** (collapsed): proposals that passed every check and that you didn't change. A Keep whose text is the same as the proposal is yours, and so is every conflict in a file you edited.
- **Arriving from main** (collapsed): the base branch's changes that didn't conflict. First its lines outside the conflicts in the conflicted files, and its renames of them, then the files Git merged on its own. A binary, empty or mode-only file says what changed, such as "Binary file changed", "Empty file added" or "Mode 100644 → 100755". A rename by the base branch shows only here: the other groups show the file at its new path. The list scrolls on its own, and a file's diff loads when it scrolls into view.

Each heading counts what it holds, such as "You decided · 2 conflicts in 1 file". The three diffs add up to the update. A file needs you while it needs a local merge tool, has a conflict marker left or isn't marked reviewed; a reviewed file without markers is yours. **Review and push…** opens the confirmation only when no file needs you. If one does, the confirmation shows no counts and Push stays off. A clean merge shows only **Arriving from main**, open.

Enter a commit message and select **Push merge commit**, or press Cmd+Enter (Ctrl+Enter on Windows and Linux) while it has focus. Enter alone never pushes, and Enter or Space on the button does nothing. The title and **Push merge commit** stay in view; only the diff between them scrolls.

After the push, the outcome names the updated branch, the merge commit, the files you resolved, and that checks restart. It also says how to undo: reset the branch to its previous commit, or use **Undo this update** (see [Undo an update](#undo-an-update)). **Done** closes the workspace.

If someone pushed to the branch after you started, the push is rejected and nothing is pushed. **Load latest changes** prepares the merge again on the new head. Conflicts whose text did not change keep your resolutions, and you review each file again. Other Git errors show plain copy, with the raw output under **Details**. A failed push is never resent; **Check again** only reads the branch.

### When the base branch moves

On a busy base branch, new commits land while you resolve. That alone does not block the push. When **Review and push…** or **Push merge commit** finds a newer base commit, Gnosis merges the PR head with it again, using the same fast preparation as opening the workspace, and moves your resolutions over:

- A conflict whose PR, base and ancestor text are unchanged keeps your result, whether you chose a side, edited it or accepted a suggestion. Edits you made around the conflicts are kept with a text merge.
- A file that conflicted before but now merges cleanly takes Git's clean result.
- **No new conflicts:** the preview or push goes ahead. The confirmation or the outcome says in one line that the base branch moved and the merge includes its latest changes.
- **New conflicts:** nothing is pushed. The workspace returns to the files, opens the first file with a new conflict, and says how many conflicts are new. Only those conflicts are open; files without new conflicts stay **Reviewed**.

If the base branch keeps moving, Gnosis tries three times and then asks you to try again. The push lease still checks the exact PR head, so a commit someone pushed to the PR in the meantime is never overwritten.

### Undo an update

While your merge commit is still the head of the PR branch, the PR header says "Merged main into this PR". The undo shows there, in the workspace's outcome, and in the workspace when you open it again and the PR merges cleanly. It is offered only while Gnosis still has the draft you pushed: after a fresh preparation, for example when main brought new conflicts, there are no choices to return to.

**Undo this update** is off for every repository. To turn it on, open the repository's settings and select **Allow undoing a conflict update with a force push**. Some teams forbid force pushes on shared branches; leave it off for those repositories. When it is off, Gnosis shows **How to undo this update**, which opens this section, and refuses the undo in the main process too.

When it is on, **Undo this update** opens a confirmation. The confirmation names the branch and says that the undo rewrites the branch's history. Cancel has focus. Enter alone never pushes, and Enter or Space on the push button does nothing. Select the button, or press Cmd+Enter (Ctrl+Enter on Windows and Linux) while it has focus.

Gnosis then reads the branch from the remote, which is the only head it trusts, and the PR from GitHub, for whether it is still open. It pushes the previous head back with `git push --force-with-lease=<branch>:<merge commit> <previous head>:<branch>`. It uses the same sign-in and push path as the update. The undo is refused, and nothing changes, when:

- someone pushed to the branch after the merge commit, or CI added a commit. The lease refuses this too, if the commit arrives during the undo.
- the PR is merged or closed, or its branch was deleted. Gnosis checks this before the branch head, so a merged PR never reads as "someone pushed".
- a restack of the dependent PRs is prepared, paused or pushed: it builds on the merge commit. Undo for a restack is not supported.
- GitHub refuses the force push, for example on a protected branch. Gnosis shows GitHub's message.

A refusal says what happened and links this section. Gnosis gives no commands to paste. When GitHub refused the force push, it asks you to have the PR's author, or someone who can push to the repository, reset the branch to the previous commit. When commits landed after the merge commit, a reset would remove them too, and the refusal says so.

After the undo, the draft returns to editing with your choices and edits. Fix what you need, then select **Review and push…** again. A failed undo is never resent. If the connection was lost, open the PR again, or select **Undo this update** again: Gnosis reads the branch on the remote, not GitHub's PR, which can lag. At the previous commit, the undo landed and Gnosis finishes it. At the merge commit, it never did. If Gnosis can't read the branch, or the branch is at another commit, the workspace says which, keeps your draft and offers no undo. **Keep my resolutions and start over** prepares the merge again on the branch as it is now and carries your choices over; **Discard** removes the draft. Neither pushes anything. Background preparation never replaces a draft while an undo is unsettled.

To undo by hand, the safe way is the same reset, by someone allowed to force-push the PR's branch: `git push --force-with-lease=<branch>:<merge commit> <head repository> <previous head>:<branch>`. The outcome shows both commits.

Reverting the merge commit (`git revert -m 1 <merge commit>`) avoids the force push, but take care. The revert makes the PR undo the changes the merge brought in from the base branch, so merging the PR afterwards would remove them from the base branch. Merging the base branch into the PR again does not bring them back, and Gnosis can't prepare that merge for you. Revert the revert before you merge the base branch again.

## Other states

- **Already up to date:** the PR branch already contains the base branch. There is nothing to merge.
- **No conflicts to resolve:** Git merges cleanly. **Review and push…** opens the confirmation.
- **The PR changed:** someone pushed to the PR branch, or the PR now targets another base branch. The draft cannot be pushed. **Load latest changes** prepares the merge again and keeps resolutions that still apply. New base commits alone do not make a draft stale.
- **Preparing:** progress shows inline. After about five seconds the workspace says that you can close the tab and preparation continues in Activity, where it can also be cancelled.
- **Preparation failed:** the workspace says that nothing was changed and offers **Try again**. When it knows the PR's branches, it also gives the commands for a merge on your computer (**Copy commands**).

## Restack dependent PRs

After the push, a stack can restack the PRs above this one. Each PR is replayed onto its updated parent, one commit at a time. When a commit conflicts, Gnosis runs the same steps as a fresh merge: your remembered resolutions, structural merge with its rules (both sides' additions, the same change on both sides, a moved function), your earlier choices for a conflict with the same text, then the checks. A commit whose every conflict is Merged by the checks, or settled by a choice of yours, is replayed without stopping.

The restack pauses only on a conflict in Check or Decide. A paused restack uses the same conflict view and the same words (Merged, Check, Decide, **Conflicts left**), with **Updated parent** and **This PR** as the versions: the same diff, cards, line marks and **Edit** in place. Its switch reads **Compare with: Parent · This PR · both**. Merged conflicts in a paused file show as Merged. A choice you make in a pause is kept for the same conflict when you select **Prepare again**.

A PR update whose replay had no conflict, or whose every conflict the checks merged, says "Merged and checked · No review needed" (or "Replayed cleanly") and needs no tick. Every other update has its **Reviewed** checkbox at its header: one that paused, used a remembered resolution, carried a choice of yours, or recreated a merge commit. A recreated merge commit can lose what the original merge added even when Git reports no conflict, so the update says "Recreated 1 merge commit; check that nothing they added was lost." Those are your decisions, never Merged. Continue stays disabled, with the reason beside it, until each of those updates is reviewed. All branches are pushed together in one atomic push, or none are.

### Preview the cascade

When other PRs stack on this one, Gnosis checks the stack before you push. Once every file is reviewed, it replays the dependent PRs onto the merge commit you would push, with the same steps as the restack, and the confirmation says what it found: "Resolving #101 also settles #102 and #103. #104 has 1 new conflict." Under the sentence, each PR has one line: it replays cleanly, its conflicts are merged and checked, your choices settle it, or it has new conflicts to check or decide. A PR above one with new conflicts is checked after it. A line also says when the replay recreates a merge commit, and whether the restack will ask for the update's Reviewed tick.

The preview is a dry run. The merge commit is made only on your computer, the replay runs in a private worktree that is then removed, and no branch, ref or remembered resolution changes. It never changes what needs review: the restack after the push decides again. "Checking the stack…" shows while it runs. It runs in the background, once per draft version: a change to the draft, or any request of yours, stops it, and it runs again for the new version. On battery power it waits until the computer is on power again. It uses a private copy of the resolution memory, so it never delays your work on other PRs. If it can't check the stack, the confirmation says why and offers **Check again**.

## Supported conflicts

This version handles regular UTF-8 text files with a common ancestor and both branch versions. Binary, rename/delete, file-mode and repository-structure conflicts require a local merge tool. The workspace explains unsupported files and prevents publication until all conflicts can be resolved. Limits are 100 conflicted files, 1 MB per file version, and 12 MB of combined conflict text.

Git 2.40 or newer must be installed and available to the app: preparation runs `git merge-tree --merge-base`. With an older Git, Resolve conflicts stops before it starts and says which version it found. Mergiraf 0.20.0 is bundled. Project tests are **not** run, apart from the opt-in type check above: agents receive the supplied ancestor, branch versions, current draft and PR context, without a checkout or test runner. The confirmation and proposal notes state this limitation.

## Storage and publication

All network, Git, model and disk work runs in Electron's backend. The renderer receives bounded text and parsed preview metadata. Editor code loads only when the workspace opens.

Drafts use the existing SQLite app-data store, scoped by GitHub account and PR URL. They are saved work, so clearing the GitHub cache does not delete them. No user checkout is created or changed.

Preparation asks GitHub for the merge base, then fetches only three commits (head, base and merge base) with `--depth=1 --filter=blob:none`. `git merge-tree --merge-base` merges them without history. The commits go into one bare repository per account and base repository, `userData/conflict-objects/stores/<hash>`, so a second PR in the same repository fetches only its new commits. Each PR keeps a small private repository under `userData/conflict-objects/sessions/<account-and-PR-hash>`. It borrows the store's objects through Git alternates, lists the three commits as shallow, and holds no branch refs. The store keeps one set of refs per session (`refs/gnosis/<session-hash>/…`), so its objects are never pruned while a session uses them. Fetches and ref updates in a store run one at a time. If a repository is linked in **Settings → Local clones**, its object directory is added as a read-only alternate, so commits that are already on disk are not downloaded. Gnosis finds that directory without running Git in the clone and never writes to it. File versions that the merge needs arrive on demand, as before.

If GitHub does not return a merge base, or a shallow fetch or merge fails, preparation falls back to the previous path: the whole history of both commits, without blobs, in the session's own repository. When there is one merge base, both paths label the common ancestor in conflict markers with the same 12-character abbreviation, so they write identical results. Restacking dependent PRs needs history. It fetches the full history into the session repository first, which costs what every preparation cost before.

On startup, Gnosis removes cache directories that no saved session needs: discarded sessions, published sessions without a paused or prepared restack, and full-history caches from earlier versions. A draft whose cache was removed rebuilds its merge from the shared store when it is previewed or published, and checks that the result is the same tree. A store is removed when no session borrows from it. The resolution memory (`conflict-objects/resolution-memory`) is not changed.

### Conflict resolution stats

**Settings → Diagnostics → Conflict resolution stats** counts how the buckets fare, so a later version can decide whether verified Merged conflicts may skip review by default. Until then, **Review Merged-only files myself** in the summary row decides it per repository: on (the default), you mark every file reviewed; off, a file whose conflicts are all Merged is marked reviewed for you. Nothing changes a default yet. For Merged, Check and Decide it counts the conflicts shown, accepted as is, undone, and changed to another option. It also counts the sessions started, started over and pushed, and shows the Merged undo rate. **Reset** sets every count to zero. Conflicts counted as shown before a reset no longer count as accepted, undone or changed; they count as shown again the next time you open them. While saved data is still loading, Reset is refused.

- **Shown:** each conflict of a fresh preparation that you open. Its bucket is saved with the draft, per conflict, so a reopen does not count it again. Load latest changes counts only the conflicts that changed, and it never counts as a new session.
- **Accepted as is:** a conflict pushed with its proposal unchanged: its text is the proposal's and you did not choose a Keep for it. A result edited around the conflicts counts nothing. A whole-file proposal pushed as proposed counts its conflicts in Check.
- **Undone:** **Decide myself** or **Remove proposal**, which take a proposal out of the draft. Undoing your own Keep is not counted. Decide has no proposal, so its accepted and undone columns show "—".
- **Changed to another option:** a Keep over the proposal, another Keep, or the proposal again after a Keep.
- Undone and changed count at most once per conflict. The main process saves that on the draft, so another window or a restart does not count a conflict twice.

The stats are counts only, one record for the app in the local app-data store. There are no file contents, paths, file names, PR names or accounts, and nothing is sent anywhere. A count is written in the background and never delays Undo, Start over or Push. Restacks are not counted.

### Preparation in the background

When GitHub reports conflicts on a PR you wrote or starred, or on a PR whose page you open, Gnosis prepares it in the background, one PR at a time: the same fetch, merge, earlier resolutions, structural merge and checks as **Resolve conflicts**. Nothing is pushed. The PR's readiness line then says what is waiting, such as "3 files have conflicts. 7 of 9 conflicts are merged and checked. 2 need you.", or "Checking 3 files…" while it runs. When every conflict is merged and checked, the action reads **Review and push…**. If you can't push to the branch, the line says so and nothing is prepared. Opening the conflicts reuses the background draft while the PR head is the same, and the draft becomes yours. A new head or a clean merge removes it. Gnosis keeps the 8 newest background drafts, for at most a week, and removes the rest with their caches. Nothing starts on battery power, and a running preparation stops until the computer is on power again. Metered networks are not detected.

The checks run in the main process, in a worker thread, with the tree-sitter grammars the app ships. Each file's result is saved with the draft.

Mergiraf receives temporary files that Gnosis deletes after the operation. Upstream Mergiraf also retains a local attempt cache, capped at 128 attempts, in its platform application-data directory. This cache is shared with standalone Mergiraf; Gnosis does not delete it. The bundled executable, matching upstream source archive, license and build directions are under the app's `Resources/mergiraf` directory.

Preview and publish recheck account, permissions, repository, branch names, and both revisions. A new PR head or base branch blocks publication; a new base commit is merged again as described above. The merge commit has the original PR head as its first parent and the base commit it was merged with as its second. An exact-head Git push lease rejects concurrent PR updates. Protected-branch rules still apply. Publication cannot be cancelled once confirmed; reopening reconciles a successful push if its response or local status write was interrupted.

The preparation reads the live target branch tip (`baseRef.target.oid`), not the PR's historical `baseRefOid` snapshot. If Git can merge it cleanly, Gnosis says **No conflicts to resolve** and offers **Review and push…**. If the PR already contains that tip, Gnosis says that the branch already includes the base and prevents an unnecessary merge commit. Neither state means that Gnosis pushed anything.

## When both sides add at one place

When both sides insert whole definitions at the same place, Gnosis proposes both, the PR's first. That proposal is **Merged** only when the structural merge wrote it and Gnosis can prove the order of the two insertions can't change what the program does. Every other such proposal is **Check**. The proof is per kind of node, from the syntax tree of the result:

- Plain methods of a class, impl or interface (Go: methods with a receiver), without decorators, annotations or attributes. Calls find a method by its name.
- TypeScript interface and type-literal members. They are types only.
- Go, Rust and Java imports of one kind, and plain C# `using` lines. These languages don't run code when they import.
- The keys of `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies` in `package.json`. Package managers read these lists as sets of names. See also known JSON files below.

For every kind, each side must add at least one node, and no name may be added twice. Nothing that attaches to the next node may stand just before the insertion, or at the end of a side's lines, because it would attach to whichever side comes first. That includes decorators and attributes, doc comments (`/** … */`, `///`), and directive comments such as `// @ts-ignore`, `// @ts-expect-error`, `// eslint-disable-next-line`, `// nolint`, `# noqa`, `# type: ignore` and `//go:` lines.

Each kind below has its own proof. A case that the proof does not cover stays in Check.

**TypeScript type imports.** An import runs its module, and modules run in the order they are imported. Nothing in a syntax tree shows that a module has no side effects, such as a polyfill or a registration. So JavaScript, TypeScript and Python imports are never order-free in general, and they stay in Check. The exception is `import type …`: TypeScript erases it whole from the output, also with `verbatimModuleSyntax`, so it runs nothing. Both sides' imports must all be `import type`, and they must bind different names. `import { type A } from './a'` is not an exception: it can leave `import {} from './a'`, which still runs the module.

**Known JSON files.** A JSON object has no order of its own, but the tool that reads it can read the keys in order. Node matches `exports` in order, `npm-run-all` runs `scripts` globs in order, jest tries `moduleNameMapper` in order, and TypeScript picks the `compilerOptions.paths` pattern with the longest prefix before `*`, and the first one between two of the same length. So keys are order-free only in known files, in top-level objects that their tool reads by key:

- `package.json`: the four dependency lists, `peerDependenciesMeta` (per package) and `engines` (per tool).
- `tsconfig.json`, `tsconfig.<name>.json` and `jsconfig.json`: `compilerOptions` (per option). An object inside it, such as `paths`, is not covered.

Every key in the object, old and new, must be different, and every child must be a key: a comment in the object stays in Check.

**What stays in Check, and why.** Each of these kinds was checked, and its order can change what the program does:

- TypeScript and JavaScript enums and objects: `Object.keys`, `Object.values`, `JSON.stringify` and `for…in` read keys in insertion order. A numeric enum's reverse mapping keeps the last member with a value.
- C# enums: reflection (`GetFields`) returns members in declaration order in practice, and code that fills a list from it shows that order.
- Java enums: `values()`, `ordinal()`, `compareTo`, `EnumSet` and `EnumMap` follow the order, and JPA stores the ordinal by default.
- Python enums and dicts: iteration follows the definition order, `auto()` and aliases depend on it, and a dict walked for the first match runs the first key that matches.
- Rust enum variants and struct fields. Their order matters through implicit discriminants (which `as` casts read), the drop order of fields, and derives that read the order, such as `PartialOrd`, `Ord`, `Hash`, `Debug` and serde. A proof would have to show that every derive on the item is a std one that ignores the order. A check of one file can't show that: a crate root (`lib.rs` or `main.rs`) can bring in another crate's macros with `#[macro_use] extern crate`, under the same names as the std derives, for every file in the crate.
- Go struct fields: `encoding/json`, `fmt`, `encoding/binary`, `reflect` and positional literals follow the order. Java and C# fields: initializers run in order, and serializers follow the order. Python dataclass fields: the order is the order of `__init__`'s parameters.
- List and array items: the order is the value.
- Match arms and switch cases: an arm placed first wins when two arms can match, and a case without `break` or `return` falls through to the next one in JavaScript, TypeScript and Java. Arms with different literals, no guards and no fall-through would be order-free. But the structural merge never writes such a union, and Gnosis's own proposal to keep both sides is never Merged, so they stay in Check. Python's `match` also calls the subject's `__eq__`, which can match more than one literal.
- Go `const` blocks: `iota` and a spec without a value follow the order, and Gnosis's own union is never Merged.
- YAML keys: Gnosis doesn't know which tool reads the file.

## Testing the resolvers

The conflict lab (`tests/fixtures/conflicts`, `npm run conflict-lab`) runs real conflicts through the conflict service and checks the bucket of each conflict. Its README describes the cases and the generated matrix.

The resolver audit checks the checks. Each resolver and rule runs over the lab's cases as the service runs it: Mergiraf, unions of both sides' additions, the PR's version of a change both sides made, the rule for a side that only reformatted, earlier resolutions (each case's known-correct resolution, replayed as rerere would replay it), whole-file proposals and the move rule's proposals (`moved`, also run without structural merge). Each result that passes the checks is then changed in one wrong way at a time:

| Mutation | What changes |
| --- | --- |
| `drop-definition` | A whole definition in the result is removed. |
| `duplicate-definition` | A whole definition is repeated after itself. |
| `broken-parse` | A line that does not parse is inserted. |
| `drop-pr-line`, `drop-main-line` | One line from the PR or from main is removed, a line that side added first. |
| `swap-order` | Two lines of one function body, both from one side, change places. |
| `duplicate-unit` | A one-line unit that one side added, such as an enum variant, a field, an import or a key, is repeated after itself. |
| `swap-units` | Two lines that one side added together change places. The two sides' additions may change places; one side's own may not. |
| `change-context` | Around a conflict Merged as order-free, the file changes on all three sides so that the proof no longer holds: type imports become value imports, or a known JSON file gets another name. The conflict must not stay Merged. |
| `interleave-sides` | A line only one side added moves inside the other side's added lines, or past them. |
| `cross-anchor` | A line one side changed moves past lines the other side inserted next to it, before or after it in the ancestor. |
| `change-number`, `change-string` | A number or a string in the result changes. |
| `touch-outside` | A number or a name that is not a keyword changes on a line next to the conflict, outside it, in the resolver's whole output. The output is then mapped onto Git's conflicts again. |

No mutation may end Merged, and a whole-file proposal may not pass its checks. A union is never Merged; the audit still counts a mutation the checks would not catch (`held`). An earlier resolution is your own resolution of the same conflict, so it may drop a side, reorder, repeat or edit lines on purpose (`own`). It is held only to parsing, no duplicated definition and no text outside the conflict.

```
npm run conflict-resolver-audit                 # the fixtures and one matrix case per pattern and language
npm run conflict-resolver-audit -- --all        # the whole matrix (about 75 s)
npm run conflict-resolver-audit -- --only ts-   # cases whose name contains "ts-"
```

It prints a table of resolver × mutation (caught, held, own, escaped), which check caught each mutation, and each escape with its case, file, conflict and mutated text. `npm test` runs the sample (`tests/conflict-resolver-audit.test.ts`, about 10 s), so CI runs it on every push. It needs Mergiraf (`npm run prepare:mergiraf`) and skips without it. When the audit finds an escape, fix the check so that it fails closed, and add the case to the lab.
