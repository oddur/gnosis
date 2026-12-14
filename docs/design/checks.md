# Checks, jobs and dependency graphs

[Ink design system](../../DESIGN.md) · [Product principles](../../PRODUCT.md)

## Workflow dependency graph

[WorkflowGraph](../../components/WorkflowGraph.tsx) extends Checks with a searchable workflow sidebar and an icon-labelled List/Graph segmented toggle whose shared bordered surface, blue selected accent, and ring border reinforce its `aria-pressed` state. Checks compresses the PR heading and supporting metadata to give evidence more room.

Stacks add a source-PR selector with attention counts. One shared toolbar groups List/Graph, the source-PR selector, Workflows toggle, selected workflow name and GitHub link, View, highlight filters, Next issue when issues exist, freshness, bulk rerun, and refresh. Groups wrap as space requires and remain accessible above open details.

At viewport widths ≤1450px, freshness uses a clock with its checked-time title and screen-reader text; wider layouts show the text inline. The View menu holds revision, job count, and workflow source details.

The left workflow sidebar is 260px wide on desktop. Its summary repeats the Checks tab outcome for the selected PR from the same check snapshot. It lists every source of checks, failures first and then by name, like List: Actions workflow runs, plus one entry per other app or status provider (for example a CI service reporting check runs) and one for Actions jobs whose run is not listed.

Each entry shows a status icon and text. Selecting a provider shows its checks as standalone job cards, failures first, with an external link per check and no dependency arrows. While an Actions graph is shown, failures it does not draw stay named in a notice with a Show action, so the graph never looks green while the tab count is red.

The toolbar and heading counts include these entries. Duplicate names include file/event context. Exact job totals come from cached API counts for that run attempt; matching revision/attempt check evidence supplies provisional N+ totals, and unknown totals read “Jobs: —”. Search matches names, paths, and events locally.

Arrow keys, Home, and End move focus without selecting; Enter selects. Close or Escape returns focus to Workflows. With multiple workflows, desktop defaults open; at viewport widths ≤1000px it defaults closed and opens as an overlay drawer with the graph inert. The workflow session retains manual open/closed state.

The source-PR dropdown remains in the toolbar. Cold workflow loads use a centered, padded canvas state with a small animated node-and-connection motif, a readable heading, and phase-specific supporting text. Show elapsed seconds after five seconds without live-region timer announcements. Respect reduced motion, keep navigation usable, and omit canvas zoom controls until jobs exist.

Errors and empty workflows have distinct static states. Workflow selection retains the current graph until the target is prepared, with a spinner on the pending sidebar row. Swap the graph and its viewport together before paint. Restore each visited workflow’s pan and zoom for the same topology; late selection responses cannot replace a newer selection.

Measure current canvas bounds when fitting so delayed resize notifications do not recenter the graph twice.

### Loading and cache behavior

Opening Checks warms the first PR needing attention, falling back to the first PR, subject to the API reserve. Without a saved selection, Graph also prefers that PR and chooses a workflow needing attention before an active or completed healthy run. When no Actions run or job needs attention but another provider fails, Graph opens that provider.

Leaving Checks drops queued preparation. Cold graph loads use interactive priority: jobs and workflow sources load concurrently, with at most three opted-in HTTP reads, paced request starts, and shared backoff. Writes and ordinary background reads remain serialized.

The backend reads workflow YAML at the run's immutable revision. Jobs flow left to right along declared prerequisites; matrix and reusable-workflow groups expand into their jobs. Show actual reported statuses with icons and text. A failed prerequisite is supporting context, not an inferred replacement for a downstream job's status. Missing mappings stay disconnected and carry an explicit notice whose summary names what is missing, such as jobs without dependency arrows or an unreadable workflow source.

The last explicit List/Graph choice is a global user preference, restored before rendering across navigation and restarts. Direct links to a specific check or external provider can open List temporarily without replacing that preference.

### Nodes and failure detail

Job nodes use panel surfaces, thin borders, compact 13px names, and 12px status, duration, and context text. Selection uses the existing accent surface; failed jobs and their outgoing dependency paths use the danger color. Filters emphasize matching surfaces while retaining the dependency structure and full-contrast job text.

Hover or keyboard focus traces the job’s immediate incoming and outgoing connections and dims unrelated paths. Preserve the backend’s orthogonal routes and separate attachment points so edges avoid unrelated cards. Inputs stay on the left and outputs on the right; the layout engine orders ports to reduce crossings instead of following dependency declaration order.

Show secondary text only for useful context, such as active steps, grouped jobs, and failed prerequisites; do not repeat job names. Reuse the workbench focus treatment and flat canvas controls; introduce no new palette or type tokens.

Individual failed-job cards reserve 232px before annotations arrive, keeping node positions stable. Show the failed step and selectable annotation title/message in the card body, separate from the header button that opens details. Short annotations need no extra action. Overflow exposes “Show full annotation”; multiple annotations expose “Show all N annotations.” Expansion increases the card from 232px to 440px, with full content scrolling inside for long output; “Show less” collapses it.

Expansion reroutes edges through the Electron cache-only projection without GitHub calls and survives List detours. Notice annotations stay out of graph cards. Cached annotation evidence must match the exact job, run, attempt, and revision. The existing background details preloader prioritizes failures and starts when a snapshot is observed; the graph shares its cache without a separate network loop.

Details read cached content first and retain it during refresh, with a small header spinner and accessible refresh status.

### Keyboard, menus and filters

Right-click or Shift+F10 on a graph node opens the existing context-menu surface for details or group expansion, dependencies, and GitHub. Individual jobs also offer “Re-run failed jobs in workflow” and “Re-run entire workflow.” Disable reruns for running workflows, pending/requested reruns, and known read-only access; backend permission and revision guards remain authoritative. Keep requested/error feedback visible in the graph workspace.

The View menu offers Adaptive, Compact, and Off radio choices under Parallel jobs. Adaptive is the default: graphs with more than 16 nodes group eligible sets of at least six parallel nodes, largest first, until the planned count is 16 or fewer or no eligible sets remain. Smaller graphs stay open.

Compact groups eligible sets of at least three; Off disables inferred stages. Eligible nodes have identical prerequisites and dependants and only finished successful, neutral, or skipped jobs. Active, failed, cancelled, unknown, and mixed groups stay separate; matrix and reusable-workflow groups retain their independent expansion.

Plan stage selection before manual expansion, so opening one stage never collapses another. Grouping follows workflow complexity, not window size.

Put keyboard and graph help first in the View popover, followed by visibility, parallel grouping, and source metadata. Keep help wording aligned with the visible Show dependencies control. Save grouping in local preferences; a save error keeps the session choice and explains the failure. Mode changes project prepared workflow data without GitHub requests.

Each job offers Show dependencies: ancestors and descendants, excluding unrelated siblings; Back to workflow restores the full scope. Retain names and reported statuses of direct prerequisites outside that scope. Failed outside prerequisites have a visible notice and a Reveal action that returns to the full cached workflow without a network request.

Show skipped and Show passed and neutral are independent checkboxes in View. Passed and neutral means successful or neutral jobs; failures, cancellations, running jobs, and unknown statuses remain visible. When a toggle is off, equivalent jobs collapse into short count summaries while retaining dependency arrows.

Only jobs with identical prerequisites and dependants can share a summary. Clicking a summary restores that category. Both categories start visible. Jobs carrying outside-prerequisite evidence stay visible when these categories are compacted.

The shared toolbar’s highlight group shows All jobs, Needs attention, and Running; attention and running counts are scoped to the current graph. Needs attention brings the first issue into view; Next issue cycles through affected jobs and opens their details, expanding a group when needed. Filters and dependency tracing use surface and edge emphasis; keep whole-card opacity and text contrast intact. Running brings the first active job into view.

### Job inspector and trace

Selecting a job opens and focuses the existing output, steps, annotations, logs, and rerun tools. The workflow sidebar folds away while details are open. At workspace widths above 650px, the inspector sits beside the canvas. At smaller widths it covers the canvas and the graph is inert. Failed Actions jobs open their searchable logs. Source previews the annotated lines at the check revision and links to Changes. Keep rerun scope explicit.

Trace in the inspector and Show dependencies on a job use the same focused projection. Stack jobs vertically in dependency order, with direct connections between adjacent cards and longer connections routed around the column. Keep step lists and full annotations in the inspector while tracing.

Full graph returns to the horizontal canvas with the inspector open. A sticky detail toolbar keeps Close, Previous, Issue n of m, and Next available while output scrolls. An expandable Needs/Feeds summary lists mapped prerequisites and dependants with reported status and outside-view Reveal actions.

Close or Escape, including from issue-navigation controls, returns focus to the currently selected graph job, then the originating control or Graph as fallback. Start graphs at readable 1:1 scale. Center each axis that fits; otherwise show the top of the overview or anchor the focused/selected job.

Pan or use the draggable map to explore larger graphs. The map uses danger for attention and warning for running jobs; graph nodes retain status text and icons. Accessible edge names state “target requires source.” Canvas controls provide zoom, Fit entire workflow, and Readable size; the latter restores full-size text.

Reframe when the canvas resizes, topology changes, or the focused job changes, including opening and closing details. Status-only updates preserve pan and zoom. Keep the graph mounted during List detours, including External checks, and restore its selected job on return. Account/revision-scoped session state preserves source PR, run, group expansion, visibility, dependency focus, and viewport.

Preserve a saved graph after refresh failure, explain its freshness, and offer Retry workflow.

## Workflow job steps

Individual Checks graph nodes show a compact step list with status icons, names, and durations. Preview three ordered steps around the running step, then a failure, then the latest completed step. Show all steps expands the full list; grouped nodes keep their job summary until expanded. Keep dependency routing outside the card, preserve the existing header action for details, and expose full truncated step names and status in tooltips.

Expansion uses cached workflow data and backend layout. Remember it within the current workflow session. Timestamp-less steps show no invented duration.

## Bulk reruns

Bulk check reruns are available in the stack overview and Checks toolbar. Group by workflow run; failed workflows rerun failed jobs and dependents, while any cancelled job makes the run use all jobs. Confirm the affected PRs and workflow scope. Exclude running workflows and external providers; retain accepted requests after partial failure so Retry only submits remaining workflows.
