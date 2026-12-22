# Ink across the app

[Design system](../../DESIGN.md) · [Workbench](workbench.md) · [Reading](reading.md)

## First use and account state

Lead with the next useful action. In [Getting Started](../../components/GettingStarted.tsx), distinguish a real account from read-only samples. Make the source of a sample clear before the reviewer opens it. Keep saved work accessible when signed out. Wait for the selected account's preferences before presenting setup, notification or tour choices. A change of account must never show the previous account's answer.

Offer a specific recovery for a failed connection, provider or local path. Keep the current content visible during background refresh. Differentiate a genuinely empty queue from filters that exclude every result, a pending read and a failure.

## Navigation, search and saved work

Keep the title bar usable with multiple tabs and long names. Each tab owns its review position. Back and Forward follow history. The queue breadcrumb returns directly to the list. Switching a sidebar destination, selecting a row and opening a PR have distinct effects. Preserve keyboard focus on return and hide any popover belonging to the suspended workspace.

[Global search](../../components/GlobalCommandPalette.tsx) keeps the query, selected result and action together. Group commands and results by purpose. Retain the repository or worktree beside ambiguous names. Preserve the active result as asynchronous matches arrive. Escape closes the active layer first. A preview is inspection only.

[Saved reviews](../../components/SavedReviews.tsx) identify the source, age and revision. Make a previous explanation readable even if the current PR has changed. Distinguish an unavailable remote from missing local content. Keep imports, saved views and saved explanations separate. Use the same row selection, density, menu targets and narrow-screen treatment as the queue.

## Triage file browsing

Each step shows one PR or stack. Keep the heading, action bar and selected step steady while changing files. Start with the first usable hunk in file order. Each excerpt contains up to ten complete lines with accurate before and after ranges. It samples the current PR, including on re-review. It makes no claim about priority, failures or changes since the last review.

- With multiple files, show the current position and total between Previous file and Next file. Both directions wrap. Keep the filename visible at the end of long paths and expose the complete path on hover.
- With focus in the file bar, Left and Right change files. On the list they change steps. Browsing does not mark the step handled. A single file needs no arrows.
- Include files without patches, show an explicit unavailable state and clear the previous excerpt. Use the selected filename or Open Changes to inspect the full file in the correct PR. Keep the independent full-review shortcut.
- Use only the selected revision's paths and cached excerpts. A new revision starts a new selection. Keep the PR action target independent of which file is visible.

[Card](../../components/GuidedSession.tsx) · [Excerpt logic](../../lib/triage-preview.ts) · [Browser checks](../../tests/triage-browser.ts)

## Local work and terminal

[Local work](../../components/LocalWorkspace.tsx) identifies the repository, worktree, branch and tracking state. Group worktrees beneath their clones. Treat a missing path as recoverable. Keep uncommitted changes separate from commits. Distinguish a local action from an action that will publish to GitHub. Preserve selected files and reading position through refresh.

[Terminal](../../components/TerminalDrawer.tsx) identifies the active shell and folder in its own bar. Allow separate shells, resizing, expansion and docking below or beside the work when there is room. Moving the terminal or returning from Settings preserves the shell. Closing a panel and ending a shell have different consequences. Put exit status and recovery at the point of failure. Respect terminal font, size, line height, zoom and keyboard handling. Check glyphs and cell widths after font loading.

## Conflict resolution

[Conflict workspace](../../components/ConflictWorkspace.tsx) keeps the current file, unresolved count, compared sides and result distinct. Identify the source of each alternative. Pair color with labels, change markers and line numbers. Preserve the reader's position when changing the decision for one block. Make the result inspectable before applying it.

Keep file-level choices distinct from block choices. Show binary, renamed, deleted and unavailable files explicitly. Keep manual edits and suggestions identifiable. Give suggestions a review step. Distinguish a local preview, a checked result, a completed write and a push. Surface stale inputs, failures, retry and undo where available. In a stack, identify the affected member and dependent work before continuing.

## Settings and delivery

[Settings](../../components/SettingsWorkbench.css) occupies a workspace tab. Search, category navigation and selected content share one frame. Explain defaults and repository overrides once per group. Put the live sample near the setting it illustrates. Keep Save, validation and retry reachable on short windows. Distinguish loading, unsaved changes, saving, saved and failed. Keep separate standalone dialog behavior wherever that entry point is used.

[Export and share](../../components/ExplanationDelivery.tsx) use a common header, choices, preview and action area. Show which revision is included and which material will leave the device. Preserve the user's selection when changing options. Keep the form and action area stable when toggling **Show title in link previews**. Reserve the sample's space, wrap long content and bound the lines of preview text.

[Share links](../../components/ShareLinkDialog.tsx) start with preview text off. Make visibility and any repository warning explicit. Distinguish creating, copying and posting a link. Preserve retry, cancellation, expiration and deletion states. Show the real result of each action. Never put a private title into an example preview before opt-in.

The [shared and exported reader](../../src/explanation-reader.css) uses Ink's type and colors. Keep topics, viewed state, source identity, code, diagrams and navigation legible without desktop chrome. Reflow pairs at 850px. Long code scrolls inside its file. Keep hosted, offline and desktop capabilities distinct. Preserve a clear explanation when interactive content or access is unavailable.

## Verification

| Exercise | Check |
| --- | --- |
| Light, dark, increased text size and forced colors | Body text, muted metadata, selected rows, focus rings and code marks stay distinguishable. Use the actual background beneath each label. |
| Keyboard only and reduced motion | All actions have names, a visible focus owner and a way back. Drawer movement, indicators and animated diagrams convey no exclusive information. |
| A narrow pane beside a dock, a short laptop window and a wide display | Keep primary actions, unsent work and recovery reachable. No horizontal page scroll. Keep overflow with the relevant code or table. |
| First use, signed out, empty, stale, offline and partial results | State what is known, what is missing and how to continue. Keep usable saved data visible. |
| A large queue, long stack, deep diff and busy background sync | Preserve mounted rows, click targets and the reader's anchor. Scope styling to the affected element. Avoid ancestor selectors that restyle a whole diff when slices mount. |
| Share preview off and on, exported HTML and hosted link | Preview text matches the choice. Switching options leaves the form steady. A narrow reader preserves source order. |

See [continuous integration](../continuous-integration.md) for the automated coverage. Use [the asset guide](../../icon/README.md) for platform icons, monochrome menu artwork, favicons, motion and static alternatives.
