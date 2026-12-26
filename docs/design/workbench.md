# Queue, Triage and background work

[Ink design system](../../DESIGN.md) · [Product principles](../../PRODUCT.md)

## Action groups and counts

**One vocabulary.** Work is sorted into six buckets, named the same everywhere: the Overview, Triage's groups, the queue's views and Group by Action, the sidebar, the menu bar, notifications and Help ("What needs you", in [WorkbenchHelp](../../components/WorkbenchHelp.tsx)). Each bucket has one verb, and a row's action button says that verb:

| Bucket | Holds | Row verb |
| --- | --- | --- |
| **To review** | Review requests and PRs that changed since your review | Review, or Re-review |
| **To reply** | Your PRs with requested changes or comments waiting on your answer | Reply |
| **To fix** | Your PRs with failing checks, conflicts, or a base to move onto | Fix (Rerun failed checks… when a rerun is the fix) |
| **Ready to merge** | Approved PRs GitHub lets you merge | Merge |
| **Waiting on others** | Your PRs that wait on a reviewer or on checks | Remind |
| **To decide** | PRs failing, never approved or idle for over a week | Decide (Close PR, Snooze) |

**Next up** is the shortlist drawn from them, and leads the Overview and Triage. The Overview's **Waiting on you** is To review and To reply grouped by the person who waits, the mirror of Waiting on others. Triage lists Next up, then the rest of the work under its bucket (Ready to merge, To reply, To review, To fix), then To decide, open steps only (and steps waiting on a rerun or branch update), so each count is its rows (To decide folded says "5 of 9"); what was handled today folds under **Handled today** at the bottom; it never says "More to do".

Group by Action adds two groups no bucket holds: **Mergeable, idle or unapproved** (mergeable but not approved, or untouched for 3 days) and **No action needed**. The menu bar's groups are To review, To reply, To fix and Ready to merge, and its running AI work is **Running tasks**, never "In progress".

A second review is **Re-review**; a PR that changed after its explanation is **Changed since explanation**; comments not yet sent are **Pending comments**. Never "Parked", "Answer", "Other" or "Quick wins" in the interface.

### Triage badges and shortcuts

A Triage row carries at most two badges on a third line, in words, never colour alone ([lib/triage-badges.ts](../../lib/triage-badges.ts)), in this order: **Updated · N rewritten** (or **Updated since you read** when the reader is further behind), the queue's words for an explanation update of the PR's head the reader has not opened; **Explanation ready**, a saved explanation for the PR's head never opened (an explanation of an older head shows none); and **Partly viewed · 3 of 8 files**.

The explanation's badge is the accent badge and Partly viewed a neutral outline, never the diff hues. The line never wraps: the first badge keeps its width, and a second that does not fit loses its end first, so its word stays.

A letter means one thing on the Overview and in Triage: **R** reminds, **C** closes a PR (always through its confirmation), **Z** snoozes, and **A** runs the row's action on the Overview and approves in Triage. A never closes or reminds.

### Briefings, explanations and counts

**AI output has two nouns.** A **Briefing** is short and automatic: a few lines on what a PR or stack changes, run in the background within the daily limit. An **Explanation** is detailed and on demand: sections beside their code, generated from the Explanation tab or ⌘K "Generate explanation…".

Nothing else names AI output: no "AI review", "summary" or "PR overview". A PR's first tab is **Conversation** (the description, the timeline and the details; its briefing leads it, labelled as AI); Triage's button to it is **Open PR** (O), and the queue drawer's is **Open PR** or **Open stack**.

The queue header's button that takes a link is **Open PR by URL**, and its form submits with **Open this PR**. Changes' toolbar says **Hidden** with the lines it hides ("312 lines", "none"), never a bare "Hidden 0"; it opens the Hidden list and the noise switches. The explanation option that cuts large changes by section is **Split large changes by section**; it needs Settings' **Write sections in parallel**.

Counts come from one selector each, in rows with a stack once: a sidebar badge and a view button show the section's total, whatever transient filters (search, repositories, unread, the Filters panel) are set (`sectionTotal`); the list's "N of M items" shows the filtered N of that same M. The Overview tab, the Triage tab and the sidebar's Triage badge show Triage's open steps.

### Navigation groups and shortcuts

Queue navigation groups Reviews, Local work, Saved views, and Tools with independent disclosure controls. Reviews lists Triage first, the place to start, then Overview, Review queue, Starred, Stacks and Saved reviews. To review, To reply and Changed since explanation are views of the Review queue, a row of buttons in its description's place with their counts; their routes, deep links, saved tabs and command palette entries are unchanged.

Tools › Review a local diff… opens the local diff dialog, whose fields share the boxed field style. It is part of the app frame: opening a PR, stack, worktree or saved review keeps it beside the page. Remember section preferences and the queue pages' collapsed state (expanded by default) locally ([lib/sidebar-layout.ts](../../lib/sidebar-layout.ts)).

Subject pages always open on the rail; expanding it there is never saved. Expanded on a subject page, the sidebar floats over the page, which keeps the rail's width, so diff and explanation widths never change while the reader looks; choosing a destination, Escape, a click on the page, or focus leaving it closes it.

Choosing a destination from a subject goes there directly and records history; choosing the list the subject came from brings it back with its filters, scroll and selection. A folded group retains the current destination label. The icon rail keeps direct review/tool destinations with hover and focus labels and their counts as small badges (none for zero); saved views and Local work each open one named list.

Local work polls only while its list is on screen, never for the rail. One scroll surface accommodates long view lists, with tools at the bottom when space permits. Narrow windows use an anchored navigation panel with Escape dismissal and focus restoration. Folding never refreshes GitHub data.

The queue sidebar toggles with Command+Backslash on macOS and Control+Backslash elsewhere. Show this in the toggle tooltip and Help. Use a short fade, resize, and reveal transition; keep reduced-motion toggles instant and cancel interrupted motion. On narrow windows, the shortcut opens or closes the navigation panel.

## Overview

The Overview ([OverviewPage](../../components/OverviewPage.tsx)) follows Triage in the sidebar. It shows what needs attention across repositories. The header has one 12px muted status line, "Updated 9m ago · checking 28 PRs" ("N not checked" when no read is in flight; "Updating…" while a sync that is over 10 minutes behind runs), and the refresh button.

When GitHub reads fail, the notice that the page shows saved data links to Activity; other failures stay in the title bar. Under the title, a briefing sentence in 16px foreground text counts from the sections below it, never apart from them: who is waiting on your reply (at most two people), reviews and re-reviews with their stacks spelled out, approved merges, merges without review, fixes by reason, and decisions: "7 re-reviews (6 in one stack) are waiting on you. 10 PRs can merge without review, 14 have failing checks, 4 have conflicts, and 1 needs to move. 7 PRs need a decision." Each number is an underlined text link that opens the groups holding its rows, marks them with the accent surface for a moment and focuses the first.

With nothing to do it says "Nothing needs you right now.", and mentions Waiting on others. It is built with no model call; it is plain text, and count changes are announced once by a separate polite region.

Below the briefing, a 13px muted "Since yesterday" line says what changed since the last visit: merges, new review requests, who replied, and checks that turned red or green ("Since yesterday: 3 merged · 2 new review requests · owen and lena replied · checks failed on 1, passed on 2"); with nothing new it says "Nothing new since yesterday".

The page is a morning page of headed lists, not cards: each section has an 18px semibold heading (the section-title step) with its muted count inline and a hairline under it, then single-line rows that fill with the secondary surface on hover. **Next up** leads, full width: at most five rows, by tier (people blocked on you, then approved and passing merges, then fixes on your PRs) and, within a tier, by an internal effort rank, what a step unblocks, then age.

A merge nobody reviewed is never a row: a quiet line under the rows counts them ("10 ready to merge without review ›") and opens the queue at Merge. Each row has a muted one-line why and one visible action. The page shows no time estimates. **Waiting on you** and **Waiting on others** follow, full width: people and blockers as rows with a chevron that expands to their PRs ("lena · 2 PRs · oldest 4 d"); a requested reviewer has a Nudge button, and "You" links to Fix in the queue.

Waiting on you points at the Next up rows that hold its PRs, as a link ("#377 and #37286’s stack (6 PRs) are in Next up ↑"). Stacks are one line each by default ("Launcher i18n · seed-launcher · 5 PRs · #379 has conflicts") with one action; Enter or a click expands the chain, and expanded stacks are remembered.

A stack whose step is a Next up row says "next step in Next up ↑" instead of a second action; a base nobody reviewed, or without checks, opens rather than merges. Chain rows say `repo#number` when stacks from several repositories are on the page. **To decide** comes last, with a heading in full ink like the others: PRs failing, never approved or idle for over a week, whose Close PR is a ghost button in muted ink at full contrast, never faded with opacity, which reads as disabled (Snooze is in the row menu and on Z); it lists six, then "Show N more".

Nudge and Close PR confirm in the merge dialog style; Close PR uses the destructive button, takes an optional comment and says the PR can be reopened. Each section is a labelled region with one roving tab stop: Tab moves between sections, j/k and the arrows within one; Enter opens a PR or expands a person or stack, A runs the row's action, R reminds, C closes a PR (To decide), Z snoozes and Shift+F10 opens the menu.

The unread dot marks a PR whose own state changed since the last visit, never one that was only unopened or loaded late; titles stay at their weight. Sections come from [lib/morning.ts](../../lib/morning.ts) over the lanes of [lib/overview.ts](../../lib/overview.ts).

Every Overview row leads with what it is, in the queue's icons: a PR its `PrStateIcon` (draft and open differ), a row for several PRs of a stack and every stack header Layers, a person their avatar (You the signed-in account's), a team or unnamed reviewer the user icons, CI the Checks icon.

The title takes the row's room; the repository and detail get what is left and truncate first. Right of the title, three fixed columns line up down the page: one compact status cell (the check state in the queue's check icons, then the queue row's comment badge above 0), a chain's status word, and the age ("4 d") with an Hourglass, whose tooltip names its source ("Waiting since your last review", from `OVERVIEW_SINCE_LABEL`); then the action column, one width on every row: as wide as the widest usual action (the "Review again" button, or a chain line's "↓ Needs a decision" link) and the row menu, so no action ever covers the age; an unusually long label widens only its own row.

Rows never say "green" beside a passing check, and a PR whose parent merged "needs to move onto main after #N merged". Buttons that change something carry their icon (Merge, Rerun, Nudge, Close PR); buttons that only open a PR (Review, Re-review, Reply, Open) carry none. Conflicts use the conflict icon wherever they appear.

A stack's step says what its merge goes ahead without, as Next up does: "Merge #376 (not reviewed, no checks) to unblock 3 PRs", in the button's tooltip too. Status reads use visible priority while the Overview is the shown tab of a visible window, and background priority otherwise.

Overview type steps down in one ramp: the 19px page title; the 16px briefing in regular weight with 1.6 leading, a 64ch measure and pretty wrapping, whose links rest as a faint dotted underline in the sentence's ink and take the link colour with a solid underline on hover; 18px semibold section titles with a regular count; 13px semibold group headers (a person, CI, the stacks, You), as the queue's group headings; 15px regular titles on every PR and stack line, unread or not; and one 12px muted caption for a line's number, repository, detail, check, comments and age, with tabular numerals.

Chain titles stay 13px muted, the next one in ink at medium weight. Status words (Next, Waiting, Conflicts, Nudged) are 12px medium: muted, the next step in ink, conflicts in red with their icon. Every separator is " · " in the caption's colour. Titles and details truncate at a word, never inside a number.

### Grouping and saved views

The queue and saved views offer Group by beside the sort control: None (the default: one flat list in sort order, with no headings at all, not even Starred or the old To review / Changed since explanation / Other sections), Action and Repository. Action uses the buckets (To reply, To review, Ready to merge, To fix, Waiting on others), then Mergeable, idle or unapproved, and No action needed; Repository goes alphabetically.

Each group has a sticky, collapsible heading in the muted band of the queue's sections, with its count; collapse state is remembered per list on this computer, and the sort applies within each group. The grouping is saved with a view and travels in queue links as `group=action` or `group=repository`.

## Snooze and mute

Snooze means "not now"; mute means "not mine". Snooze sits directly above Mute in every PR menu, and Tools › Snoozed sits above Tools › Muted PRs. One picker serves the row menu, `Z`, the PR header, the bulk menu and the command palette: three times on the local calendar with their time on the right, then "Until new activity" and, for your own PRs, "Until checks finish", then Custom… with a date and a time.

A muted footer says that timed snoozes also end on a new review or review request. After a snooze, focus moves to the next row and a toast names what was snoozed and until when, says what is still pending, and offers Undo; Mute offers the same Undo. A snoozed PR leaves every queue section, saved view, count, the menu bar, the badge and notifications.

A snoozed PR inside a stack keeps the stack row, dimmed and labelled Snoozed. A PR that wakes returns unread with one plain caption line, "Back: new review from lena · snoozed 2 days", in foreground ink with a muted alarm clock, until it is read; the menu bar panel puts "Back" before its status and counts the snoozed PRs in its footer.

## Source identity and Activity

A sticky header identifies the source PR and file in each code group. It uses a panel surface and 9px by 12px padding.
Keep source attribution distinct from the destination for submitting a review.
Activity is a 24px capsule in the title bar, before Search: “◐ 2 running”, “✕ 1 failed”, “✓ 1 ready”. It shows only while work runs or a failure or result is unseen; only results in the visible Activity filter count as seen. Preparing PRs and refreshing GitHub never bring it up on their own. The avatar menu and ⌘⇧A / Ctrl+Shift+A always open Activity.
The capsule opens a floating panel up to 462px wide. At window widths of 1080px and up, pinning reserves 440px beside the workspace below the tabs. Narrower windows float the panel and keep the pin preference for when the window widens.
All, Active, Failed and Finished show counts. Each row keeps the title, source, status and time visible. One row expands at a time to show Task Rows, usage, errors and available actions. Keep the selected task open across progress updates. Offer View PR only when the task identifies a single pull request.

### Task progress

**Task Rows** ([TaskRows](../../components/TaskRows.tsx)) show a parent task with a status mark, title, and short facts, and its subtasks indented beside a thin rule. Marks differ in shape as well as color: hollow (waiting), turning half-filled ring (running), filled check (done), filled cross (failed), dashed (cancelled), and each carries a text label for assistive technology.

Failures show their real error inline on the row that failed, on a danger surface. A finished group folds into one line with a toggle such as “6 topics”. The pattern follows “Task Rows” in Beautiful UI (MIT); the implementation is Gnosis's own.
Progress width changes use a 180ms ease-out transition; indeterminate progress uses a 1.5s cycle; the running mark turns once per 1.4s in rows and rests as ◐ in the quiet title bar capsule.
Reduced motion removes these transitions and stops the running mark as a still ◐, preserving progress and status information.

## Notifications and toasts

Unread is the durable record of what changed. A notification announces the actionable subset once: a review requested from you, changes requested on or approval of your PR, failing checks, ready to merge, and explanation ready. Each event gets exactly one surface: a toast when a Gnosis window has focus, a desktop notification when none does, nothing when the PR is already open in the focused window.

Events for one PR settle for 20 seconds and coalesce; three or more after a launch, wake, gap or pause become one summary that opens the Unread view. At most three desktop notifications in five minutes; the rest wait as one digest.
Toasts use the Base UI toast only. A toast is `role="group"` with `aria-roledescription="notification"`, never a dialog; the viewport is the polite live region. Each notification toast shows a kind icon, a text title that states the status, an `owner/repo #123` line, the PR title, and one action that opens the right tab.

A toast raised while the window is unfocused waits and gets 10 seconds once the user returns. Marking a PR read closes its toasts. Notifications never write to GitHub and carry no action buttons on the desktop. Nothing asks for permission on launch: the first PR-event toast offers **Turn on** and **Not now** for desktop delivery.

## Menu bar panel

On macOS a click on the menu bar icon opens a 360 pt panel that answers one question: is there something for me? It shows the current state of the same attention model notifications announce, one row per PR in fixed groups (To review, To reply, To fix, Ready to merge, then Running tasks for AI work in flight), at most five rows a group.

Rows are 42 pt, two lines: the title, then the reason in words, which leads and never truncates, then `repo #123`, the author for reviews, and the status age. A row does not repeat its group: no "Review requested" or eye icon under To review, no "Ready to merge" under Ready to merge; other kinds keep their icon beside the words.

Rows from one stack sit together under one muted line ("Stack · 9 PRs · ivar") and show only their number. A new row has a primary-coloured dot in the left gutter that reads "New". There is one selection: the pointer moves it as in a native menu, and the keyboard carries on from it; hover adds no second highlight.

The header states the summary ("15 need you · 9 new · 20 ready"); "9 new" is the number on the icon, from the same count, with the same dot, and is left out when the icon shows every PR or nothing. Below it, muted, the data's age or the connection state ("Offline · last updated 14:02"). Left edges are 20 pt for the header, group labels, kind icons and footer, and 44 pt for titles, the stack line and "N more in Gnosis".

The panel follows the system appearance, not the app theme, because its vibrancy does; it uses the shared tokens only, with a translucent `--popover` fill over the material and an opaque one under reduced transparency. It never writes to GitHub and has no avatars or remote images. A row opens the exact place in the main window; everything in the panel stays reachable from the main window.

## Feedback

Pair concise errors with recovery actions. Put detailed diagnostics behind disclosure controls.
Show saved-summary freshness and fallback status explicitly. Preserve useful content while a background task runs.

## Loading feedback

Use `LoadingState` for an empty pane and its compact variant for file previews or small panels. The shared three-node signal comes from the Checks graph. Use `LoadingIndicator` for inline work and refreshes; keep cached content visible. Show the actual operation in plain text. Do not simulate completion percentages or cycle through invented phases.

Motion stops for reduced-motion preferences, hidden windows, and offscreen indicators. One shared intersection observer handles visibility. Optional elapsed time appears after five seconds and is excluded from live announcements. Announce the operation once through its status region; use `announce={false}` inside an existing status region. Loading does not delay completion or trigger additional requests.
