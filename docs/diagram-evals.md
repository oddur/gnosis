# Diagram evals

`npm run eval:diagrams-v2` runs twenty-one synthetic pull requests through the explanation diagram pipeline, renders every diagram in light and dark, asks a judge model about each shown diagram, and checks the result against the quality bar. It writes a gallery for a person to review. The design it measures is the explanation diagrams design (§7 evals, §8.7 bar); docs/diagrams.md covers the pipeline itself.

## Run it

```sh
npm run eval:diagrams-v2                          # asks before it makes model calls
npm run eval:diagrams-v2 -- --yes                 # runs without asking
npm run eval:diagrams-v2 -- --only token-refresh  # one scenario (comma-separate several)
npm run eval:diagrams-v2 -- --runs 3              # three runs pooled into one verdict: the "done" check
npm run eval:diagrams-v2 -- --parallel 3          # scenario × run jobs at a time (3 by default)
npm run eval:diagrams-v2 -- --provider codex --model <id> --effort <level>
npm run eval:diagrams-v2 -- --concurrency 3              # diagram calls at a time inside the pipeline
npm run eval:diagrams-v2 -- --stub                # canned diagrams and judge: checks the renderer and gallery, no model calls
npm run eval:diagrams-v2 -- --dry-run             # lists the scenarios and the call estimate, calls nothing
npm run eval:diagrams-v2 -- --help                # the options
```

Without a terminal and without `--yes` it prints the estimate and calls nothing.

Scenarios run in parallel: every scenario × run job shares one pool of `--parallel` (3 by default), and the runs are interleaved, so a scenario's three runs start side by side. Each job's log lines start with `[run r][scenario]`. The jobs share one Electron renderer, which takes one request at a time; results land in run and scenario order however they finish. A usage limit starts no more jobs, and later calls fail at once; Ctrl-C does the same and stops the jobs in flight (press it again to quit at once). Either way the summary and gallery are still written, the unrun scenarios count as failed, and the report says why it stopped. The provider defaults to Claude with the app's default model; the judge uses the same model, as the design asks.

Rendering runs Electron with hidden windows on this machine, through the app's own renderers: `renderDiagramMermaid` from `lib/mermaid.ts` (the app's tokens, role classes and themed bands) on a page with `src/tokens.css` and the app fonts, and `validateSvgIllustrationInBrowser` plus the illustration document for SVG. Nothing takes focus.

## What it costs

About 263 model calls a run with all twenty-one scenarios (the script estimates 12.5 a scenario): one planner call per scenario, then per diagram a generation, a review, a repair now and then (and, after a repair that stays wrong, one smaller fallback with its review), and one judge call. The two "none" scenarios cost one call each when the planner gets them right. The harness counts every call that goes through it and estimates tokens (four characters a token, about 1,600 per image). The pipeline also reports its own count; the summary prints both, and a gap means a call bypassed the injected `generate`. The design's budget is about 700 calls for the whole tuning effort, so plan on four or five runs. A `--runs 3` check costs about 525.

## Read the results

Each run writes `.impeccable/diagram-eval/<timestamp>/` (git-ignored):

- `index.html`: the gallery;
- `summary.json`: every number, every diagram's source, checks, judge verdict and history;
- `img/`: the PNGs, light and dark.

The gallery opens on the summary and whether the tuning is done. **The bar** table lists the criteria with the pooled verdict and, with several runs, each run's own value and verdict as information; the coordinator's sign-off stays "pending" because a person gives it after reading the gallery. **Measures** has the rest, for all runs pooled and per run: drop and repair rates, Mermaid parse and SVG lint rates, limits and caps, evidence in scope, must-include coverage, judge averages and calls.

The left column lists every scenario with flags: `wrong` (the judge called a shown diagram wrong), `kinds` (a missed or unexpected diagram) and `failed` (the pipeline threw). Each scenario shows:

- **Expected diagrams**, folded: the labels per place, with the names and relationships each must show and why.
- **Plan**: every planned place and its intents, and which labelled place it was matched to.
- **Diagrams**: each with its kind, how its kind scored (`hit`, `acceptable`, `neutral` or `unexpected`), question and takeaway, the light and dark renders side by side (every frame of an illustration, not only the first), the judge's four scores (red below the bar), its `wrong` reason, the relationships it found missing and its notes. Below that come problems the automatic checks found, the repair and drop history (open for dropped diagrams) and the source.

Read the dark renders as carefully as the light ones: a diagram that only works in one theme fails the sign-off.

## How it scores

- **Kind choice** compares the planner's intents to the labels, place by place. It scores intents, so a diagram the pipeline later dropped still counts for the plan; the drop rate scores the drop. A planned section belongs to the labelled topic that shares the most files with it; a section that shares none lands in "other sections", which should have no diagram. A single-section explanation has no separate overview, so all its places and labels are pooled. An intent of the label's kind is a hit; one of the label's `acceptableKinds` also counts. An intent of a place's `alsoAcceptable` kind is neutral, unless a label of that kind elsewhere is still unmatched: then it is that label's hit (a class diagram drawn in the overview instead of the section, right kind in an accepted place). Anything else is a false positive, including a second diagram of the same kind. Precision and recall are summed over all scenarios.
- **"None" respected**: both "none" scenarios must get no unexpected intent.
- **Valid** means the shown diagram rendered in both themes, Mermaid parsed and the SVG passed its layout lint.
- **Limits** are counted independently from the Mermaid source (design §6): 7 participants and 14 messages for sequences; 10 nodes, 3 subgraphs and edge labels of at most 3 words for flowcharts. **Caps** are design §8.1's: two per place, one per kind per place, six per explanation.
- **Evidence in scope** re-checks the evidence each intent kept against the place's hunks with `lib/diagram-evidence.ts`. The pipeline doesn't report how much it dropped, so that part is unknown.
- **Decisions** (guard chains): `invite-guard-chain`, `flag-fallback-chain` and `router-early-returns` label a `decision` diagram with `decision.checks` (the code's order, each a name or a list of names any one of which will do) and `decision.outcomes` (beside each check, what its exit leads to). Three measures are reported, not part of the bar: kind chosen (decision labels the plan answered with a decision intent), check order (shown decision diagrams whose chain holds every expected check in order) and outcomes (each expected check's exit leads to its expected outcome). To run only them: `npm run eval:diagrams-v2 -- --only invite-guard-chain,flag-fallback-chain,router-early-returns`, about 38 calls.
- **States and types**: `job-retry-states`, `socket-reconnect-states` and `state-machine` label a `state` diagram with `states.states` (each a name or a list of names, such as an enum variant and its status string) and `states.transitions` (`[from, to]` pairs). `gateway-interface` and `blob-store-trait` label a `class` diagram with `types.types` and `types.relations` (`{from, to, kinds}`, from the type that implements, extends, holds or uses). Three measures each, not part of the bar: kind chosen; states (every expected state drawn) and transitions (every expected transition drawn, from and to the right states); types (every expected type drawn) and relations (every expected relation drawn the right way round, of an accepted kind). To run only the four new scenarios: `npm run eval:diagrams-v2 -- --only job-retry-states,socket-reconnect-states,gateway-interface,blob-store-trait`, about 50 calls (`--dry-run` lists them and the estimate and calls nothing).
- **Must-include coverage** looks for each labelled name in the diagram's text, ignoring case and punctuation.
- **The judge** (`scripts/diagram-eval/judge.ts`) sees the rendered PNGs, the intent, the source, the label and the diff. It sees every frame of an illustration, as light and dark contact sheets. It scores accuracy, clarity, mental-model value and kind fit from 1 to 5, and says whether the diagram is wrong. An illustration whose first frame lacks its structure (states without transitions, components without links) gets at most 2 for clarity and mental model. Two worded anchors calibrate clarity: 5 means the takeaway lands in one pass with no ambiguity, 4 means clear with minor polish possible, 3 means something is genuinely ambiguous or needs re-reading, and a diagram with no real problems gets 5, not 4.

A criterion with nothing to measure fails: zero shown diagrams can't pass the judge criteria.

## The bar and "done"

The bar is design §8.7's, recalibrated in December 2026 after seven rounds plateaued: the judge gave almost every diagram exactly 4 for clarity, so a mean of 4 was out of reach, and run-to-run noise on the same code (kind precision 0.80 one run, 0.87 the next) flipped the verdict. So the rates and averages, which that noise moves, are pooled over every run; the hard rules still hold in every run.

| Criterion                       | Target                                             | How it is judged                                |
| ------------------------------- | -------------------------------------------------- | ----------------------------------------------- |
| Kind precision, kind recall     | ≥ 0.85                                             | pooled: TP, FP and FN summed over every run     |
| "None" scenarios get no diagram | all                                                | pooled: every "none" scenario in every run      |
| Judge accuracy                  | mean ≥ 4.5                                         | pooled: over every run's shown diagrams         |
| Judge clarity, median           | median ≥ 4 (the mean is reported, for information) | pooled: over every run's shown diagrams         |
| Judge mental-model value        | mean ≥ 4                                           | pooled: over every run's shown diagrams         |
| Shown diagrams valid            | 100%                                               | every run: one invalid diagram in any run fails |
| Shown diagrams judged wrong     | 0                                                  | every run: one wrong diagram in any run fails   |
| Judge clarity, lowest           | no shown diagram below 3                           | every run: one diagram below 3 in any run fails |
| Coordinator sign-off            | signed off on the light and dark gallery           | a person                                        |

**Done** is a single invocation with `--runs 3` whose pooled bar passes, with every job run. It replaces the old "two passing runs in a row". Each run's own bar is still printed and kept in summary.json, as information. summary.json holds `runs` (each with its summary and bar), `pooled` (the summary over every run, `run` 0, and the bar that decides), `done` and, when it stopped early, `stopped`.

## The scenarios

`tests/fixtures/diagram-eval/<id>.json` holds a scenario's title, description and labels; `<id>.diff` holds its diff, LF on every checkout. Everything in them was written for this set, in neutral domains. `tests/diagram-eval-set.test.ts` checks that every diff is well formed with 2–6 files and 40–300 changed lines, every label names files and identifiers that appear in its diff, every kind is expected somewhere, and at least two scenarios expect nothing.

To add a scenario, write the diff and the labels, give each place and diagram a one-line `why`, and run `npx tsx --test tests/diagram-eval-set.test.ts`.

## The pipeline adapter

`scripts/diagram-eval/pipeline-adapter.ts` is the only file that knows the pipeline. It loads `generateExplanationDiagrams` from `lib/diagram-pipeline.ts`, builds its input from a scenario, passes the harness's counted `generate` and its renderer in as dependencies, and maps the output into the harness's types. A shown diagram comes from its place's `diagrams`; a dropped one exists only in the output's `dropped`, and the adapter puts it back in its place with its reason, its last candidate when there is one, and its history. The header documents the whole interface. If it changes, change this file. Until the pipeline lands, the harness says so and exits; `--stub` and the unit tests use `scripts/diagram-eval/stub-pipeline.ts`.
