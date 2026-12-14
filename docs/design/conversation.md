# Conversation and replies

[Ink design system](../../DESIGN.md) · [Product principles](../../PRODUCT.md)

## Conversation, Inbox and addressing feedback

**Conversation** (`summary`, LayoutList icon) combines the PR description, chronological discussion and details. Top to bottom: the PR header as before; a band with the review drafts panel, warnings, merge readiness as the expanded form of the header's chip, which is the only summary (verdict, checked time, and every reason stacked one per line and wrapping, never cut off by an ellipsis, then the PR's actions: failing checks named from the checks Gnosis read, required ones first, never "Open GitHub to see which checks are required" once they are read (`readinessDetails`), with Re-run failed & cancelled… where they can rerun; **Details** opens the full reasons and the actions' notes, and a merge landing opens it), and the AI briefing, open and first in the band, with the Bot icon; then the timeline beside the details column.

The PR description is its own section at the top of Summary's timeline column, below the pinned layout and filter bar and beside the details column: who opened the PR and when, the change stats as a button into Changes, **Edit on GitHub**, and the whole description at 16px prose, never cut off.

It is not sticky; a long description would take the view. The timeline then opens with a one-line event, "lena opened this PR · date", on the PR-opened node, with no body. On a stack, each PR's description is one line (number, title, first words) that opens in place to the whole description, and the PR picker shows one PR's description in full.

The details column holds a stack member's place in its stack, reviewers with their current verdict (icon and words: Approved, Changes requested, Commented, Review requested), the review evidence (checks, reviewed commit, discussions, **About these results**) with **Open Checks**, and branches, labels, assignees, commits, head revision and creation date.

On a stack there is no details column: the band holds the stack overview (its merge plan and its PRs with their blockers, a wide table that decides where to read next), the evidence and the stack briefing, and the timeline below takes the full width; its PR picker filters by member. The page scrolls as one, so the band gives its space back; the timeline's bar and the details column stay pinned.

At 1280×800 the band is one line; with a short description the first feedback starts above the fold, and a long description pushes the timeline down rather than being cut off. The first day needs no day marker; the bar's buttons are tight enough to stay one row beside a details column that narrows to 260px below 1400px.

Opening a PR on Summary reads it, as before.

**Timeline and Inbox.** Timeline opens by default. The description shows in full until the reader folds it. Inbox lists individual discussions by latest activity, including across PRs in a stack. Only the selected conversation opens in the reader or counts as seen. A compact picker replaces the list when there is less than 900px in the conversation column.

Switching layouts keeps the selected discussion, filters and per-thread drafts. The pinned comment control names the target PR. A thread reply stays with its original discussion.

Existing Feedback routes land in Conversation at the same thread or filter. The tab list and numeric shortcuts skip the old tab. Use `conversationTab` for saved tabs, history and Overview. Keep `…/feedback?thread=` deep links through `workspaceTab`. Notifications, Address feedback, review evidence and To reply must preserve the thread, PR scope and intended action.

### Timeline and event rail

[PrFeedbackView](../../components/PrFeedbackView.tsx) shows a PR's or stack's feedback as **one timeline**, oldest first, across the full width of the workspace ([lib/feedback-timeline.ts](../../lib/feedback-timeline.ts)). It interleaves the PR description, PR comments, reviews with their verdicts (**Approved**, **Changes requested**, **Review**), code threads, pushes (consecutive commits by one author read as one row, "pushed 3 commits", with short SHAs and a copy button), force-pushes, review requests, and merge, close and reopen events.

Each item sits where its conversation started; replies stay in their thread. Prose keeps its measure (`--measure-prose`); code runs as wide as the window and wraps. People's comments are cards; bots are quieter dashed cards with a **bot** tag, and consecutive comments from one bot collapse into one row ("github-actions · 3 comments: Static Data Validation Passed, …") that expands in place.

Events and pushes are one-line rows. When GitHub has more than the latest 100 events, a row says earlier ones are on GitHub. **Big groups collapse** (`BIG_GROUP`, 8): a push of more than eight commits shows a deterministic summary ("31 refactor · 8 content · 6 fix · 3 docs · 1 test · 11 merges from local/cv2-scope": conventional prefixes counted, unprefixed commits as other, merges grouped by the branch they brought in), the first four meaningful subjects (no merges or fixups), and **Show all 60 commits**, a button with `aria-expanded`.

Opened, the push lists its commits in order with each branch's merges as one line where the first merge was, which opens too; **Show less** collapses it. Runs of force-pushes or review requests by one person are one row ("oddur force-pushed 5 times") with four lines and **Show all**; a bot run's toggle reads **Show all 3 comments**.

Open and closed state lasts the session. Each group is one row for `j`/`k`, and the virtualizer measures it as it opens, so the rail stays continuous. No AI summary.

**The rail.** Every row sits on a vertical rail ([components/ui/timeline.tsx](../../components/ui/timeline.tsx), adapted from ReUI's MIT-licensed Timeline). Its node, a 24px circle with a 14px Lucide icon tinted by the kind's semantic tone, names the kind in its accessible label and tooltip; the sentence beside it says the same in words, so meaning never rests on colour.

Kinds: PR opened (pull request, neutral), comment (message, neutral), approved (circle check, success), changes requested (message warning, danger), review (messages, neutral), dismissed review (quiet), unresolved code thread (message dot, ring), resolved code thread (check, success), outdated code thread (history, warning), pushed commits (commit, quiet), force-push (compare arrows, quiet), review requested (eye, quiet), merged (merge, info), closed (closed PR, danger), reopened (pull request, success), bot (Bot, quiet), new since you last looked (bell dot, ring), day (calendar, quiet), earlier events (history, quiet).

Unread rows add a small ring-coloured dot on the node's shoulder and a **New** badge; the keyboard cursor rings the node, and keyboard focus also outlines the sentence. The line runs behind the nodes, which keep a 3px background halo so it meets them cleanly. It is dimmer through history the reader has seen, ring-tinted from **New since you last looked**, and dashed where the conversation paused for two days or more, with the pause in words ("21 days later").

Each virtualized row draws its own full-height segment, so rows placed back to back draw one continuous line; the first and last rows trim it to their nodes.

### Type and spacing

**Type and rhythm.** Conversation uses five levels.

| Tier | Size, weight, leading | Colour | Used for |
| --- | --- | --- | --- |
| Page title | 19px (`--type-review-title`), 600, 1.35 | strong | The PR title |
| Reading | 16px (`--type-prose`), 400 (425 dark), 1.65 (1.7 dark) | foreground | The description and every comment, review and code-thread body in the timeline |
| Heading | 15px (`--type-body`), 650, 1.4 | foreground or status | Day markers, New since you last looked, sidebar section titles, the merge verdict, and the actor in each entry heading. The rest of an entry's sentence is 15px at 450: foreground on conversations, muted on quiet rows (pushes, events, bots), which recede by colour, never by size |
| Detail and controls | 13px (`--type-control`), 400 for detail, 500 for controls | foreground or muted | Commit subjects, merge reasons, sidebar values; the bar's filters and buttons, Hide GitHub Actions, item actions and the merge actions |
| Meta | 12px (`--type-caption`) | muted, tabular | Times, short SHAs (mono), filter counts, the item position, gaps ("9 days later"), badges (550) |

So comments read at the description's size, an entry's heading sits above its commit lines, the bar's controls sit below the entries they filter, and the sidebar's titles sit above their values. Author badges in an entry heading or the description's byline take the heading's size and weight.

File and line chips stay 13px mono; bot comment bodies are 15px muted. Spacing: 8px from title to card, 24px between rows, 12px between card-less events, and 16px around day markers. Item actions (Mark unread, On GitHub, Show or Hide conversation) stay hidden until the row is hovered, focused or under the cursor; at narrow widths they always show.

The bar is quieter than the content: unchosen filters use muted text.

### Toolbar and keyboard navigation

A slim bar above the timeline never scrolls. It holds **All / Unresolved / Unread / Mentions** with their counts (filters hide other items and all events), **Next unresolved ↓**, Previous / Next item with the position ("12 of 40"), the stack's PR picker, Hide GitHub Actions, Review requests, Refresh, and the sync status.

Hide GitHub Actions defaults on and persists per account; it filters automation-only conversations locally before counting and keeps threads with human or unknown-author replies. In stacks, the PR picker scopes the timeline, counts and review requests together. A **New since you last looked** divider, a ring-coloured rule with its label, sits before the first conversation with unread comments when something before it was already read; it stays put for the visit and the timeline opens there.

Unread items carry the existing dot with its accessible label; **Mentions you** marks items where someone else @-mentions the reader.

Rows are virtualized (`@tanstack/react-virtual`), so code excerpts mount only near the view; a 500-item PR mounts under 40 rows. Each row is a keyboard stop with a visible ring; the cursor (`aria-current`) shows a thinner ring. Keys, which run before the PR-level `j`/`k` while Feedback is visible: `j`/`k` next and previous item, `n` next unresolved thread, `r` reply, `e` resolve, `u` mark unread. They press the item's own buttons and never fire while typing.

### Requests and read state

Keep Review requests in a bounded, scrolling popover (maximum 640px, with 16px viewport clearance). Each reviewer row identifies its source PR, remaining unresolved threads, and explicit Re-request review action. Show pending and sent states in place. Re-requesting never closes threads or implies approval. Use existing popover surfaces, buttons, semantic colors, and typography; this extension adds no design tokens or shipping raster assets.

An item becomes read after it stays mostly on screen for about a second while the window is visible; opening the tab reads nothing by itself. **Mark unread** keeps the item unread while it stays on screen. Filters keep the cursor's item visible when reading changes its membership. Read state is independent of resolution.

A resolved thread collapses to one line ("Resolved · maya on `worker.ts:34` · 2 comments · resolved by oddur") that expands in place; a thread resolved during the visit stays open. Resolved discussion cards use muted text, a subdued surface and border, and a checkmarked Resolved label; keep actions legible and never strike through comment prose.

File trees omit comment decorations for confirmed zero counts.

### Code discussions

A code thread reads inside its code, as on GitHub's Files view. [FeedbackCodeThread](../../components/FeedbackCodeThread.tsx) renders GitHub's saved hunk through the shared diff (ReviewDiff over ChangesDiff and useDiffFileModel), framed as an Explanation topic's file: one code-tier file header with the path, the anchor (**Line 36**, **Line 42 when commented**, or **Earlier revision · line 9 when commented**), the thread's state, read and mention marks, and its actions (Collapse, Mark unread, Open in Changes, Show full file); hunk headers with breadcrumbs; gap bars that name only their hidden lines (`plainGaps`, never the Explanation wording); and the reader's code theme.

The diff is always unified and wraps long lines, so a thread never scrolls sideways. In the timeline, file and hunk headers stay in place rather than sticking. GitHub saves each hunk up to the commented line, so the thread card sits under the hunk's last line. Only when GitHub's current line still matches that line do the gaps and breadcrumbs read the PR head; otherwise the code is shown as it was, and earlier revisions add a one-line note.

The thread reads oldest first: the opening comment, then replies indented on a 1px rail. Thread actions (Reply, Resolve thread, Resolve & next, Reopen) sit under the thread card; the reply composer opens inside the thread only after Reply. **Show full file** (or **View current file** for earlier revisions) opens the shared Changes file below the thread without repeating conversations, and reuses the shared Changes cache on demand.

Keep the inspected revision pinned. Missing files and failed reads retain the conversation and original hunk. Older threads may compare a current file, but their old coordinates never attach to that code. **Open in Changes** is optional navigation for broader inspection; only matching head/base revisions receive a line jump.

PR comments and review summaries render GitHub Markdown and sanitized HTML (rehype-raw and rehype-sanitize, as PR descriptions do), so bot comments such as Linear's `<details>` link-back read as a disclosure, never as raw tags. Review summaries show their verdict beside the author. The review's own text reads as prose, in a card sized to it.

Under it, an index of its code threads: a heading ("9 comments on code" and a badge, "8 unresolved" or "All resolved"), then one row per file sorted by path, with the file-type icon, the name, the muted folder (cut from its start), and a chip per thread sorted by line ("L14", "L15"). A chip shows its state with an icon (MessageSquareDot unresolved, Check resolved), and its accessible name says the state in words.

It goes to that thread's entry and makes it the current item. Six or more files show four and **Show all 7 files**. Reply is a quiet ghost button in the card's footer, never an outlined button. A code excerpt that cannot load more lines and does not know how many follow has no trailing bar; one that can reads "More lines · Show", as Changes does.

General comments and review summaries use an explicit reply hint: posting creates a PR comment linked to the source feedback. Only code threads expose resolve or reopen actions.

Preserve saved conversations during refresh. Use one compact saved-feedback error with Details and Retry; distinguish partial loading and unavailable feedback from a true empty result. Write errors identify the failed action, preserve reply/edit drafts, move focus to the error, and keep diagnostics disclosed.

A successful write followed by a refresh failure must say the write was sent. Reuse the shared discussion cache and sync service so feedback, evidence, and thread views reflect the same updates; account-scoped read markers persist in the existing SQLite review-state store.

### Suggestions and drafts

**Suggestions** (#405). A ```` ```suggestion ```` block in a review comment, a draft or a composer preview renders as a small diff ([SuggestionDiff](../../components/SuggestionDiff.tsx)): the lines it replaces on the `danger` tint with a `-`, its lines on the `success` tint with a `+`, unchanged lines between them plain, under the quiet caption "Suggested change" ("· Deletes these lines" for an empty block). The diff is drawn only against lines known for certain: a thread's saved hunk ending on the comment's original line, or the lines Changes saved with a draft. Otherwise the block keeps its plain box with one muted line, "Can't show the change: the original lines aren't available". **Suggest change** sits beside Comment in the file header; it opens the composer holding exactly the selected new lines with the caret inside, and on deleted lines or lines outside the diff it stays visible, `aria-disabled`, with the reason in its tooltip. It is also in the command palette while lines are selected.

**Chat-drafted suggestions** (#405). The code selection bar has **Suggest a change…** beside Ask about this, with the Bot icon. It opens one quiet line in the bar: an optional instruction ("What to change (optional)"), **Draft** and Cancel. Drafting opens the comment composer on the selected lines at once, with a caption line "Drafting a suggestion with <model>…" and Stop; the run shows in Activity.

The result goes into the composer as unsaved text with the caret inside it, under a caption with the Bot icon: "**Drafted by <model>.** Read and edit it before you post. Nothing is posted until you choose." If the lines changed meanwhile, or the answer has no single replacement, the caption says why and the text is unchanged.

In file chat, an answer with one ```` ```suggestion ```` block for its question's new-line selection has **Use as suggestion**, which does the same, labelled "Drafted by chat". When chat can't draft (its CLI isn't found, or the lines can't take a suggestion), Suggest a change… stays in the bar, `aria-disabled`, with the reason in its tooltip and read out on a press. Explanation slides offer it for one new line, since their composer is on one line.

### Resolving feedback and returning to the queue

Stack review blockers use **Address feedback** to open the source PR’s review summary in Feedback. **Address code threads** selects its first unresolved thread in the same workspace. Feedback owns the timeline, code context, item navigation, Resolve & next, and review requests. Changes retains its file tree and inline discussions; toolbar and per-thread **Address feedback** actions open Feedback, with exact-thread links retaining source PR identity.

There is no Files / Code threads mode. Returning to Changes restores its file and position unless the user explicitly opens a different file.

Keep the shared PR actions visible while addressing feedback. Every action sits on its item. Resolve & next scrolls to the next unresolved thread after the resolved one, across PRs. A resolution confirmation under the bar names the PR and file; Undo reopens and moves the cursor back to that thread.

Navigation preserves account-scoped reply drafts across Feedback and Changes. Failed writes retain the thread and never advance. Narrow windows keep the same single column; the bar wraps. Completion distinguishes unresolved threads from approval, accounts for incomplete or failed refreshes, and offers explicit reviewer requests.

All surfaces share cached discussions and account-scoped read state; opening the timeline does not mark every item read.

**To reply** (formerly Needs my response) is a view of the Review queue and a command-palette action for authored PRs with external unresolved threads or changes requested. Keep stacks grouped; separate reason links open the source PR’s matching review or unresolved thread. Preserve cached matches while shared sync is paused, name the affected PRs, show the retry time and offer recovery when eligible.

Empty states distinguish confirmed completion from incomplete feedback. Thread completion never implies approval; offer an explicit review request when a changes-requested decision remains.
