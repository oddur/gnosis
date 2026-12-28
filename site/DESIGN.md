---
name: Gnosis website
description: Website for the open-source Gnosis code review app.
colors:
  canvas: "#fdfdfd"
  surface: "#f6f6f7"
  paper: "#fff"
  sidebar: "#f3f3f4"
  ink: "#28282b"
  strong: "#131316"
  muted: "#54545c"
  blue: "#214da9"
  primary: "#2755bb"
  on-primary: "#fff"
  selected: "#e4edff"
  line: "#dddde0"
  input: "#cacace"
  hover: "#ececee"
  focus: "#345fc1"
  added-bg: "#e4f4e8"
  added-ink: "#146436"
  removed-bg: "#fce9e9"
  removed-ink: "#a62d3a"
  dark-canvas: "#1a1a1c"
  dark-surface: "#222225"
  dark-paper: "#222225"
  dark-sidebar: "#141416"
  dark-ink: "#e2e2e5"
  dark-strong: "#f6f6f7"
  dark-muted: "#ababb1"
  dark-blue: "#99bcff"
  dark-primary: "#87afff"
  dark-on-primary: "#091b38"
  dark-selected: "#24314b"
  dark-line: "#363638"
  dark-input: "#47474c"
  dark-hover: "#2b2b2e"
  dark-focus: "#9bb8ff"
  dark-added-bg: "#1c3025"
  dark-added-ink: "#8acfa0"
  dark-removed-bg: "#382426"
  dark-removed-ink: "#ff9f9e"
typography:
  display:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 4.4vw, 4rem)"
    fontWeight: 600
    lineHeight: 1.06
    letterSpacing: "-0.035em"
  product-display:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.25rem, 3.5vw, 3.15rem)"
    fontWeight: 600
    lineHeight: 1.06
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.75rem, 2.7vw, 2.3rem)"
    fontWeight: 550
    lineHeight: 1.18
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "23px"
    fontWeight: 550
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
  source:
    fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 2
  feature-title:
    fontFamily: "Onest, ui-sans-serif, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 550
    lineHeight: 1.25
    letterSpacing: "-0.02em"
rounded:
  inline-code: "3px"
  tag: "4px"
  control: "6px"
  layer: "7px"
  default: "8px"
  assembly-mobile: "10px"
  container: "12px"
spacing:
  4: "4px"
  8: "8px"
  12: "12px"
  16: "16px"
  20: "20px"
  24: "24px"
  32: "32px"
  48: "48px"
  56: "56px"
  72: "72px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-large:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.control}"
    padding: "13px 20px"
  button-play:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.blue}"
    rounded: "{rounded.control}"
    padding: "7px 12px"
  button-icon:
    backgroundColor: "transparent"
    textColor: "{colors.blue}"
    rounded: "{rounded.control}"
  navigation:
    textColor: "{colors.muted}"
  product-intro:
    padding: "40px 0 36px"
  privacy-section:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    padding: "56px 0"
  tag-preview:
    rounded: "{rounded.tag}"
    padding: "2px 7px"
  layer:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.layer}"
    padding: "10px 22px"
  layer-open:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.blue}"
  source-pane:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.default}"
  source-removed:
    backgroundColor: "{colors.removed-bg}"
    textColor: "{colors.removed-ink}"
  source-added:
    backgroundColor: "{colors.added-bg}"
    textColor: "{colors.added-ink}"
  command-copy:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.default}"
    padding: "14px 14px 14px 18px"
  feature-tab:
    textColor: "{colors.muted}"
    padding: "14px 6px"
  feature-tab-hover:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.strong}"
  feature-tab-selected:
    textColor: "{colors.blue}"
---

# Design System: Gnosis website

## Overview

**Creative North Star: "Change, unpacked"**

The website presents Gnosis as an open-source tool, with a developer explaining its behavior to another developer. Headings that say what the reader gets, factual captions, and plain installation instructions carry the content. Onest, neutral surfaces and blue actions carry Ink from the app to the site.

The product summary sits above a full-width, readable crop of the Brief. The page then says each thing once, in the order a visitor asks: what does it look like in use (the tour), why does it matter, how does it explain a change, what does that look like on real PRs (and how do I share one), what is the review like, where does my code go, and how do I install it. Fine lines explain relationships. Motion shows a mechanism, while text and manual controls preserve its meaning without movement. The header and footer carry the source, docs and license links.

This system covers the website in `site/`. The repository root design files describe the desktop application. The source of visual values is `src/styles/global.css`, with behavior in `src/components/` and `src/scripts/`.

**Key Characteristics:**

- Ink surfaces follow the system theme by default. Blue marks actions, focus and selection.
- Moderate, close-set headings that say what the reader gets.
- A product summary and real application screenshot before interactive examples.
- Plain privacy statements that match the docs, with links to them.
- Connected layers that preserve context around the selected contribution.
- Synchronized before/after mechanisms with visible counts and corresponding source changes.
- Real screenshots with captions and explicit sample context.
- Flat surfaces, fine borders, and purposeful motion.
- Factual descriptions, visible project links, and plain installation instructions.

## Colors

The website maps the [desktop Ink palette](../DESIGN.md) to CSS roles in `src/styles/global.css`. System is the default. The header offers System, Light and Dark. Apply a saved choice before first paint. Returning to System removes the override and follows live OS changes. When storage is unavailable, the picker still works for the open page. The header, footer, docs, search, changelog, interactive demo and download controls share that choice.

### Primary

Pair `primary` with `on-primary` for the main action. Use `blue` for links and selected labels, `selected` for a full row, and `focus` for a keyboard outline. Hovering a filled action mixes in 12% of the strong foreground.

### Secondary

Keep added and removed text on the corresponding green and red fills. Keep plus and minus markers and the current line outline in both themes.

### Neutral

Use `canvas` for the page, `surface` for the tour and code, `sidebar` for docs navigation and `paper` for controls. Separate regions with `line` and outline controls with `input`. Use `strong` for headings, `ink` for reading and `muted` for metadata. The comparison and public diagrams retain their original artwork.

**The State Evidence Rule.** Pair selected colors with structural changes, text, or symbols that explain the state.

The sidecar includes derived OKLCH ramps for color inspection. These ramps are previews, not additional implementation tokens.

## Typography

**Display and body font:** Onest, with UI sans-serif and system fallbacks. The website serves the variable font locally with weights from 100 to 900. A preloaded WOFF2 subset contains Latin and common UI symbols; a second subset loads only for extended characters. Both preserve the original font metrics and glyph coverage.

**Source font:** SFMono-Regular, Consolas, Liberation Mono, then monospace. File labels use the generic monospace family.

Headings use balanced wrapping, moderate weight, and negative tracking. Section headings stay compact enough to read as feature labels. The hierarchy in frontmatter maps the implemented roles, without a fixed scale ratio.

- **Display:** general page headlines. At widths up to 390px, the size becomes 2.5rem.
- **Product display:** the homepage introduction. At widths up to 900px, its size becomes `clamp(2.1rem, 5.6vw, 3rem)`.
- **Headline:** section headings. Assembly titles use a smaller size (24px), line height (1.3), and tracking (-0.025em).
- **Title:** the explanation within an open PR layer. PR summary titles use 18px and weight 550.
- **Body:** the default document text. Section introductions use 17px with line height 1.65.
- **Label:** supporting metadata. Navigation uses 14px, and source controls use 12px.
- **Source:** code in the demonstration. PR numbers and step counts use tabular numerals.

Release text uses 16px with line height 1.7 and a maximum width of 75ch. Explanation text uses 14px and a maximum width of 54ch.

Feature titles use the `feature-title` role and become 23px on mobile. Feature descriptions use line height 1.65 and a maximum width of 66ch.

**The Source Type Rule.** Reserve monospace for code, commands, and file labels.

**The Outcome Headings Rule.** Each section and feature title says what the reader gets ("After a push, read only what’s new"), in plain words. The text under it names the feature and says how it works. No numbers, internals or test results on the homepage: the docs carry those. Use captions to describe what the screenshot shows.

## Layout

The shared frame has a maximum width of 1440px and horizontal padding of 56px. The stylesheet uses contextual spacing, not a universal spacing multiplier. Frontmatter records the recurring steps.

The homepage has eight sections, in order: the opening (product copy, then the Brief), Watch the 2-minute tour (the video and its chapters), Don’t merge what you don’t understand (why, with the same PR on GitHub and in Gnosis), Know what you’re approving (three explanation features and the interactive example), See it on real PRs (the showcase, then Bring your team along, on sharing), Get through your review queue (the feature tour, from Triage to Worktrees, and one line on the rest of the app), Your code stays between you, GitHub and your AI tool (privacy, on the technical surface), and Install Gnosis (with Try it before you sign in). Each feature is described in one place only. The opening names the release highlights in one line, and links to the sections that describe them.

The product introduction is one column up to 1100px: the headline (maximum 22ch, so two lines on a laptop), the lead (60ch), the actions, the facts in one line, then the release callout. Wider than 1100px, it uses columns of `minmax(0, 1.05fr) minmax(0, 0.95fr)` with a 64px gap, aligned to the top. The left column holds the headline (maximum 18ch), the facts and the release callout. The right column holds the lead (18px, line height 1.6, 44ch) and the actions. The two columns end at about the same height, so no column is empty. The Brief follows at the full frame width, so its text reads at about the app's own size on a laptop. The Brief starts at y≈508 at 1440×900 and y≈564 at 1024×768, in the first screen. The introduction has 40px top padding and 36px bottom padding.

The introduction actions wrap with gaps of 16px by 24px. The download for the visitor's system sits beside an outlined secondary button, "See it on a real PR", which opens the lead showcase link. A blue text link, "Watch the tour", follows and jumps to the video. The version and system sit under the download. Below a fine rule, four checked facts state the plain credentials (free and open source, the systems, your own Claude Code or Codex, no Gnosis server sees your code): two columns on desktop, one line from 761px to 1100px, one column on phones. Under them, the release callout (`src/components/ReleaseCallout.astro`): a plain "New in 0.44" label in muted 13px text (not a pill: it is not a control), then three short highlights (a highlight with a docs section of its own is a blue link to it; the others are plain text, so no two items link to the same place), then "See what’s new →" to that release on the changelog page (`/changelog/#v0.44.0`). `getHighlightsNotes()` uses the changelog's own GitHub request: when the built changelog does not have that release, the link opens the release on GitHub. It is one flowing line that wraps, never a band, and it only names the highlights. Keep it to three highlights, so the opening stays short. `highlightsVersion` in `src/lib/downloads.ts` names the release and builds the link, so the next release changes that constant and the items. Up to 760px, "See it on a real PR" becomes the full-width primary button and comes first, and the download becomes the secondary style: a phone cannot install Gnosis, but it can read a shared explanation.

Wide layouts pair explanatory text with evidence. Section introductions use columns of `1fr 0.8fr` with a 70px gap. Open PR content uses `1.12fr 1fr` with a 34px column gap.

Comparison playback spans both columns before the illustration and diff. Its minimum height is 90px on desktop and 150px on mobile. Reserved caption space keeps the diagram stable between steps. Before and After lanes remain vertically stacked at every width.

Release entries separate metadata from prose with a 220px first column and a 55px gap. Horizontal rules define the entries. Screenshots fill their containing column or section. Standalone screenshots retain their original aspect ratio.

The feature tour uses a secondary surface with 48px vertical padding. Descriptions pair columns of `1fr 0.6fr` with a 48px gap and a minimum height of 156px. Enhanced screenshot frames retain an 8:5 aspect ratio across viewport sizes. Images use `object-fit: contain`, which preserves the full capture without cropping.

The install section uses 48px vertical padding on desktop. The other homepage sections use 56px. A top rule separates the interactive example from its screenshot, with 40px margin and 32px padding. The example introduction has a maximum width of 70ch and a 24px bottom margin.

| Viewport | Implemented response |
| --- | --- |
| Up to 1100px | Frame padding becomes 32px. Column gaps and demonstration type become more compact. Release metadata uses 160px. |
| Up to 900px | Product copy precedes the screenshot in one column, with a 28px gap and 24px top padding. Paragraph width increases to 60ch. |
| Up to 760px | Frame padding becomes 20px. Main grids become single columns. Playback precedes the illustration and source. Navigation retains essential actions. |
| Up to 390px | Frame padding becomes 18px. The GitHub header link disappears. The headline uses its compact size. |

Mobile keeps PR dependency order, explanation text, playback controls, and source. Long code scrolls within its pane. Release tables also scroll within their own region.

At widths up to 760px, the seven feature tabs form a grid of columns at least 5rem wide. Feature descriptions become single columns. The showcase section uses 48px vertical padding. Feature descriptions remove their minimum height and reduce their gap to 16px.

## Elevation & Depth

Use neutral fills and fine borders to separate sections. Each open PR uses a full selection tint. Docs screenshots have a macOS title bar with a local theme switch.

**The Flat Evidence Rule.** Use tone, borders, and spacing to separate evidence from its explanation.

## Shapes

Corners stay gently rounded. Primary buttons, source panes, and command containers use the default radius. Assembly and screenshot containers use the larger container radius. PR rows use the layer radius, while playback and enlargement controls use the control radius.

Mobile assembly corners use the mobile radius. Mobile screenshots use the layer radius. The header and footer use the outlined Brackets logo in ink (`/gnosis.svg`) or chalk (`/gnosis-dark.svg`) to match the selected theme. Inline SVG icons use rounded strokes with width 1.7 and a default size of 20px.

## Components

### Buttons and links

Primary buttons are compact filled links with the paired primary foreground, weight 550, and a minimum height of 46px. The large download variant uses 18px text. Header download controls become smaller on mobile, with a minimum height of 40px. Up to 760px the header download uses the white secondary style, so "See it on a real PR" is the one filled button on a phone.

Primary hover changes the fill over 150ms. Text links use blue and gain an underline on hover. Keyboard focus uses a solid focus-blue outline (3px) with an offset (5px). Disabled buttons use opacity 0.4 and a default cursor.

### Navigation

The theme picker uses a native select with a visible focus ring and a compact icon at narrow widths. A manual Light or Dark choice on an individual docs screenshot stays local to that image. Other screenshots keep following the page.

The header pairs a bold wordmark with Review, Explanations, Privacy, Docs, Changelog, Blog, GitHub, and the download action. Current-page links remain underlined. At widths up to 900px, the header removes Explanations, Privacy, Changelog and Blog; Review and Docs stay. Mobile also removes secondary GitHub text, then removes the GitHub icon at the narrowest breakpoint. The GitHub link has `aria-label="GitHub"`, so it keeps its name when only the icon shows.

The opening has no separate row of project links; the header (GitHub, Docs) and the footer (source and license) carry them.

The footer uses the same wordmark, a factual product description, a fine top border, and small text links: Docs, Changelog, Blog, Privacy, source and license. Links wrap onto a separate row on mobile. A keyboard-visible skip link precedes the header.

### Connected PR layers

Native disclosures keep each contribution inspectable without JavaScript. Fine vertical connectors join adjacent rows. An open row takes the selection tint and rotates its chevron. A hover changes only the closed row fill.

The example has three contributions: a concurrency slot, a missing-await fix, and a regression test. The foundation and test show static explanations and source. The fix starts open and pairs synchronized Before/After lanes with the actual removed and added lines.

Each lane keeps Waiting, Running, and Done at fixed positions. Commands A and B retain their identities across both versions. Text reports the slot owner, active count, and peak count. The Before lane marks an exceeded limit in red and explicitly names the failure.

Five frames show A starting, early cleanup, overlapping commands, A completing, and both commands completing. Both versions finish with the same results. Their peaks remain visible: two active commands before the fix and one after it.

The diff preserves red removed and green added lines throughout playback. Thin colored outlines track each execution path independently, with Before and After text markers. A focusable source region supports horizontal keyboard scrolling and uses the shared focus outline. The source explanation states why the missing await lets `finally` run early.

Screen-reader-only prefixes identify the changed lines as Removed or Added. The visible minus and plus markers remain hidden from assistive technology. The source link returns to the guided review screenshot, and the assembly footer links to the feature tour.

Playback starts only after activation. Play, Pause, Replay, Previous step, Next step, and Restart precede the illustration. Previous and Next disable at their respective boundaries. Manual navigation stops playback. Playback also stops when the panel closes, becomes hidden, or leaves the viewport.

Command transforms take 650ms with `cubic-bezier(0.16, 1, 0.3, 1)`. Playback waits 2400ms before its first step, then 4200ms between steps. Reduced motion removes transitions and smooth scrolling. Manual steps remain available, and timed playback remains user-initiated.

Each SVG has a changing title and description that report command locations, the slot state, and counts. Step text uses a polite live region. Without JavaScript, the initial comparison, source diff, static disclosures, and a textual explanation remain available.

**The Stable Comparison Rule.** Preserve object identity and lane positions across steps. Show the cause, intermediate state, and measured result together.

### Screenshots

Real application captures provide the product evidence. Each image has descriptive alternative text, a caption, and an explicit sample-repository label. The enlargement link opens the full image in a new tab and names that behavior. Image borders, rounded clipping, and a small enlargement control frame the capture.

Captures come from the docs screenshot pipeline (scripts/docs-screenshots.json at the repository root): the actual app, rendered from the browser-test fixtures with synthetic data, in `public/docs/screenshots/<name>-{light,dark}.webp`. The opening, tour and share images follow the site theme. With JavaScript, the enlargement link follows it too. `ProductShot` reads each image's size from the file. A `crop` shows one readable part of a capture inside a frame with the crop's aspect ratio; Enlarge still opens the whole capture.

The opening Brief image loads eagerly with high fetch priority. It uses the `crop` of the whole Brief (headline, summary, What changed, sections and Key takeaways) at the full frame width. Up to 700px, `narrowCrop` shows only the What changed column, because the whole Brief would be too small to read on a phone; Enlarge still opens the whole capture. Its responsive sizes follow the frame padding. Other screenshots default to lazy loading and automatic priority. Images retain explicit dimensions, asynchronous decoding, and 960px/1600px source variants.

### Feature tour

Six labeled tabs cover Triage, Changes, Checks, Conflicts, Stacks and Worktrees. Each panel title is an outcome ("See what needs you, and act with one key"). Triage comes first, with notifications, the menu bar panel and the Open in Gnosis extension in its list. Checks holds what blocks the merge and how to fix it, with the failing-check capture (the PR header shows the merge state there too). Each panel pairs a short explanation and a detail list with a real application screenshot; Worktrees uses the `worktree-terminal` capture, a PR on its Worktree tab with a test run in the terminal drawer. The description precedes the image, so the reader knows what to inspect.

Under the panels, one ruled line, "Also in the app", names the smaller features (chat, GitHub comments and reviews, ⌘K search, the token usage report) and links to the docs. It replaces the old "Also included" section.

Tabs use muted text (15px), a transparent bottom border (2px), and the padding in frontmatter. Hover uses strong text on the hover fill. Selection adds a blue underline and weight 600. The shared keyboard focus outline remains visible independently of selection.

Mobile tabs use centered text (12px), padding (12px 2px), and a minimum height (44px), in as many columns of at least 5rem as fit (four on most phones, three at 320px). All six labels remain visible in the grid.

Without JavaScript, the labels link to stacked sections and every screenshot remains available. Enhancement adds tab and panel semantics, selects one panel, and gives only the selected tab a place in the Tab order. Left and Right wrap through tabs. Home and End select the first and last tabs. Space selects the focused tab. Panels accept keyboard focus.

Feature fragments select the matching panel on initial load and hash changes. Modified clicks retain normal link behavior. Ordinary tab activation changes the panel without adding a history entry.

### Explanations, sharing and privacy

Know what you’re approving uses a ruled definition list: a top rule, an 18px term and 15px muted text, in three columns (two from 761px to 1100px, one on phones). The three terms are outcomes: the Brief, research with what it could not check, and the code tags. The interactive example follows under a top rule. The section has no screenshot: the showcase right after it shows real diagrams.

Sharing, Bring your team along, sits at the end of See it on real PRs, under a top rule: a 24px heading beside a short muted intro, then three short ruled points in one column beside the cropped Share link dialog (read in a browser, only people with the link, links expire). The details stay in the docs.

Your code stays between you, GitHub and your AI tool sits on the technical surface with a top rule. Four short statements form a two-column list with 20px terms, each one plain line. Each claim matches the docs in meaning, and links to the docs section that explains it when there is one. The full lists (what an explanation sends, analytics events) live in the docs, not here.

### Tour video

`src/components/TourVideo.astro`, after the opening and before the why section, with a top rule. The captioned walkthrough (108 s, no sound track, sample data) is hosted on `media.gnosis.to`, not in the repository. The video sits in a dark frame with the screenshot border and 12px corners, beside a ruled, numbered list of its three chapters (Catch up, Understand, Unblock), each with its start time; up to 1100px the list moves below it, in three columns, then one on phones. Width and height attributes and a 16:9 aspect ratio reserve the space. Links under the video open the 1080p and 720p files.

The video never starts by itself and uses `preload="none"`, so nothing downloads before Play. Without JavaScript it plays the 720p file, and the chapter list is plain text. The native controls stay on. `src/scripts/tour-video.ts` adds a large blue Play button over the poster, which hides when the video plays, and hides the native controls until then. Up to 600px the button shows only the round 56px icon: the "Play the tour 1:48" label would cover the poster, so it stays only as the button's accessible name. On the first Play it picks the 1080p file when the player is wider than 1280 device pixels, and falls back to 720p if that file fails. Any other failure shows a line that opens the 720p file in a new tab. The video has `tabindex="-1"`, so focus moves to it after Play. It pauses when it leaves the viewport, except in Picture-in-Picture or full screen, and the script leaves alone a video that started before it ran.

The script also turns each chapter heading into a button ("Play from Catch up 0:00"). The button covers its chapter, scrolls the video into view, and plays from the chapter's start (0:00, 0:29.5 and 1:15.75: where the "1 Catch up / 2 Understand / 3 Unblock" stepper in the video changes). The chapter that plays gets `aria-current`, a filled number, a blue title and "Playing ·" before its time.

### Why (cognitive debt)

A short section after the tour video and before Know what you’re approving, with a top rule, using the standard section intro: a plain heading, "Don't merge what you don't understand", and two short paragraphs. It names the problem (cognitive debt from approving code nobody understands) and says what Gnosis does about it in its own terms. No list, no numbers, no pitch words.

Under the two paragraphs, `src/components/BeforeAfter.astro` shows the argument: one PR twice, side by side. "On GitHub" is the PR's Files changed page, with its file and line counts beside the label. "In Gnosis" is the Brief of the same PR's explanation, in a blue border. Each panel is a link: the left one to the PR's Files changed page, the right one to the share link. A white fade at the bottom of each image shows that the page goes on, and carries the link text ("See all 1,249 changed lines on GitHub", "Read the whole explanation"). Under the panels, one centered line asks "Same PR. Which would you rather start with?", then a muted line names the PR and says that the project is not affiliated.

Both images are real captures, never mock-ups. `src/data/before-after.json` names the PR (it must be in `showcase.json`, which gives both links) and keeps its counts from the GitHub API at capture time, so the label matches the images. `node scripts/before-after-captures.mjs` makes them again in `public/before-after/`, with headless Chrome (`scripts/headless-chrome.mjs`, shared with the showcase thumbnails), signed out. Each side has two layouts, each as a 2x file and a `-small` 1x file in `srcset`:

- **Wide** (1280px window, about 1120px of page): the desktop page, shown in two columns wider than 1100px. The diff reads as a long page beside a Brief that fits.
- **Narrow** (420px window, 640px of page): the phone page, from the first file's header through its first hunk, and from the Brief's title into What changed. A `<picture>` source uses it up to 1100px, so the text stays at about its real size: two columns from 701px to 1100px, and one column up to 700px. The narrow image's aspect ratio is set in CSS from the file, so its space is kept before it loads.

The images load lazily, like every homepage image after the opening.

### Showcase

See it on real PRs lists shared explanations of public open-source PRs from `src/data/showcase.json` (repository, number, PR link, title, language, what to look for, share link, and `thumbnail`). Each item is a white bordered card: a thumbnail of one diagram from its explanation on a near-white stage, then a bordered language badge and the repository, the PR title, a one-line hook, small tags for what the explanation shows, then "Open the explanation" and the GitHub link.

The lead (next.js) runs across the grid, its diagram (1200px wide, with the diagram's title and summary) beside its text, with a blue border and larger type. The next three cards share a row; the last two share a row and also put the thumbnail beside the text. Up to 900px the cards form two columns with the thumbnail on top, and one on phones. Every thumbnail box is at least 16:9 of its width, with `overflow: hidden`; beside the text, it also stretches to the card's height. The image is absolutely positioned inside the box's padding, with `object-fit: contain`. A tall diagram cannot make its card taller, so the language badges and titles of a row line up. All cards, the lead too, use the same 12px tags. "Open the explanation" never wraps; when the row is too narrow, the GitHub link moves to the next line. The title link covers the card, and the card shows the focus ring when that link has keyboard focus; the GitHub link sits above it with its own ring. A muted line says that the projects are not affiliated and that Gnosis wrote each explanation from the public PR.

Thumbnails are WebP files in `public/showcase/<repo>-<number>.webp` (600px wide; the lead 1200px). `Showcase.astro` reads each width and height from the image file; the alt text is in `showcase.json`. A missing file fails the build. `node scripts/showcase-thumbnails.mjs` makes them again: it opens each public share link in headless Chrome and captures the diagram that `thumbnail.diagram` names (an illustration's stage only, or the top of the Brief, from its header into What changed, when no diagram is named). tokio uses its §1 illustration, "Top-level slot scan order". `keepWidth` keeps the left part of a diagram too wide to read, and `withTitle` keeps the diagram's title and summary.

### Download choice

`DownloadChoice` shows the download for the visitor's system from the latest stable release: the .dmg on macOS, the Setup.exe on Windows, and the .deb (with the .rpm beside it) on Linux. An inline script in `layouts/Base.astro` sets `data-platform` on the root to `mac`, `windows`, `linux` or `other`; phones, Chrome OS and visits without JavaScript see the variant for every system. The install section always lists every file for every system, and the Homebrew commands on two lines.

### Commands and release metadata

The Homebrew command appears in a bordered paper surface with selectable source text. Its copy control uses the icon-button treatment. A polite status region reports success or gives a manual-copy fallback.

The install section names the action directly. It offers the download for the visitor's system, then "Try it before you sign in" (what the first screen, Start a review, does without a GitHub sign-in or an AI tool) and a link to Getting started, beside every file for every system and the Homebrew commands. Links remain blue and underlined.

Preview release tags use small text, a fine border, and modest corners. These tags communicate status and are not interactive filters. The homepage marks no features as Preview. The download areas offer "Get the preview build", with the tag, only while `SHOW_PREVIEW` in `src/lib/downloads.ts` is true. Release failures retain a visible route to GitHub notes and downloads.

No website input fields or dialogs exist in this system. The sidecar demonstrates existing components without introducing new field patterns.

### Docs

The user docs live at `/docs`, one MDX page per area in `src/content/docs` (frontmatter `title`, `description`, `group`, `order`, optional `prerelease`). `group` is one of the groups in `src/lib/docs-groups.mjs` (Get started, Review, Merge, Set up), and `order` sorts pages inside it. `src/layouts/Docs.astro` uses three columns: a sticky 232px sidebar with search and the page list in its groups, each under a small muted label (12px, weight 550), the article (70ch), and a sticky 208px "On this page" list from the h2 and h3 headings. Previous and Next cards close each page. The current page has an even blue ring, the selected fill and weight 600; never a bar on one side.

Up to 1100px the right column goes; a collapsible "On this page" box sits above the article. Up to 760px the page list folds into a "Docs menu" disclosure under the search box, which works without JavaScript. The docs index lists the pages under the same groups, each under a muted 13px heading.

Search uses Pagefind: `npm run build` indexes the `data-pagefind-body` article after `astro build`, with no external service. Without JavaScript the search box stays hidden. The page H1 has `data-pagefind-ignore`, so excerpts do not repeat the title (Pagefind still takes the title from it). Each result links to the section with the most matches (of Pagefind's sub-results, which come in page order; the page itself when it has none), shows "Page › Section" when the section is not the page top, and an excerpt of about 16 words. The results have no scroll box of their own; the sidebar scrolls. "/" moves to the search box (a small "/" key shows in the empty box on wide windows). ArrowDown and ArrowUp move the focus through the result links and back to the box, Enter opens one, and Escape clears the search and returns to the box.

Inline components: `<Kbd keys="⌘ K" />` draws key caps in the UI font; `<Setting name="…" section="…" />` writes "Settings › Section › **Name**"; `<Prerelease />` is a small bordered "Pre-release" tag, also shown beside pre-release page titles in the sidebar.

`<DocShot name="…" alt="…" caption="…" />` shows a capture in a drawn macOS window: 10px corners, a 36px title bar with traffic lights and the window title, and a fine border. Each capture has light and dark files. `<picture>` shows the one that matches `prefers-color-scheme`; a small Light/Dark switch in the title bar changes only that screenshot and is not saved. The frame follows the shown theme. The image links to the full capture, like the homepage screenshots. A missing file fails the build. `scripts/check-docs.mjs` (run by `npm run build` and the root `npm test`) checks screenshots, shortcuts and setting labels against the app.

### Blog

The blog lives at `/blog`, one MDX post per file in `src/content/blog` (frontmatter `title`, `description`, `date` as YYYY-MM-DD). It is a Read surface with the docs' prose styles (`.docs-prose`) and its own `src/styles/blog.css`. The index lists the posts newest first: the date in muted 13px tabular numerals, the title as a blue 23px link, and the summary in muted 15px, with fine rules between them, in a 70ch column; a line under the list links the RSS feed (`/blog/rss.xml`). A post (`src/layouts/Post.astro`) has a "Blog" link back, the title, the date and the summary in muted 18px, then the post in a centred 70ch column. Pagefind indexes the post body, so docs search finds posts too.

`<BlogShot src="…" alt="…" caption="…" />` shows a crop of the app (a popover, a hunk, a settings row) at its own size, centred on the surface tone inside a fine-bordered 12px frame, never wider than the frame and allowed wider than the text column. It takes light and dark files (`public/blog/<src>-light.webp` and `-dark.webp`), or one file with `themes="one"` when the capture exists in one theme only. Each one has alt text and a caption with the sample-repository label. `scripts/check-docs.mjs` checks the files, the alt text and captions, the frontmatter, and the posts' `<Kbd>` and `<Setting>` tags.

## Do's and Don'ts

### Do:

- **Do** use the website tokens for new website surfaces.
- **Do** connect explanations to visible source evidence.
- **Do** keep screenshot captions and sample context explicit.
- **Do** preserve keyboard focus, meaningful text labels, and manual playback controls.
- **Do** keep installation and release fallbacks actionable.
- **Do** keep feature content accessible without JavaScript.
- **Do** preserve full screenshots inside the stable feature frame.
- **Do** use outcome headings, factual screenshot captions, and setup instructions.
- **Do** keep source and setup links easy to find, in the header and footer.
- **Do** pair before/after diagrams with source changes, explicit counts, and stable object identities.

### Don't:

- **Don't** import desktop application styling into website controls.
- **Don't** replace real product evidence with fabricated application screenshots.
- **Don't** start explanatory animation automatically.
- **Don't** communicate state through color alone.
- **Don't** add shadows to the flat surface hierarchy.
- **Don't** use paired slogans, generic benefit claims, or corporate sales language.
- **Don't** turn setup instructions into a large promotional color band.
