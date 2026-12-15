# PRs, stacks and review submission

[Ink design system](../../DESIGN.md) · [Product principles](../../PRODUCT.md)

## Stack status

The Pull requests heading shows the count and dependency direction. Group rerun and Continue review controls together on the right; wrap them together on smaller screens. Keep all actions directly visible. Ready stacks omit the merge-action panel. Standard healthy rows fit at least five complete groups at 1280×800 and two at 900×600 while retaining labels and readable type.

A stack summary has one merge verdict above the dependency list. The list is a table bounded at 80rem, so its columns stay near the titles on wide windows. Each row shares fixed Review / Checks / Branch tracks, named once in a column header, on the same line as the PR's state icon, number and title.

A quiet second line carries the branch, the base only when the spine does not already show it (the bottom PR, or a non-adjacent parent), and viewed files as a small 40px bar with the count. Remedies follow under the row. Defaults stay quiet: no review decision and an up-to-date branch show a muted dash with accessible text, passing checks show the passed count without the skipped tally, and an optional update shows only "N behind".

Words and color are reserved for states that need action. Merged and closed PRs recede: a muted title, one Merged or Closed label across the status columns, and no details disclosure. The list heading summarises merged PRs, PRs needing attention, and files viewed in open PRs. Below 760px of list width, the strip moves under the title in three equal tracks with visible labels.

Confirmed blockers use red; non-blocking check problems use amber. Optional updates and skipped checks use muted text.

Checks follow new attempts on the displayed commit automatically. A new commit requires an explicit switch. After a rerun request, label old output as the previous attempt until GitHub reports new results. Background allowance pauses are informational and show the automatic retry time. Refreshing one PR must not refresh the full stack.

### Blockers and available actions

A compact “To merge this stack” action panel groups required actions and links to the affected PR overviews, ordered base first within each group. Drafts have a one-click “Mark all ready” action with inline progress and partial-failure recovery. It changes only draft status, and retains the existing permission and revision guards.

Show each blocker and its remedy in the PR row without expansion. Name required check failures; separate running checks as waiting. Keep optional check results outside the required-action list. Expand a row for supporting check details. Show separate timestamps for merge requirements and check results, including missing or delayed results; when both were read at the same time and neither is stale or delayed, the header says "Merge status checked …" once and its tooltip keeps both times.

Remedy and plan links use primary ink without an underline at rest, underlined on hover. Permission reads start on action, with the existing confirmation and revision checks. Ready rows omit redundant details. Below 620px of content width, the status strip becomes a vertical label/value list.

The stack rail in a stacked PR's details column keeps its separate navigation layout.

Keep the review decision and Review PR action in the persistent header. The merge status opens a popover with Draft, Auto-merge and Update, including merge and rebase choices. Keep permission refresh in the PR actions menu. Preserve each action's guards and confirmation. Expose Resolve conflicts when applicable. In Conversation, expand the same decision to show freshness and actionable blockers. Omit prose that only repeats a ready verdict.

### Persistent header and evidence

**The Stable Header Rule.** Every PR and stack tab shares a title row with a 19px title, status, compact review trail and queue navigation. The second row holds tabs and review actions. On stacks the active diff owns the submission target, separate from the whole-stack merge action. Switching tabs, loading a tab, or opening chat never moves, resizes, or hides any of it; only the active tab indicator and the content below the tabs change.

No tab compacts the header. Tab labels reserve their semibold width so selection does not shift later tabs. On Changes, the header keeps the review-action space while the Changes toolbar shows the same controls for the loaded diff. On other tabs, Pending comments and the review dialog open in a bounded panel directly below the tabs.

At heights of 500px or less, every tab scrolls the whole page in the same way. `npm run test:browser:docker -- --header-stability` checks this.

Show check, review, and discussion summaries once below the merge decision. The checks summary opens Checks; the review and discussion summaries expand details and move focus to the evidence heading. Unknown checks use an uncertainty icon. Normal sync boilerplate stays quiet, but unavailable, stale, or delayed results remain explicit. Discussions load only on expansion. The icon refresh control has an accessible name.

### Description and stack rail

Follow with the author description and the details column (300px when wide, 260px from 1101px to 1400px, a compact strip at 1100px and below). Put change size beside Author description as a link to Changes. Saved AI briefings lead the band, open, above the merge status, and remain explicitly labelled; the reader can fold them.

A PR in a stack shows the stack rail at the top of the metadata column, always open ([StackRail](../../components/StackRail.tsx), [lib/stack-rail.ts](../../lib/stack-rail.ts)): a list with one node per PR, the top of the stack first, on a 1px `border` spine that ends at the base branch as a hollow node in the code face.

A node is a button: the PR's state icon, `#number`, its status marks on the right, and the title on one truncated line with the full title as its tooltip. The marks are 13px icons in their status colour, never colour alone: checks use the check-summary icons (CircleAlert, Clock3, CircleCheck), the review UserCheck (approved), UserX (changes requested) or Hourglass (waiting on your review), and conflicts the conflict icon; each has its words as the tooltip, and the node's accessible name carries all of them.

Merged and closed PRs show only that word and a muted title. The shown PR has the `accent` surface, a ring on its node and a primary "Current"; any other node opens its PR as the header's stack menu does, and Stack overview opens the stack. The marks come from the status Gnosis already holds for each PR's head; a status nobody read is left out.

Below the Checks block, "N files changed" lists the PR's files by kind of work ([FileCategories](../../components/FileCategories.tsx), [lib/file-categories.ts](../../lib/file-categories.ts)): Implementation, Tests, Agent guidance, Documentation, Build & dependencies, and Generated & lockfiles, which carries a muted "Skip reading" tag.

Each row is a disclosure with its file count and `DiffStats` lined up on the right; open, it lists its files, each opening in Changes. The Checks block is one compact link into the Checks tab, never a summary of its own: the one checks model ("1 of 5 passed · 3 failing · 1 running · 1 skipped or neutral", `checkTallyText` in [lib/pr-checks.ts](../../lib/pr-checks.ts); skipped and neutral checks are listed but not counted against the PR), with its tone's icon, and the evidence line below it leaves out its own checks summary; the branches line adds "Up to date with main" or "N commits behind main" when the status read says so.

In the narrow strip above the timeline (≤1100px), the stack rail and the file list fold to one short line each ("Stack · #121, 2 of 3 from the base", "11 files changed", with the mix as its tooltip) that opens in place. Folded, they move to the end of the strip at their own width, so they share a row; the checks link and the base line show only beside the timeline, and the strip keeps the evidence line's checks summary, which says the same tally.

The description starts in view. A file list that cannot be read says why, with Retry. Below 850px of available content width, metadata follows the description. Keep the existing prose scale, semantic colors, and shared page frame. Stack summaries lead with the dependency list, which already shows review, check, and branch status for each PR.

Detailed GitHub evidence follows that list, before the stack briefing. Use the existing 24px stack section gap without additional evidence margins. Expanding the disclosure must not shift the dependency rows above it.

## Merge state

**One merge state.** A PR's merge state shows once as a summary, the header's chip; the Conversation band's readiness is its expanded form, and the chip's popover holds the same reasons with the checks. Every count of a PR's checks (the popover, the Checks tab's badge, the sidebar's link and the Checks list) comes from one tally of the checks read for the head, or of the status read's rollup before it, counted the same way: the badge is the tally's failing count.

Unknown never reads as ready: no status, a stale one or GitHub's UNKNOWN stays muted and not ready.

## Stack merge guidance

Stack merge guidance separates confirmed blockers from missing or stale merge status. Its heading names the number of blocking PRs, or uses a neutral question icon for unconfirmed status. Show a confirmed-ready count, concrete reasons beside titled PR links, and a Refresh merge status action for incomplete evidence. List known blockers before uncertain information. If all unknown PRs share the same reason, state it once. Never present missing merge information as a confirmed blocker.

## Submit review

Keep the PR title, repository, number and revision visible in the right drawer. A single workspace owns the review. Moving between tabs or inspecting a different stack member keeps the original destination. Pin the decision and message labels to their controls, and keep the footer visible while the drafts scroll.

Each draft shows the file, side and line range. Selecting its location opens Changes at the captured revision. The matching annotation leads back to the same draft. In compact workspaces, give the review and code the full available width in turn, with Return to review above the code. Keep the message, decision and unfinished edits across that round trip.

## Action plans

[StepCard](../../components/StepCard.tsx) shows the plan for a PR action with several consequential steps before anything runs: stack merges, conflict resolution, and restacks. A single PR merge, branch update, or draft change keeps its one confirmation. The title sits beside a quiet `n / N` pill; each step has a status icon, a label, and one muted detail line, and the current step uses the `secondary` surface.

Status is also given as text. Errors appear in the failing step with a retry that only reads again; writes are never resent. Skip appears only on optional steps, such as restacking dependents before it starts. Enter continues ordinary steps; a push or merge needs its own button. Step changes move focus to the step and are announced politely.

Resolve conflicts has no step rail: one summary sentence and the footer count say where you are, and its confirmation card hides its own list and pill, keeping the title and Push in view while the diff scrolls. The shape follows Beautiful UI's Approval Card (MIT); no code is copied.

## Commit inspection

Commit inspection shows the selected commit title, author, hash, and full message before its file diffs in one scroll surface. Preserve authored whitespace and plain text. Ranges show each message in chronological order; only secondary commit metadata is collapsed. The sidebar keeps compact commit titles and aligned metadata, exposes the full selected title, and fills the sidebar when Changed files is collapsed. File jumps and restored positions account for the measured message height.
