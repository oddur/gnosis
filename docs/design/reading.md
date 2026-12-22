# Explanations, source code and diagrams

[Ink design system](../../DESIGN.md) · [Product principles](../../PRODUCT.md)

## Explanation reader

The empty Explanation tab leads with one **Generate explanation** button that uses the repository's defaults, with one muted line under it on what it will use: the style, the model and effort, how many files, and that it runs on the reader's AI tool, shows in Activity and does not use the daily briefing limit.

Every choice (style, model, exclusions, Reduce noise, Split large changes by section, Choose files, Remember) folds under one **Options** disclosure below it, closed by default and open for local work, where choosing the files is the point; a privacy notice and an invalid-choice note stay outside it (#690).

Generate opens a compact explanation setup dialog before starting the model. Styles and independent generated/test exclusions are visible first; file and folder choices, search, and hidden-extension tags are disclosed on demand. Explicit file choices override rules. Remember repository defaults only on explicit opt-in at generation; regeneration restores choices from the displayed explanation.

Keep setup, loading, and error states keyboard accessible with a stable footer and a scrollable body. Bulk starts share one setup dialog and retry only unfinished targets.

While an explanation is being generated, show its stages as Task Rows in an empty pane: read PR and context, plan topics, write topics (each planned topic with its own status), check text, write overview, render code, with elapsed time in the header. A finished topic offers Read, which opens it in the reader while the rest are written; unwritten topics show placeholders and the explanation updates in place when it is saved.

A failed build keeps its rows with each error inline. A screen reader hears phase changes and the outcome, not each tick. Regeneration keeps the saved explanation visible with a compact status above it and a Show progress disclosure for the rows. Coalesce activity notifications into one in-flight read plus a catch-up read, suspend reads in hidden tabs, and recover with Retry progress when local activity is unavailable.

A generated result with no sections retains its overview and offers Generate again and Changes.

### Reading controls and position

[ExplanationReader](../../components/ExplanationReader.tsx) presents the overview, paired sections, and ending in one vertical scroll surface. Keep the compact section picker, Previous/Next section controls, shared Viewed count, and review actions above it. Changes and Explanation show the same short progress bar before the count when space allows.

Inline explanations, Diff appearance, and Ask a question are global toolbar controls; do not repeat them in each section. Keep navigation and actions on one row when space allows, wrapping only in narrower containers. Next section stops at the last section and never changes Viewed state or submits a review.

Explicit section jumps scroll smoothly unless reduced motion is enabled; restoring a saved position remains immediate. Code is directly available beside its explanation, without an Inspect code gate. Each section owns its prose and evidence; file and line links target that section even when a path recurs elsewhere.

Full text is the default. **First paragraph only** folds ordinary multi-paragraph topics to the opening paragraph without regenerating the explanation. **Show full text** expands one topic. Leave structured Markdown, linked evidence, verification notes, checks and diffs intact. Ask about this opens the clicked topic’s chat, keeping each topic’s unsent text and code quote separate. The toolbar’s Ask a question remains available throughout the document.

Multi-topic explanations offer a collapsible Topics navigator beside the Reader. Its entries follow the reading section and show each topic’s file, file count and viewed state. At 1072px and below, Topics temporarily covers the left side and closes on selection. A citation jump focuses its line in the shared diff. Back to explanation or Escape restores the original citation and its position, including after chat changes the available width.

Within a wide section, the shorter column remains visible while its companion continues scrolling. Sticky positioning ends at the section boundary. A column taller than the reader uses a negative top offset so its lower content remains reachable. Disable column stickiness when the reader stacks prose above code. Use the reader's available width for this transition, including when chat is open.

Retain one saved reading position per explanation and revision. Section navigation moves the complete pair. Code mounts before entering view and remains mounted to preserve draft comments and context expansion. Track the current section with logarithmic layout reads and batch sticky-column measurements before style writes.

Explicit navigation cannot steal focus from a newly opened control. Optional How to use this explanation guidance lives in the overview, not in a blocking tour. Viewed progress is shared with the existing review workspace and is independent of reading position; neither reading nor marking Viewed submits a review.

Keep source PR attribution distinct from the submission destination. The ending identifies files outside the explanation and provides explicit Changes and review actions.

## Discussions and shared diffs

**Changes threads.** Inline discussions are the default. Threads moves published discussions to a right panel, grouped by source file, with links to the matching side and revision. The panel overlays a narrow diff and closes on a jump. Local draft links lead back to the editor in the diff. In a combined stack, open the source PR to reply.

**The Shared Diff Rule.** Diff presentation is shared: Changes ([PrFileInspection](../../components/PrFileInspection.tsx), [ChangesDiff](../../components/ChangesDiff.tsx)) and Explanation topics ([SlideView](../../components/SlideView.tsx), [ReviewDiff](../../components/ReviewDiff.tsx)) render diffs through the same components.

A topic's file uses the code-tier [DiffFileHeader](../../components/DiffFileHeader.tsx), ChangesDiff for its hunks, and [useDiffFileModel](../../components/useDiffFileModel.tsx) for gaps, reveals, tree-sitter breadcrumbs, Show whole function and structure loading, so a change to diff presentation lands in both at once.

Topics add only what Changes has no use for: the topic's subset of hunks, inline explanations, review-check pins, the expand button, and the file summary below the header. A gap between a topic's hunks that holds changes the topic left out reads "Other changes, not in this topic" and reveals only the unchanged lines next to its hunks.

The file header and the hunk headers pin inside the scroller the topic's code is in: the Explanation document, or the code pane in the split and focus layouts. Check both surfaces in screenshots and tests; `npm run test:browser:docker -- --explanation-parity` fails when a topic stops rendering through the shared components.

### Files, hunks and structure

**The diff stack's hierarchy.** A stack of diffs reads in three levels: file, then hunk (its scope), then code. Space and type carry the levels; tints only support them. Changes and Commits run edge to edge, with a 16px gap between files. Each sticky file header keeps Viewed and Viewed & next in reach.

Other commands use icons with accessible names. The file chevron folds the code independently of viewed progress. Explanation and Conflicts retain their frames around the shared code headers. The file name is the strongest mark: `--type-diff-file` (14px) mono at weight 650 and full contrast, with its folders muted.

A hunk header is a step below: 30px high instead of the file header's 44px, on a surface between the hunk-bar tint and the code, with its words at the 12px caption size. Only its innermost definition is at full strength and weight 600; the parent definitions are muted. Each hunk header has `--diff-hunk-air` (8px) of the code's surface above it, drawn as its top border.

When it pins, that border slides under the file header, so the pinned bar stays where it was, and ChangesDiff's jumps subtract the border. The outline row under the file header ("Changes 2 functions") is 28px high and its label is muted; its symbols stay at full strength. The trailing "N more lines · Show" row is muted until the pointer is on it, and has the same 8px of air under it.

Code rows keep their compact 20px line height.

**Code structure in diffs.** Three parts of the shared diff follow the code's structure, in Changes and topics alike. *You are here* ([lib/diff-here.ts](../../lib/diff-here.ts)): the line a pinned crumb, an outline symbol or a review check takes the reader to gets a band of a deep code-tier blue under its text and its line number in `--code-ring` on the same band; it pours out from the gutter, blooms, settles and fades over 2 s, and stays still under reduced motion.

It is the app's one "here" signal; the band keeps at least 80% of the line's text contrast on every code theme and on added and deleted lines. Its one steady variant (`WRITTEN_CSS`) marks the lines a conflict resolver wrote, which neither side had (#445 item 10): the section's settled 12% band, never animated, on the row and its line-number cell, with the number in `--code-ring`.

The conflict's card names the count ("1 line written by Gnosis (neither side had it)") with a swatch of the mark, and each marked row carries an accessible description. *Show scope* ([lib/show-scope.ts](../../lib/show-scope.ts)): the definition around a change shows whole when that costs at most 10 lines above and 10 below what the hunk shows, joins two of its hunks across 20 lines or fewer, and walks out to the next definition while it still fits; its line numbers sit on a quiet blue block, rounded at its first and last line, that marks it, and its hunk header offers Collapse.

Settings › Appearance › Code intelligence turns it off. *The outline* ([DiffOutline](../../components/DiffOutline.tsx)): one code line under the file header names the symbols the changes touch, each marked added, modified or removed by icon and colour; choosing one goes there as a pinned crumb does; expanded, each has a Viewed tick kept beside the file's own, and ticking them all offers Mark file viewed rather than collapsing the file by itself. `npm run test:browser:docker -- --breadcrumb-nav` checks all three with breadcrumb navigation.

### Terms, evidence and drafts

**Terms, details and provenance.** A defined term ([lib/explanation-terms.ts](../../lib/explanation-terms.ts)) reads in the prose's own type with a 1.5px dotted `muted-foreground` underline that turns `ring` on hover; its definition opens in a `popover` card (8px radius, 1px `border`) on hover, keyboard focus or click, and closes with Escape or its Close button, returning focus to the term.

An undefined marker is plain text. The overview's context ends with a compact Glossary disclosure. A section's optional details sit under its prose as a quiet "More detail" disclosure that renders its Markdown and excerpts only when opened; excerpts in it use the shared diff. The overview's foot carries one 12px muted provenance line ("Explains head `abc1234` against base `def5678` · model · when") with the revisions in the code face; unknown values are left out.

Directly above the provenance line sits the shape line ([lib/explanation-shape.ts](../../lib/explanation-shape.ts)): one 12px `muted-foreground` line, the shape's name at weight 600 in the same ink, "· also …" for extra shapes, then where it came from ("Detected: reason", shown in full; "Set by you"; "Detected earlier."; or General's "No specific shape matched…") and a Change text button, underlined in `border` and turning `foreground` on hover, with the `ring` focus outline.

It has no badge, fill or colour of its own, and it shows nowhere else: not in queue rows, the drawer or Triage. An explanation saved before shapes has no shape line. An explanation with one section, of any shape, has no Change overview: the overview's context, shape line and provenance follow its prose above a 1px `border` rule.

The optional cross-check's Unconfirmed label uses the warning status surface and ink, with its note in muted 12px text.

Draft comments within the Explanation document use opaque `card` surfaces and `card-foreground` text with existing borders, preserving contrast in both themes. This treatment is scoped to the reader and adds no palette tokens. Chat retains the shared dock, and an interactive explanation temporarily occupies its section's code column while the underlying code remains mounted.

## Explanation diagrams

D2 diagrams use a fitted, bordered preview within their explanation section. Named navigation and the active explanation support manual inspection. The existing dialog expands the diagram into the shared pan-and-zoom viewer. Its active explanation sits beside the canvas and moves below it at narrow widths.

Additional notes start collapsed. Focus changes highlight exact entities on a stable board while preserving layout and zoom. Explicit walkthroughs offer optional auto-play. Maps, comparisons, and older diagrams without a declared kind use named views without auto-play. Surrounding controls, surfaces, and text use the workbench system.

SVG typography and diagram colors stay scoped to the diagram. Reduced motion removes animation and transitions. Source disclosure and a local retry keep errors recoverable. Saved Mermaid diagrams retain their renderer. See [D2 explanation behavior](../../docs/d2-explanations.md).

Mermaid diagrams, in PR descriptions, comments, chat and explanation sections, render inline at a readable scale: the width fits when node labels stay at least 85% of Mermaid's 14px, otherwise the diagram keeps its natural size and pans sideways. The box is always as tall as the diagram, so nothing is cut off vertically and a plain vertical wheel scrolls the page.

Drag, sideways swipes and arrow keys pan; ⌘/Ctrl-wheel, pinch and + / − zoom; 0 resets. Zoom, Fit, Reset, Expand and Copy source appear at the top-right on hover or focus. Expand opens the same canvas in the full-window dialog, where the plain wheel pans and Escape closes.

Implementation references: [global styles](../../src/globals.css), [Explanation reader](../../components/ExplanationReader.tsx), [shared narrative and code](../../components/SlideView.tsx), and [code highlighting](../../lib/highlight.ts).
Sidecar snippets illustrate the primitives without a React or Tailwind runtime; application components remain the implementation source.

## Change emphasis

These rules apply wherever the interface shows what changed: diffs, explanation diagrams, the dependency graph, and their exports.

- **Name every change in words.** Each change says what it is: "Added", "Removed", "Changed", "Moved", or a + − ~ glyph that screen readers hear as a word. Colour, a dash pattern or a strike-through can support the word, but never replaces it.
- **Change emphasis never shifts layout.** Turning change highlighting on or off keeps every element in place. Reserve the space for a mark on unchanged items too, for example a hidden label row, so nothing reflows when the marks appear.
- **Border every tint in its own hue.** A tinted area, such as a node, chip or band, has a 1px border of the same hue with at least 3:1 contrast against the tint, for example `--accent` with a `--ring` border. A tint without a border is not a change mark.
- **Use the diff hues for change computed from the code.** Change marks computed from the code (the dependency graph and its export) use the same hues as code diffs, because readability comes first: green for added (`--color-success`, a `--status-success-bg` tint) and red for removed (`--color-danger`, a `--status-danger-bg` tint, dashed). Changed and moved keep the accent ring, never green or red. A moved node's old place, and the edges that changed only because of a move, are neutral, because a move is not a removal. Model-drawn diagrams keep their accent role colours for now.
- **Keep the diff hues for change.** Category fills (D2's AA and AB fills, kinds, groups, owners, languages) never use the diff hues: green, red and amber (`--color-warning`). A diagram's neutral base fills may use the accent family, so a "changed" mark always carries the word Changed.

## Model selection

Model and reasoning effort share one trigger. Show the selected model and a quiet effort badge; opening the popover exposes model search and native radio choices for supported effort levels. Changes use the existing preference actions. GitHub sync status belongs in Activity, with its checked time, pause/error detail, and refresh action, using the queue's existing snapshot rather than a second fetch loop.
