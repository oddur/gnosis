# Explanation diagrams

Explanations can show diagrams that help the reader build a mental model of a change. There are three kinds:

- **architecture**: a Mermaid flowchart with boundaries, for which parts exist and how they relate.
- **sequence**: a Mermaid sequence diagram, for who calls whom, and in what order.
- **illustration**: a custom SVG, only for what Mermaid cannot show. It may have frames, motion and explorable parts.

The overview and each section show at most one diagram of each kind, and at most two in all. An explanation has about six. The eval for this pipeline is described in [diagram-evals.md](diagram-evals.md).

## Pipeline

1. **Intents.** The planner call (`planReview`, `lib/agent.ts`) returns `overviewDiagrams` and, for each topic, `diagrams`. These are `DiagramIntent`s (`lib/explanation-diagrams.ts`), with:
   - `id`, `kind` and `title`;
   - `question` and `takeaway`;
   - `focus`, the names of the participants or components;
   - `needs`, required for an illustration;
   - `evidence`.

   The directive is in `lib/diagram-prompts/intents.ts`. Intents are normalized, and the planner keeps one per kind, two per place. `capDiagramIntents` adds the limits for the whole explanation: unique ids, about six diagrams, and one component map. The older `diagramBrief` is still read from saved plans.
2. **Drawing.** As soon as the plan exists, `src/main.ts` starts the diagram run (`src/explanation-diagram-runs.ts`). It runs beside the section writers, three diagrams at a time, with the explanation's provider and model. A diagram call gets:
   - the intent;
   - the code of its section, as its writer reads it (`buildTopicContext`): the hunks, whole definitions and `<affected_symbols>`;
   - one prompt for its kind: `lib/diagram-prompts/sequence.ts`, `architecture.ts` or `illustration.ts`.

   Writers are told the titles and takeaways of their section's diagrams (`<section_diagrams>`). Writers no longer draw.
3. **Free checks, with one automatic fix.**
   - Mermaid. `lib/mermaid-diagram.ts` removes styling and directives (`style`, `classDef`, `linkStyle`, `click`, `%%{init}%%`) and roles it does not know. It sets every `rect` band to one canonical colour. It checks the limits: 7 participants and 14 messages; 10 nodes, 3 subgraphs, and edge labels of 1–3 words. It also checks the label lengths and the change marks. Then Mermaid's own parser renders the diagram in an offscreen window, with the app's theme (`src/diagram-render.ts`).
   - SVG: the existing sanitize, render and layout lint (`validateSvgIllustrationInBrowser`).
   - Evidence and links outside the section's code are dropped (`lib/diagram-evidence.ts`). A link to another file in the PR is kept, and opens in Changes.
4. **Review, with one repair round.** A reviewer gets the rendered PNGs (light and dark for Mermaid, contact sheets for SVG), the intent, the source, a text outline and the code. It returns accept, repair or omit (`DIAGRAM_CRITIC_PROMPT`, `lib/illustration-review.ts`). After at most one repair, the diagram is accepted or dropped. A diagram that fails is never shown, and it is listed in the Activity entry's warnings.
5. **Streaming and saving.** Drawn diagrams stream into the draft (`src/explanation-builds.ts`). Each diagram still being drawn has a placeholder there. Finished outcomes are kept in the generation checkpoint, so a retry reuses them. The checkpoint is at version 12. The explanation waits for the diagrams that are still running, then saves them on the overview (`overviewDiagrams`) and on each slide (`diagrams`).

**Diagrams setting** (`ExplanationPreferences.diagrams`). It can be remembered per repository.
- **Automatic** (the default) draws during generation.
- **On request** saves the plan, with the code each diagram reads (`diagramPlan`, `overviewDiagramPlan`). The reader then offers Draw, which calls `draw-explanation-diagram`. That runs `drawDiagram`, saves the outcome with `applyDiagramOutcome`, and the reader reloads on `diagramsAt`. Diagrams not drawn because of a usage pause can also be drawn this way.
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

One click collapses every stack, and the choice is remembered for the whole app.

The visual language is fixed in `lib/diagram-theme.ts`, from `src/tokens.css`:

| Role | Look |
| --- | --- |
| changed | accent outline, thicker border |
| added | accent tint and a "new" marker |
| removed | muted, dashed, struck label |
| context | plain and muted |
| external | dashed, no fill |

- Sequence messages that are new or changed sit in an accent-tinted band, with a note that says "new" or "changed".
- Labels use the sans font; identifiers use the code font.
- Mermaid renders again when the theme switches.
- Status colours are never used, and colour is never the only signal.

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
// output.history:  [{ diagramId, stage: 'generate' | 'fix' | 'repair', mermaidParsed?, svgLintPassed?, withinLimits?,
//                     issues, review?: { verdict: 'ok' | 'fix' | 'reject', findings } }]
// output.dropped:  [{ diagramId, reason }]
// output.plan, output.calls
```

Lower-level exports:

- `drawDiagram(place, intent, deps)` and `drawDiagrams(places, deps)` in `lib/diagram-pipeline.ts`. These take `renderMermaid`, `renderSvg` or `renderDiagram`, plus `paused`, `pauseFrom` and `onResult`.
- `checkMermaid`, `sanitizeMermaid`, `lintMermaid`, `outlineMermaid` and `mermaidWithinLimits` in `lib/mermaid-diagram.ts`. These are pure.
- `renderDiagramMermaid(chart, dark, kind?)` in `lib/mermaid.ts`. It is the reader's renderer: SVG markup with the app's theme, role classes and marks.
- `renderMermaidInBrowser(source, kind, { script, themes?, signal? })` in `src/diagram-render.ts`. It runs in Electron and returns `{ issues, parsed, images }`. Pass `script` as the text of `mermaid/dist/mermaid.min.js`.
- `validateSvgIllustrationInBrowser` (re-exported from `src/diagram-render.ts`).
