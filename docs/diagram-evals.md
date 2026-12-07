# Diagram evals

`npm run eval:diagrams-v2` runs twelve synthetic pull requests through the explanation diagram pipeline, renders every diagram in light and dark, asks a judge model about each shown diagram, and checks the result against the quality bar. It writes a gallery for a person to review. The design it measures is the explanation diagrams design (§7 evals, §8.7 bar); docs/diagrams.md covers the pipeline itself.

## Run it

```sh
npm run eval:diagrams-v2                          # asks before it makes model calls
npm run eval:diagrams-v2 -- --yes                 # runs without asking
npm run eval:diagrams-v2 -- --only token-refresh  # one scenario (comma-separate several)
npm run eval:diagrams-v2 -- --runs 2              # two runs, for the "two passing runs in a row" rule
npm run eval:diagrams-v2 -- --provider codex --model <id> --effort <level>
npm run eval:diagrams-v2 -- --concurrency 3              # diagram calls at a time inside the pipeline
npm run eval:diagrams-v2 -- --stub                # canned diagrams and judge: checks the renderer and gallery, no model calls
```

Without a terminal and without `--yes` it prints the estimate and calls nothing. The provider defaults to Claude with the app's default model; the judge uses the same model, as the design asks.

Rendering runs Electron with hidden windows on this machine, through the app's own renderers: `renderDiagramMermaid` from `lib/mermaid.ts` (the app's tokens, role classes and themed bands) on a page with `src/tokens.css` and the app fonts, and `validateSvgIllustrationInBrowser` plus the illustration document for SVG. Nothing takes focus.

## What it costs

About 150 model calls a run with all twelve scenarios: one planner call per scenario, then per diagram a generation, a review, a repair now and then, and one judge call. The two "none" scenarios cost one call each when the planner gets them right. The harness counts every call that goes through it and estimates tokens (four characters a token, about 1,600 per image). The pipeline also reports its own count; the summary prints both, and a gap means a call bypassed the injected `generate`. The design's budget is about 700 calls for the whole tuning effort, so plan on four or five runs.

## Read the results

Each run writes `.impeccable/diagram-eval/<timestamp>/` (git-ignored):

- `index.html`: the gallery;
- `summary.json`: every number, every diagram's source, checks, judge verdict and history;
- `img/`: the PNGs, light and dark.

The gallery opens on the summary. **The bar** table lists design §8.7's criteria with the value and pass or fail per run; the coordinator's sign-off stays "pending" because a person gives it after reading the gallery. **Measures** has the rest: drop and repair rates, Mermaid parse and SVG lint rates, limits and caps, evidence in scope, must-include coverage, judge averages and calls.

The left column lists every scenario with flags: `wrong` (the judge called a shown diagram wrong), `kinds` (a missed or unexpected diagram) and `failed` (the pipeline threw). Each scenario shows:

- **Expected diagrams**, folded: the labels per place, with the names and relationships each must show and why.
- **Plan**: every planned place and its intents, and which labelled place it was matched to.
- **Diagrams**: each with its kind, how its kind scored (`hit`, `acceptable`, `neutral` or `unexpected`), question and takeaway, the light and dark renders side by side (every frame of an illustration, not only the first), the judge's four scores (red below the bar), its `wrong` reason, the relationships it found missing and its notes. Below that come problems the automatic checks found, the repair and drop history (open for dropped diagrams) and the source.

Read the dark renders as carefully as the light ones: a diagram that only works in one theme fails the sign-off.

## How it scores

- **Kind choice** compares the planner's intents to the labels, place by place. It scores intents, so a diagram the pipeline later dropped still counts for the plan; the drop rate scores the drop. A planned section belongs to the labelled topic that shares the most files with it; a section that shares none lands in "other sections", which should have no diagram. A single-section explanation has no separate overview, so all its places and labels are pooled. An intent of the label's kind is a hit; one of the label's `acceptableKinds` also counts. An intent of a place's `alsoAcceptable` kind is neutral. Anything else is a false positive, including a second diagram of the same kind. Precision and recall are summed over all scenarios.
- **"None" respected**: both "none" scenarios must get no unexpected intent.
- **Valid** means the shown diagram rendered in both themes, Mermaid parsed and the SVG passed its layout lint.
- **Limits** are counted independently from the Mermaid source (design §6): 7 participants and 14 messages for sequences; 10 nodes, 3 subgraphs and edge labels of at most 3 words for flowcharts. **Caps** are design §8.1's: two per place, one per kind per place, six per explanation.
- **Evidence in scope** re-checks the evidence each intent kept against the place's hunks with `lib/diagram-evidence.ts`. The pipeline doesn't report how much it dropped, so that part is unknown.
- **Must-include coverage** looks for each labelled name in the diagram's text, ignoring case and punctuation.
- **The judge** (`scripts/diagram-eval/judge.ts`) sees the rendered PNGs, the intent, the source, the label and the diff. It sees every frame of an illustration, as light and dark contact sheets. It scores accuracy, clarity, mental-model value and kind fit from 1 to 5, and says whether the diagram is wrong. An illustration whose first frame lacks its structure (states without transitions, components without links) gets at most 2 for clarity and mental model.

A criterion with nothing to measure fails: zero shown diagrams can't pass the judge criteria.

## The scenarios

`tests/fixtures/diagram-eval/<id>.json` holds a scenario's title, description and labels; `<id>.diff` holds its diff, LF on every checkout. Everything in them was written for this set, in neutral domains. `tests/diagram-eval-set.test.ts` checks that every diff is well formed with 2–6 files and 40–300 changed lines, every label names files and identifiers that appear in its diff, every kind is expected somewhere, and at least two scenarios expect nothing.

To add a scenario, write the diff and the labels, give each place and diagram a one-line `why`, and run `npx tsx --test tests/diagram-eval-set.test.ts`.

## The pipeline adapter

`scripts/diagram-eval/pipeline-adapter.ts` is the only file that knows the pipeline. It loads `generateExplanationDiagrams` from `lib/diagram-pipeline.ts`, builds its input from a scenario, passes the harness's counted `generate` and its renderer in as dependencies, and maps the output into the harness's types. A shown diagram comes from its place's `diagrams`; a dropped one exists only in the output's `dropped`, and the adapter puts it back in its place with its reason, its last candidate when there is one, and its history. The header documents the whole interface. If it changes, change this file. Until the pipeline lands, the harness says so and exits; `--stub` and the unit tests use `scripts/diagram-eval/stub-pipeline.ts`.
