# Type, color and controls

[Ink design system](../../DESIGN.md) · [Product principles](../../PRODUCT.md)

## Color roles

Neutral grays separate the sidebar, canvas, toolbars, and menus. Hover uses a neutral fill. Selection uses blue.

- **Primary — Workbench blue:** `primary` identifies filled actions; `ring` marks focus and interactive details.
- **Neutral — Canvas, panel, and sidebar:** `background`, `card`, `popover`, and `sidebar` separate workspace layers.
- **Neutral — Text and dividers:** `foreground`, `muted-foreground`, `border`, and `input` establish readable hierarchy.
- **Selection:** `accent` and `accent-foreground` identify selected rows and navigation. `secondary` also supplies the muted surface.
- **Status:** success green, danger red, warning amber, and info purple retain their semantic roles. Destructive actions use `destructive`.

Unprefixed tokens describe Light. Their `dark-` counterparts describe Dark, mapped to the same runtime CSS variable names.
Status tokens map to `--color-success`, `--color-danger`, `--color-warning`, and `--color-info`.
Paired foreground variables remain authoritative for contrast. Card, secondary, and popover text use the theme foreground.
Sidecar tonal ramps are derived preview aids; they are not additional implementation tokens.

Status badges use opaque `--status-*-bg` surfaces paired with their semantic ink. Amber distinguishes waiting from red failures; purple remains merged. Active workspace tabs and selected check rows use blue. Selected secondary text uses `--selection-muted`, a blue-derived ink. Activity uses blue for running, green for completed, amber for warnings, and red for failures.

Resolved feedback keeps its checkmark and green state label while the conversation title recedes. Keep headings, feature icons, and reading surfaces neutral.

**Status and tone palettes.** Status is one ink and, for filled badges and chips, one opaque surface per tone. Use the variables, never the hex values; Dark maps the same names.

| Tone | Ink | Surface | Light ink / surface | Dark ink / surface | Means |
| --- | --- | --- | --- | --- | --- |
| success | `--color-success` | `--status-success-bg` | #146436 / #e4f4e8 | #8acfa0 / #1c3025 | Passed, approved, ready to merge, open |
| danger | `--color-danger` | `--status-danger-bg` | #a62d3a / #fce9e9 | #ff9f9e / #382426 | Blocks you or others now: failing checks on your PR, conflicts, changes requested on your PR, closed |
| warning | `--color-warning` | `--status-warning-bg` | #835311 / #fbf3df | #e4b77b / #352f20 | Waiting: checks running, approval required, update required |
| info | `--color-info` | `--status-info-bg` | #6941a5 / #f2edfa | #c7adf5 / #30283f | Merged, done |
| muted / neutral | `--muted-foreground` | `--secondary` | #54545c / #f6f6f7 | #ababb1 / #222225 | Defaults, unknowns, out-of-date answers, and others' failures in the queue |
| selection | `--accent-foreground` | `--accent` | #214da9 / #e4edff | #99bcff / #24314b | Selected rows, the current view, navigation |

`data-tone` attributes use these names (`danger`, `warning`, `success`, `info`, `neutral` or `muted`), plus surface-local aliases that map onto them: `attention` is warning, `done` is info, `review`, `new` and `seen` are the ring blue, `quiet` and `gap` are muted. The code tier keeps its own inks (`--code-added`, `--code-deleted`, `--code-ring`, `--code-info`, and `--code-here`, the "here" band's blue), because the code surface is dark in both themes.

**Red is for now.** Red marks what blocks you, or others because of you, now. In the queue, a row with none of your PRs keeps its icons but shows failing checks, merge blockers and changes requested in neutral ink (`data-severity="others"`); your own PRs keep red. A stack's inherited failures follow the same rule.

**The Status Rule.** Pair status colors with text or icons. Color alone must not carry review state.

**The No Side-Stripe Rule.** No side-stripe indicators. A thin coloured bar down the left (or right) edge of a row, card, line or box is banned, in any colour and for any state: selection, current item, status, a code mark, a quote, or a focus or resize affordance. It is the stock signal of generated UI, it fights the row's radius, and it says nothing a fuller treatment cannot say better.

Banned shapes: a one-sided border of 2px or more (`border-left`, `border-inline-start`, Tailwind `border-l-2`), a one-sided border colour, an edge-only inset shadow (`box-shadow: inset 3px 0 0 …`), a gradient rail (`linear-gradient(to right, … 0 2px, transparent 2px)`), and a narrow `::before` or `::after` pinned to an edge.

Use instead:

- **Selected or current rows** (Triage list, the file tree's current symbol, the docs sidebar): a full-row tint that follows the row's radius, with a soft 1px ring all round (`box-shadow: inset 0 0 0 1px …`).
- **Status** (a changed file's header): the status word in its status colour, beside the counts and the file-type icon.
- **Code gutter marks** ("here", since you viewed, lines a resolver wrote, a definition shown whole): tint the whole line-number cell and colour its number, or add a small dot before the number. Since you viewed uses both, so the reader can find those lines at a glance. A marked number is text: it keeps text contrast on its tint. When one cell carries several marks, each keeps its own layer (the scope block is the cell's `::after`; since and written marks are background layers, laid together when both apply). A gap bar marked "here" takes the band with an even 1px ring.
- **Blocks** (lines removed since you viewed, callouts, quotes): a tinted panel with an even border, or a label.
- **Resize handles:** tint the whole handle on hover, focus and drag, with a full focus outline; a full-height line centred on the gap is also fine.

Wherever a tint or ring is the only cue, add a `@media (forced-colors: active)` outline in `Highlight`, since forced colours drop backgrounds and shadows. 1px neutral dividers between panes and columns, and neutral 1px quote and thread rules, are structure, not indicators. [tests/side-stripes.test.ts](../../tests/side-stripes.test.ts) enforces the ban; its allow-list names each permitted match and why.

## Typography

Onest supplies interface text, headings, and explanations. Plus Jakarta Sans covers additional glyphs. Display and serif aliases also resolve to this sans-serif family.
JetBrains Mono is the default code family; settings offer other code fonts. Default variable fonts are bundled through [src/fonts.css](../../src/fonts.css). Optional code families load when selected.

- **Headline** — Large overview headings can use 30px. Workspace titles use 19px. Explanation topics use 22px.
- **Title** — Triage, Overview and the queue destinations share a 19px title with 1.35 line height and a 24px desktop inset. Standalone pages use 24px titles. Inspection headers stay compact.
- **Panel title:** briefing, dialog, chat, and explainer headings use 20px with comfortable multiline leading.
- **Section title** — Use 18px for sections, 14px for standard queue titles and 13px for compact controls.
- **Body and prose:** interface text uses body; explanations use prose with a usual maximum width of 68ch.
- **Labels** — Use 12px for metadata, 13px for compact controls and 14px for details such as setting names and check summaries.
- **Code:** preserve selectable monospace text. Code themes are independent of the interface theme.

Review narratives, PR descriptions, and overview summaries use 16px text. Queue titles, briefing summaries, inline explanations, GitHub comment bodies, and file summaries use 15px; on Summary's timeline, comment bodies read at 16px to match the description (Address Feedback › Type and rhythm).

Controls remain 13px and metadata 12px; descriptions of settings use 13px with 1.6 line-height. Review narratives and chat keep bounded reading columns. Author PR descriptions fill their column beside People & branches; the shared page frame bounds the overall width. Queue summaries use at most 75ch.
Semantic `--type-*` tokens use rem units. Dense controls stay smaller than reading text to fit the laptop workspace. Keep badges in sentence case at 12px or above.
Explanation topics use 1.6 line-height and weight 400 in both themes. Other shared reading roles use 1.65 line-height. Other dark prose uses weight 425, slightly wider tracking, and 1.7 line-height across narratives, PR descriptions, chat, discussions, and inline notes. Use upright, full-contrast text for chat questions and answers; role labels identify the speaker.
Code uses the selected monospace family. Pierre diffs and Markdown blocks share a 13px size and 20px line-height through rem tokens, so text scaling works in both renderers. Fenced code remains a scrollable block even without a language label. Inline code follows its surrounding prose.

Rendered Markdown shares one heading system across explanations, descriptions, chat, GitHub comments, and Markdown diffs. At a 16px body size, H1–H6 use **28 / 24 / 21 / 19 / 17 / 16px**, weight 650, and 1.3 leading. Heading sizes scale with the reading container; 15px comments retain a proportional hierarchy.

Give a new section more space above than below, while consecutive headings stay grouped. Scope author headings to the accessible page outline without flattening their source-level visual hierarchy, even when multiple levels map to H6. Keep authored heading text and nesting intact.

Use 16px full-contrast prose for narrative context and review guidance. Lists have consistent item spacing and a smaller gap around nested lists. Quotes retain readable foreground contrast. First and last content blocks do not add outer space. Tables use 15px text in a 16px reading context; code scrolls within its own block. Bundle both Onest subsets locally and use font-display swap.

**The chat tier.** Chat questions and answers sit in a 400px side panel beside code, so they use their own compact tier, `--type-chat` (14px). Their line-height is 1.6, or 1.65 in dark. This puts them a step above the 13px composer and the 12px trace, and below the 16px reading prose. Headings stay quiet: H1 16px, H2 15px, and H3–H6 14px.

All use weight 650 and 1.35 leading, with 1.3em above and 0.35em below. Weight and space set them apart, not size. Paragraphs and lists use a 0.7em rhythm, and list items a 0.25em gap. Inline code is 0.875em. Fenced code keeps the shared 13px/20px code tier on the reader's code theme, with its language, Copy and Download in a 12px header.

A message's first and last blocks add no outer space. Chat Markdown renders with Words (`components/ChatMarkdown.tsx`); the styles live under `.chat-markdown` in globals.css. The panel scrolls once to put a new question at its top, then holds still while the answer streams below.

**Chat's AI Elements.** The chat UI is built from shadcn/ui AI Elements, styled with these tokens and loaded only when a chat opens (`components/chat-lazy.tsx`; the startup bundle check fails if they reach startup or the review page). The *prompt input* ([prompt-input](../../components/ai-elements/prompt-input.tsx)) is one 8px-radius field on `card`: selected code above the text as an Attachment chip (file and lines in the code face, a `TextSelect` mark on `accent`, its code on request, a remove button), the auto-growing 13px textarea (Enter sends, Shift+Enter adds a line, up to 160px), and a footer with the *model selector* (a quiet 12px ghost trigger that opens a menu of every Claude and Codex model, grouped by provider; each chat surface remembers its choice, and the next question uses it), a second quiet trigger for the *chat context size* (32k, 64k by default, or 128k tokens of the PR each question carries, one setting for both chats), the key hint, and a round send button that becomes Stop.

The *trace* ([ChatTrace](../../components/ChatTrace.tsx) on [Trace](../../components/ui/trace.tsx)) is one 12px line, "Context used · 4 sources · 1.4s", that starts collapsed, while the answer streams and after, so the answer is what comes into view; while it streams the line names the running step (Thinking until the first words).

A click or Enter opens live rows (each source and tool call, the running one shimmering), and they stay open for that answer; new rows never open it. A context row sent more than once shows once with a count ("×6"), and the line counts distinct sources. Tool rows open to their input and output in the code face on `secondary`; file rows open the file in Changes.

Context rows are the PR-wide context the question carried (lib/chat-pr-context.ts), each with why it is there and its size, and a Left out row names the changed files the budget did not fit. *Inline citations* ([inline-citation](../../components/ai-elements/inline-citation.tsx)) are entity-code chips in the sentence (`accent`, mono, 0.8em); hover or focus shows a card with the path, the lines, a preview of them when the chat has the hunk, and Open in Changes, which a click also does.

Only files in the PR become citations; anything else stays the model's plain text. Selecting code in any diff (Changes, Explanation, a diff in an answer) offers Ask about this, which puts the selection in the prompt input as a chip with its file and lines.

**The Reading Rule.** Make titles, sections, subsections, and body text distinguishable before the user reads the words. Side by side with its code, an explanation's prose fills the text panel the reader sizes with the separator (25–70% of the width). Stacked layouts, and prose with no code beside it, keep the 68–72ch column. Either way, preserve reflow at 200% zoom.

## Layout

Use a viewport workspace with scrolling appropriate to each surface. Explanation uses one scrolling document; Changes, Conversation and other inspection workspaces retain their own pane layouts. The workspace reaches the bottom edge of the window; Activity lives in the title bar.
One quiet 38px title bar row replaces the native title bar, tab strip, and workspace header. From the start: window controls, the sidebar toggle (every page but a local saved review, which has its own page), Recently viewed, Back and Forward, the workspace tabs as 28px tabs with a neutral fill on the active tab, and New tab.

At least 120px of empty row after New tab always moves the window; only buttons and tab pills opt out of dragging. The Activity capsule, Search, and the round account avatar sit at the end. The capsule appears only while work runs or a failure or result is unseen. The avatar menu holds the review queue, Activity (⌘⇧A), GitHub account, model and effort, Settings, and Help.

Tabs narrow to 140px, then scroll with an open-tabs menu.

| Surface | Wide layout | Narrow behavior |
| --- | --- | --- |
| Workspace sidebar | Part of the frame on queue and subject pages. 232px, collapsible to a 52px icon rail. Queue pages push the content; subject pages (PR, stack, worktree, saved review) start on the rail and expand over the page | At ≤850px, use the rail with an expandable navigation popover on every page |
| Briefing pane | 38% of the queue, 355–510px | Overlays the list at queue widths up to 650px |
| Explanation reader | One scrolling document; each section pairs prose and code in adjustable 41% / 59% columns with a 32px gap | At ≤850px of reader width, including beside chat, stack prose then code with a 24px gap; no pane tabs |
| Overview | Align the toolbar to the 1132px content measure. Stack the action groups vertically. The two-column layout uses 1.4fr/1fr with a 32px gap | One column at ≤850px |
| Settings | Full workspace with a 225px navigation column, scrolling fields and a sample where relevant | Navigation moves above the fields at 760px. Theme fields stack at 490px. Standalone dialogs have their own bounds. |
| Conversation | Timeline opens with the description. Inbox pairs a 268–390px discussion list with its thread across a 24px gap. | Below 900px of conversation width, Inbox stacks and the list leaves sticky positioning. |
| Checks graph | Canvas with a 260px workflow sidebar; selected job opens the existing detail pane beside it | At ≤1000px viewport width, workflows use an overlay drawer; Trace uses a vertical dependency column, with details covering the canvas at ≤650px workspace width |

Explanation sections have 28px vertical and 24px horizontal padding, reduced to 24px and 20px in the stacked layout. Other review prose retains 20px vertical and 22px horizontal padding; code panes use 16px.
A 14px title leads the standard queue row. One metadata line carries repository, PR and author details. Updated titles use weight 600 and unread titles 650. Compact rows use 13px titles. Stacks show a member count and expand inline. Inline summaries (D) is off by default. It adds up to two lines per briefing and remembers the choice locally.

Keep status, checks, comments and update time in aligned columns so live updates leave click targets in place. Show the reason for attention when a PR is ready to merge or has no specific verdict. Blockers and review decisions take priority. Below 760px of list width the signals move beside the identity. At narrower widths the icons keep their full descriptions in accessible labels and tooltips.

Selecting an entry opens its briefing alongside the list. Keep the position and previous, next and close controls visible as the briefing scrolls. At window heights of 600px and above, the body scrolls between the header and the action bar. J and K move in the current filtered order. Escape clears a range first, then closes the briefing.

The spacing tokens cover common intervals. Existing optical adjustments mean this is not a strict grid.

## Elevation & Depth

Borders and tonal surfaces define the workspace. The Activity drawer and sticky source headers have no shadow.
The readiness popover uses a short shadow to separate it from code. Outline buttons use the input border. Auxiliary cards retain the library card shadow.
Exact shadow values are recorded in the sidecar. Dialogs use a translucent background overlay with a 2px blur.

**The Surface Rule.** Use borders and tonal layers for the main workspace. Reserve existing shadows for the primitives that already use them.

## Shapes

Use subtly curved rectangular controls and thin borders. The base radius supplies derived library button and card radii. Small radii use the scale's variables, never a loose 2px or 3px: `--radius-sm` (the entity radius) for inline code, keyboard hints, small checks and focus outlines around inline links, `--radius-md` (the button radius) for compact controls. Only tiny marks keep their own: progress bars, legend swatches and resize handles.
Recorded pixel derivatives assume a 16px root font size; runtime components retain their CSS calculations.
Custom buttons and navigation use the 6px control radius. Search uses a 5px field radius.
Floating Activity uses 10px corners and a fully rounded trigger. Pinned Activity and workspace Settings meet their containers squarely.

## Buttons

Compact and restrained. [Button](../../components/ui/button.tsx) owns primary, outline, secondary, ghost, destructive, and link variants.
Default buttons are 36px high; small buttons are 32px with 13px (`--type-control`) labels, the compact-control size. Icon presence reduces horizontal padding.
Primary and secondary fills soften on hover. Outline and ghost actions use neutral hover surfaces.
Outline buttons use the canvas and input border in both themes. Destructive buttons use white text in light mode and the background ink in dark mode.
Keep the visible focus outline and library focus ring. Disabled buttons use half opacity.
PR actions use three shared shapes (components/PrActionControls.tsx): a toggle (an outline button with a 24×14 switch, primary when on) for settings that act at once, a split button (main action plus a chevron menu of methods) for Merge, and a menu button for Update. An action that cannot run stays visible at half opacity with `aria-disabled` and its reason as the tooltip.

**One primary in the PR header.** The header's row holds Pending comments (outline, the count of comments not yet sent), the review action as the one filled button ("Review PR #N", "Reply to feedback" or "Request review…", carrying the pending count), and Merge as an outline split button; Resolve conflicts takes Merge's place, also outline.

On a stack, Merge whole stack… is outline. Draft, Auto-merge and Update live in the merge-status popover, beside the verdict they change; ⌘⇧U opens the popover and its Update menu, ⌘⇧M merges and ⌘⇧V reviews. The merge status is one sentence that carries the review decision and the verdict and names its source: "Approved, ready to merge · GitHub".

## Chips and fields

Briefing tags have thin borders and compact padding. Settings option chips distinguish selection with an underline and ring.
Queue search uses the page background, a muted icon and a 13px input. Its toolbar variant uses 3px by 8px padding and a 32px minimum height.
Focus outlines the search container. Keep an accessible input label even when placeholder text is present.
The Briefings control reveals a row of status filters below the queue toolbar. All, Generating, Ready, and Paused always; Queued and Failed only when present. They use the title bar pill treatment (24px, 6px radius, muted text, tonal hover and pressed fills) with a small semantic dot and a tabular count.

Paused names its reason when there is one. Counts come from the loaded snapshot with every other filter applied; a chip sets the shared `briefing` queue filter, so saved views, Filters, and Clear filters include it. The row ends with the automatic budget and a Briefing settings button; narrow windows keep the chips on one fading, scrolling line and move the budget into the button tooltip.

A row whose briefing is generating shows a 1px shimmer on its lower edge, static under reduced motion.

## Copyable entity badges

[EntityBadge](../../components/EntityBadge.tsx) supplies compact, lightly tinted rectangular controls for app-owned metadata.
User, repository, and PR badges use the entity-label role. Branch and commit badges use the entity-code role and accent colors.
The badge radius derives from the runtime small radius. Each badge has a minimum height of 24px and a 4px internal gap.
Small icons identify entity kinds. [GitHubAuthor](../../components/GitHubAuthor.tsx) supplies user avatars and loads profile details after deliberate hover or focus.

| Entity | Display | Primary copy value |
| --- | --- | --- |
| User | GitHub login | Exact login without an added `@` |
| Repository | Owner and repository | `owner/repo` |
| PR | `#number` | Full PR URL |
| Branch | Branch name | Exact branch name |
| Commit | First seven SHA characters | Full SHA |

Click, Enter, and Space copy the primary value. Titles, rows, and breadcrumbs retain their navigation behavior.
Right-click, the context-menu key, or Shift+F10 opens entity actions. PR actions include the number and, when available, the title.
The menu offers Open on GitHub when the destination is known. Menu dismissal returns focus to the badge.

Hover and focus replace the leading entity icon or avatar with the copy icon. Success shows a checkmark there for 1500ms.
Both icons share one grid cell, so feedback preserves the original icon's dimensions without trailing blank space.
Failure shows an error icon, destructive text, and a retry instruction for the same duration. A polite live region announces the result.
These states preserve badge dimensions. Keyboard focus uses a 2px ring with a 2px offset.

Badge groups wrap with a 4px gap. Badges normally fit within the smaller of their container width and 32ch.
Long labels retain their beginning and end through middle truncation. Tooltips show the full copy value and action after a 350ms delay.
Clipboard values remain complete. Profile tooltips wait for their details before they appear.

**The Entity Copy Rule.** Use badges for app-owned identifiers. Preserve navigation on titles, rows, and breadcrumbs, and preserve authored prose, generated prose, and code.

## Navigation and containers

Sidebar destinations use 13px labels, muted resting text and a filled accent selection with weight 580.
Hover adds a neutral surface. Counts use tabular numerals.
Queue content uses rows and divided panes. The [Card](../../components/ui/card.tsx) primitive remains available for auxiliary content.
Cards retain their border, larger radius, small shadow, and 24px content inset.

## Iconography

Stack and PR names carry a leading identity icon in headings, navigation, selectors, and saved history: Lucide BookMarked for repositories, Layers for stacks, and the PR's GitHub state for PRs. Repository names in selectors and setup reuse RepositoryMark so configured repository icons and colors remain consistent.

Every PR name uses the shared [PrStateIcon](../../components/PrStateIcon.tsx), directly or through `SubjectIcon` with `pr`: GitPullRequest in success green for open, GitPullRequestDraft in muted gray for draft, GitMerge in info purple for merged, and GitPullRequestClosed in danger red for closed.

While the state loads, the neutral GitPullRequest holds the same slot. The icon is labelled "PR state: Open" and so on, and is decorative where the state is written beside it. Icons for the same PR follow the freshest copy shown in the window, so a merge updates tabs, breadcrumbs and recent entries in place.

Do not duplicate an icon when the adjacent PR badge already identifies the same row. Keep icons decorative, text searchable, and long option labels wrapping; local repository reviews are not labelled as PRs.

Commit breadcrumbs show the first line of the commit message with GitCommitHorizontal, retaining the hash in the searchable picker. File breadcrumbs and picker options use the shared FileTypeIcon for the path, including light/dark variants. Long breadcrumb labels truncate; picker labels wrap.

Workspace section icons use the shared WorkspaceIcon mapping in tabs, breadcrumbs, selectors, and related navigation: Summary = LayoutList, Changes = FileDiff, Commits = GitCommitHorizontal, Checks = ListChecks, Explanation = BookOpen, Local notes = NotebookPen. Keep visible text labels; icons are decorative and inherit text color. Check status icons continue to represent status rather than section identity.

The shared [interface icon catalog](../../lib/interface-icons.ts) owns entity, workspace, feature, and check-summary choices. Use Briefing = FileText, Chat/comment = MessageSquare, Submit review = MessageSquarePlus, Saved view = Bookmark, History/saved reviews = History, Settings = Settings, Insight = Lightbulb, and Interactive diagram = Network.

A PR with merge conflicts is GitMergeConflict in the danger tone everywhere: the attention catalog (menu bar, Overview), Resolve conflicts… actions, the readiness line, stack branch status and the queue's conflicts filter. A conflicted file inside the resolver keeps CircleAlert, because it is one file, not the PR's state.

A waiting time is Hourglass; Clock3 stays the icon for running checks. Command results and actions reuse these choices; file results use FileTypeIcon when their path is known. Keep configured repository icons and status-aware PR icons.

Use 16px icons for actions and menu rows, 12–14px for dense metadata, and 1em for entity headings. Menu icons occupy a fixed 16px slot and never shrink. Lucide keeps its standard stroke weight. Hide decorative icons from assistive technology; icon-only controls retain an accessible name. Use drawn arrows and checks for UI controls, preserving text arrows in branch/revision data and keyboard hints.

Check summaries use CircleAlert for failure, Clock3 for pending, CircleCheck for success, CircleMinus for neutral, and CircleHelp for unknown. A neutral or unknown result must not show a success checkmark. Actively running job steps may use LoaderCircle; queued steps keep their pending symbol. Color and text continue to distinguish all states.

## Language and density

Name the task or state directly: “Set up Gnosis,” “Queue filters,” “No explanation yet.”
Do not add a promotional introduction before a control or repeat what its label already says.
Keep visible PR actions, revision warnings, source identity, and recovery guidance.
Show one action for each destination; identify saved explanations as previous when they cover an older revision.
Omit empty generated sections. Keep model information below briefing content, separate from the review status.
Group settings by the decision: queue defaults, briefing defaults, and briefing model. State inheritance once per group.
Use spacing and headings to separate these groups, without nested cards or decorative status icons.
Healthy automatic refresh needs no persistent visible caption; refreshing, partial data, and errors do.
