# Explanation diagrams

Explanations can show diagrams that help the reader build a mental model of a change. There are six kinds:

- **architecture**: a Mermaid flowchart with boundaries, for which parts exist and how they relate.
- **sequence**: a Mermaid sequence diagram, for who calls whom, and in what order.
- **decision**: a Mermaid `flowchart TD` of an ordered chain of checks (guards, validation, permission checks, routing, fallback chains, feature-flag branching): which check refuses first, and with what.
- **state**: a Mermaid `stateDiagram-v2` of one entity's lifecycle (an order, a job, a connection, a session, a rollout flag): which states exist and what moves between them. A state model goes here, not to an illustration, unless motion over time is the point.
- **class**: a Mermaid `classDiagram` of the types a change touches: implementations, inheritance, which type holds which field, and the members that moved, were added or were removed. Not for runtime order (sequence) or SQL tables (the schema cards).
- **illustration**: a custom SVG, only for what Mermaid cannot show. It may have frames, motion and explorable parts.

State and class diagrams mark the change as the flowchart kinds do: the role classes (`added`, `changed`, `removed`, and `context` for a class diagram's neighbours) with the renderer's colours, and words besides colour. The renderer names a marked state "Refunded (new)" and puts `<<new>>` or `<<removed>>` above an added or removed type that has no annotation (`lib/diagram-theme.ts`). A transition or member the PR adds, changes or removes ends with `[new]`, `[changed]` or `[removed]`. Both are drawn with dagre, and a `direction LR` one too wide for the code column is turned top to bottom by the same rule as a flowchart (`lib/diagram-direction.ts`).

A fixed, ordered set of checks is a static decision diagram, never a simulation. The section writer's interactive explainer idea (`EXPLAINER_IDEA_DIRECTIVE`, `lib/explainer.ts`, which leads to the Explore view with Play, Step, Reset and Details & refine), the legacy mechanism directive (`lib/mechanism.ts`) and the intent call's illustration rule all carry the same exclusion (`DECISION_NOT_SIMULATION`, `lib/diagram-prompts/shared.ts`): a simulation is only for state that changes over time.

The overview and each section show at most one diagram of each kind, and at most two in all. The intent call asks for one per section unless a second answers a clearly different question; a sequence and an illustration of the same flow are redundant. An explanation has about six. The eval for this pipeline is described in [diagram-evals.md](diagram-evals.md).

## Pipeline

1. **Intents.** Once the plan exists, one focused call with the explanation's provider and model (`extractDiagramIntents`, `lib/diagram-intents.ts`) returns the overview's and each section's intents. It reads the plan (sections, titles, files), the planner's context (PR metadata, the author's description, the hunk index, public API changes) and `<affected_symbols>`. The planner itself no longer plans diagrams: as a small part of its prompt they were placed inconsistently from run to run. The writers wait for this short call, since they are told their section's diagrams; a failed call means no diagrams, never a failed explanation, and its answer is kept in the checkpoint (version 13). These are `DiagramIntent`s (`lib/explanation-diagrams.ts`), with:
   - `id`, `kind` and `title`;
   - `question` and `takeaway`;
   - `focus`, the names of the participants or components;
   - `needs`, required for an illustration;
   - `evidence`.

   The prompt is in `lib/diagram-prompts/intents.ts`: the placement rules, six short worked examples (a component insertion, a flow-only PR, a chain of checks, a lifecycle, types that relate differently, a small local change with none) and the "none" discipline. Intents are normalized: one per kind, two per place. `capDiagramIntents` adds the limits for the whole explanation: unique ids, about six diagrams, and one component map. The older `diagramBrief` is still read from saved plans.
2. **Drawing.** As soon as the plan exists, `src/main.ts` starts the diagram run (`src/explanation-diagram-runs.ts`). It runs beside the section writers, three diagrams at a time, with the explanation's provider and model. A diagram call gets:
   - the intent;
   - the code of its section, as its writer reads it (`buildTopicContext`): the hunks, whole definitions and `<affected_symbols>`;
   - one prompt for its kind: `lib/diagram-prompts/sequence.ts`, `architecture.ts`, `decision.ts`, `state.ts`, `class.ts` or `illustration.ts`.

   Writers are told the titles and takeaways of their section's diagrams (`<section_diagrams>`), so they don't repeat them. They don't cite them: a diagram may still be dropped. Writers no longer draw.
3. **Free checks, with one automatic fix.**
   - Mermaid. `lib/mermaid-diagram.ts` removes styling and directives (`style`, `classDef`, `linkStyle`, `click`, `%%{init}%%`) and roles it does not know. It sets every `rect` band to one canonical colour. It checks the limits: 7 participants and 14 messages; 10 nodes, 3 subgraphs, and edge labels of 1–3 words plus an optional condition in parentheses (`upsert on miss (prefsReadFromTable)`). Edges from one node are all labelled or all unlabelled; otherwise the targets go in a subgraph with one labelled edge to it. It also checks the label lengths and the change marks: an architecture diagram marks at least one node changed, added or removed, and a sequence has at least one `rect` band, each starting with `Note over …: new` or `changed`. A diagram here always explains a change, so a sequence without a band fails, as an architecture diagram without a changed node does.
   - Security: `mermaidHazards` rejects anything that could configure the renderer or make it fetch: `%%{` or `}%%` (directives are stripped until none is left), `@{` node data, front matter, `link`/`links`/`properties`/`details` lines, styling lines, `url(`, URLs and HTML other than `<br/>`. Saved and imported diagrams are checked again on read (`normalizeExplanationDiagram`), and the reader's renderer (`renderDiagramMermaid`) refuses such a source and removes any `url()` that is not a reference inside the drawing. The offscreen renderer has no network. The app's CSP is not narrowed, because the reader loads GitHub images and avatars. Then Mermaid's own parser renders the diagram in an offscreen window, with the app's theme (`src/diagram-render.ts`).
   - Labels Mermaid would misread are made safe before parsing: `;` and `#` become `#59;` and `#35;`, and node labels with brackets or quotes are quoted (`safeSequenceLine`, `safeFlowchartLine`).
   - Bands: at most one per sequence, around under 80% of its messages (`BAND_COVERAGE_LIMIT`), and its note states the point ("new — one shared refresh"). A flow that is new as a whole has no band and ends its title with "(new)".
   - SVG: the existing sanitize, render and layout lint (`validateSvgIllustrationInBrowser`). Attributes the host owns (`font-family` and similar) are removed first. Every frame keeps the same connectors, and a state model or map shows them from the first frame (`illustrationStructureIssues`). Diagrams also get the stricter layout lint (`strictLayout`): no shape edge across a label, and 4 units of padding inside a box.
   - Every Mermaid prompt states the label lengths its checks enforce, from their constants (`diagramLabelLimits` in `lib/diagram-prompts/shared.ts`). When the only issues left after the fix are length issues (`onlyLengthIssues` in `lib/diagram-pipeline.ts`), one more call (history stage `shorten`, `outcome.shortened`) asks to shorten only those labels, keep the code's names and change nothing else. If they are still too long, the diagram is dropped. Labels are never cut in code.
   - An answer that is not valid JSON gets one format-only retry (history stage `format`) with the parse error, before it counts as failed.
   - Evidence and links outside the section's code are dropped (`lib/diagram-evidence.ts`). A link to another file in the PR is kept, and opens in Changes.
   - Decision diagrams (`lib/decision-diagram.ts`) have their own lint instead of the architecture one: `flowchart TD`, 2–10 diamonds (the prompt asks for 3–10), conditions of at most 5 words, no subgraphs, at most 3 notes (`N1>text] -.- C3`). Each diamond asks the code's own condition, as the code reads it, and has exactly one `yes` and one `no` edge: one exits to an outcome node, the other continues to the next check or to the success action (the one rounded node, `S(call)`). The continue edges form one chain from the first check to the success action, and an outcome is reached only by exit edges. Then the deterministic order check, after out-of-scope links are dropped: every diamond links to a new-side line of the code the drawing call was given (`contextNewSideLines` reads the hunks, numbered excerpts and whole files of its context, never `<file_contents_before>`), any outcome link does too, and diamonds linked in the same file and definition (the explanation's outlines, `definitionKey`; the same file when there are none, as in a later Draw) appear in non-decreasing line order along the chain. A diagram that fails gets the one automatic fix with these issues, and is dropped with the reason in Activity if it still fails. A guessed order is never shown. A decision diagram's one fallback keeps every check: it may group checks in a diamond that says so ("3 checks") or cut the end with "(first N checks)" in the title, and one that drops a check from the middle is not shown (`decisionFallbackIssues`). Once a decision diagram is shown and saved, its section's Explore idea is removed (`explainerIdeaBeside`); a decision diagram that is dropped or not drawn leaves the idea.
   - State and class diagrams (`lib/state-diagram.ts`, `lib/class-diagram.ts`) also have their own lint and a deterministic check against the code the drawing call was given, read once with its text (`lib/diagram-context-source.ts`, through `contextNewSideLines`). Links name a state or type by its id, and a transition or relation by its ends as written ("Pending->Paid"; either order for a relation). Both fail closed: the issues go to the one automatic fix, and a diagram that still fails is dropped with the reason in Activity.
     - State lint: `stateDiagram-v2`, 2–10 states, at most 16 transitions, a trigger on every transition but the markers (at most 5 words), one start, at most 3 ends, no composite, choice, fork or join states, no notes or descriptions, one transition per pair, at least one state or transition marked, and a lifecycle that holds together without what the PR removes: no state entered only by removed transitions, and with a start marker every state that is not removed reachable from it. A guard in brackets after the trigger ("handler throws [attempt < MAX_ATTEMPTS]") does not count toward its words.
     - State check: every state's name is in the code given; every state links to a given new-side line within 2 lines of one that names it; every transition, the `[*]` markers included, links to a given new-side line, and that line or one within 2 lines names the target state (for an end marker, the state that ends) or calls a function that sets it. For a marker that line is not a declaration (an enum variant), so a marker is drawn only where a line creates the entity in the state or ends it there. Any other transition also names its source state within 2 lines or in its function (a guard, a case). A setter is a function whose body names the state on a line that is neither a declaration nor a comparison alone (so isShipped() is not one), by the explanation's outlines where it has them, else by the given lines after a definition. A removed state or transition, or a transition into or out of a removed state, is named on a removed line instead. "The code given" is the new-side lines and the removed lines only, never the PR description, the plan or the old side.
     - Class lint: `classDiagram`, 2–8 types, at most 7 members a type and 12 relations, relation labels of at most 3 words, no namespaces or notes, one relation per pair, and at least one type or member marked.
     - Class check: every type and member name is in the code given; every type links to a given line in its definition (the outlines' definition where the explanation read one, else a line within 1 of `class X`, `struct X`, `impl X` or `impl T for X`; an import never counts); every relation links to a given line that names both ends within 1 line (imports never count), or to a field or an implements, extends or `impl … for` clause inside the first type's declaration that names the other; a member tagged `[new]` is on a line the PR adds, `[removed]` on one it removes, `[changed]` on either.
4. **Review, with one repair round.** A reviewer gets the rendered PNGs (light and dark for Mermaid, contact sheets for SVG), the intent, the source, a text outline and the code. It returns accept, repair or omit, with every finding at once, each marked `wrong` (false or misleading for the code) or `fix` (clarity only) (`DIAGRAM_CRITIC_PROMPT`, `parseDiagramCritique`, `lib/illustration-review.ts`). A repair addresses all findings. The second review checks the previous findings and anything wrong, and raises no new clarity findings. `wrong` is strict: the picture asserts something the code contradicts (an order of events, a call or edge that does not exist, a condition or value, a reversed direction); naming, a self-call a reader can still follow, a missing participant, label or note placement and readability are `fix`. In a sequence, a `wrong` finding about the order of events is quoted again in the repair call as a restructuring instruction. Only a `wrong` finding left after the repair drops a diagram; remaining `fix` findings do not, and the repaired diagram is shown. A repair that is not valid keeps the reviewed diagram if it had no `wrong` finding. A review reply that is not valid JSON gets one format-only retry (stage `review-format`); if the review is still unavailable, the diagram is not shown. It fails closed but is not dropped: its intent stays in `diagramPlan` as not drawn, so the reader gets a Draw button to try again, and history says the review was unavailable (stage `review`). A dropped diagram is never shown. Activity marks it with a warning, not the success check, with its reason on one line (the full text on hover), and the Draw diagrams row turns to a warning; it is also listed in the Activity entry's warnings. A diagram not drawn shows its reason the same way.
   - **One fallback.** A diagram still `wrong` after its repair (or whose repair failed its checks while it was wrong) gets one smaller redraw (stage `fallback`): the model gets the reviewer's objections and draws only what the code verifiably supports, leaving the disputed steps out. It gets the free checks (no fix) and one review; it is shown only if it passes them and the review finds nothing `wrong`, else the diagram is dropped with both reasons. It is not started at a usage pause, counts its calls like the rest, and stops with the grace. At most four extra calls per diagram (the redraw and the review, each with its one format retry).
   - **The overview's map.** For the overview's architecture diagram the fallback is a high-level map: components or modules, not functions, 4 to 6 nodes. When no diagram of an explanation was shown and the overview map was dropped because it failed its free checks or could not be rendered (not by the reviewer or the model), it gets that one high-level map after the others finish. Its drop is reported at once; the rescue starts it again in Activity, and its result replaces the drop. It is saved to the checkpoint only once the rescue settles. A usage pause before or during the rescue leaves it not drawn and unsaved, so a retry draws it again.
5. **Streaming and saving.** Drawn diagrams stream into the draft (`src/explanation-builds.ts`). Each diagram still being drawn has a placeholder there. Finished outcomes are kept in the generation checkpoint, so a retry reuses them. The checkpoint is at version 12. Once the section writers finish, diagrams still drawing get a grace (`DIAGRAM_GRACE_MS`, 3 minutes); then they stop and are kept as not drawn, with a Draw button. A slow diagram never fails the explanation. The explanation saves the drawn diagrams on the overview (`overviewDiagrams`) and on each slide (`diagrams`).

**Diagrams setting** (`ExplanationPreferences.diagrams`). It can be remembered per repository.
- **Automatic** (the default) draws during generation.
- **On request** saves the plan, with the code each diagram reads, capped at 60,000 characters a place (`diagramPlan`, `overviewDiagramPlan`). `load-review` gives the reader the plan without that code (`canDraw`). The reader offers Draw, which calls `draw-explanation-diagram`. That runs `drawDiagram` with the place's evidence scope, three Draws at a time across the app, saves the outcome with `applyDiagramOutcome` (only for an intent its plan holds), and the reader reloads on `diagramsAt`. Regenerating or deleting the explanation stops its Draws. Diagrams not drawn because of a usage pause or the grace can also be drawn this way.
- **Off** plans no diagrams.

Older explanations still work: their `mermaidDiagram` or `svgIllustration` shows as one diagram in the new slot (`readExplanationDiagrams`). Saved Mermaid keeps its renderer.

## Reader

`components/ExplanationDiagrams.tsx` shows the diagrams in a stack:
- at the top of each section's code column, architecture first;
- full width under the overview's summary;
- between the prose and the code in one column.

Each diagram has:
- its title and takeaway;
- an expanded view (`DiagramViewport`);
- a text version (`diagramTextAlternative`);
- keyboard-reachable linked nodes, which scroll the section's code to the line or open it in Changes;
- edge highlighting on hover.

Diagrams open by default. Hiding a stack folds only its place (the overview or one section) to a **Show N diagrams** button with the titles beside it. The fold lasts for the session, in memory, so a restart opens every diagram again. The exported reader shares the stack and does the same.

Architecture flowcharts are laid out with ELK (`@mermaid-js/layout-elk`, `ELK_OPTIONS` in `lib/diagram-theme.ts`): each edge keeps its own route and its label sits on it, and the layout follows the source's order. Sequences use Mermaid's own layout. If ELK can't load or lay a diagram out, dagre draws it (`withLayoutFallback`). The reader loads ELK with Mermaid; the offscreen reviewer render injects the same layouts as one inlined script (`virtual:mermaid-elk-script`, vite.main.config.ts), so the reviewer sees what readers see.

An architecture diagram too wide for the code column is drawn top to bottom inline (`lib/diagram-direction.ts`). If fitting it to the column would shrink its 14px labels below 11px (`READABLE_LABEL_PX`), the reader renders the same source with its `flowchart LR|RL` or `graph LR|RL` header turned to `TB`, and keeps that drawing when its labels come out larger. The choice is cached by theme, source and 40px column bucket, and made again when the column crosses a bucket. The expanded view keeps the author's direction. The offscreen reviewer render applies the same rule at a 640px column (`REVIEW_COLUMN_WIDTH`).

The visual language is fixed in `lib/diagram-theme.ts`, from `src/tokens.css`:

| Role | Look |
| --- | --- |
| changed | accent outline, thicker border |
| added | accent tint and a "new" marker |
| removed | muted, dashed, struck label and a "removed" marker |
| context | normal ink, thin neutral border, no fill |
| external | dashed, no fill |

- Sequence messages that are new or changed sit in an accent-tinted band, with a note that says "new" or "changed".
- Labels use the sans font; identifiers use the code font.
- Mermaid renders again when the theme switches.
- The roles above, in model-drawn diagrams, keep the accent and muted ink for now and never use status colours. Colour is never the only signal. Only the dependency graph, computed from the code, uses the diff hues (below).
- The dependency graph, built from the code (`lib/dependency-graph-display.ts`), names every node's change in a chip (Added, Removed, Changed, Moved, Old place) and reserves that row on unchanged nodes, so the marks never move the layout. It draws its change in the diff hues (DESIGN.md "Change emphasis", `dependencyGraphClassDefs` in `lib/diagram-theme.ts`): added nodes, thick added edges and the summary's "+" in green (`--color-success` on a `--status-success-bg` tint), removed nodes, dashed removed edges and "−" in red (`--color-danger` on a `--status-danger-bg` tint). Changed and moved nodes keep the accent ring, and a moved node's old place is muted and dashed. A move's own edges ("before the move", "after the move") are neutral: dashed at the old place, solid at the new one. Exports use the same values from the token table. A summary line, a list view and folds for 10 or more siblings added or removed together sit around it (`components/DependencyChange.tsx`).
- D2's category fills (`lib/d2-source.ts`) stay clear of those hues: AB is cyan, not green.
- The Explanation's overview, and its export, show the dependency graph's own small view (`overviewView` in `lib/dependency-graph.ts`): only the new and removed edges, moved definitions and new cycles, with the modules at their ends. Test files are left out and counted in a note. A module with 8 or more unchanged importers (a hub) is not drawn unless its own imports changed; the new imports of it are counted in the summary and named in a note ("player.ts: also imports log.ts (new)"). Past 14 nodes or 16 edges, modules group by folder; past that, the summary and the list show instead of a picture. The card shows only when a change outside test files remains, and "Full graph in Changes" opens the Dependencies view, which keeps the full view with one hop of context and a Show tests switch.

Chat reads each diagram's text version. Exports include the saved Mermaid source or SVG.

## API for the eval

```ts
import { generateExplanationDiagrams } from '../lib/diagram-pipeline';

const output = await generateExplanationDiagrams(
  { title, description, hunks, hunkIndex, plannerContext, provider, model /*, effort, fileContents, headFileContents */ },
  {
    generate,          // (options: GenerateOptions) => Promise<string>: every call (planner, draw, fix, review, repair)
    renderDiagram,     // (diagram: { kind, mermaid?, svgIllustration? }, signal?) => Promise<{ images }>; throw on a parse or lint error
    signal,            // optional
    onEvent,           // optional: { type: 'plan' | 'start' | 'result', … }
    concurrency,       // optional, 3 by default
  }
);
// output.overview: { intents: DiagramIntent[], diagrams: ExplanationDiagram[] }   (status 'ready' = shown)
// output.sections: [{ id: 'slide-N', title, files, intents, diagrams }]
// output.history:  [{ diagramId, stage: 'generate' | 'fix' | 'repair' | 'format' | 'fallback', mermaidParsed?, svgLintPassed?, withinLimits?,
//                     issues, review?: { verdict: 'ok' | 'fix' | 'reject', findings, severity: ('wrong' | 'fix')[] } }]
// output.dropped:  [{ diagramId, reason }]
// output.plan, output.calls
```

Lower-level exports:

- `drawDiagram(place, intent, deps)` and `drawDiagrams(places, deps)` in `lib/diagram-pipeline.ts`. These take `renderMermaid`, `renderSvg` or `renderDiagram`, plus `paused`, `pauseFrom` and `onResult`.
- `checkMermaid`, `sanitizeMermaid`, `lintMermaid`, `outlineMermaid` and `mermaidWithinLimits` in `lib/mermaid-diagram.ts`. These are pure.
- `renderDiagramMermaid(chart, dark, kind?)` in `lib/mermaid.ts`. It is the reader's renderer: SVG markup with the app's theme, role classes and marks.
- `renderMermaidInBrowser(source, kind, { script, themes?, signal? })` in `src/diagram-render.ts`. It runs in Electron and returns `{ issues, parsed, images }`. Pass `script` as the text of `mermaid/dist/mermaid.min.js`.
- `validateSvgIllustrationInBrowser` (re-exported from `src/diagram-render.ts`).
