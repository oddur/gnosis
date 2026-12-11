# Eval baselines

Results from model-backed evals, kept so a later run can be compared with them. The harnesses and their scenarios live elsewhere:

| Eval | Command | Scenarios | Harness docs |
|---|---|---|---|
| Explanation diagrams | `npm run eval:diagrams-v2 -- --yes --runs 3 --parallel 3` | `tests/fixtures/diagram-eval/` (14) | `docs/diagram-evals.md` |
| Explanation shapes | `npm run eval:shapes -- --yes` | `tests/fixtures/shape-eval.json` (63) | `docs/explanation-shapes.md` |
| Hallucinations (grounding) | `npm run eval:grounding -- --yes` | `tests/fixtures/grounding-eval.json` (5) | below |
| Research before writing | `npm run eval:research -- --yes` | `tests/fixtures/research-eval.json` (3) | below |
| Schema model reader | `npm run eval:schema-model -- --yes` | `tests/fixtures/schema-model-eval/` (5) | below |
| Comprehension | `npm run eval:comprehension -- --yes` | `tests/fixtures/comprehension-eval/` (9), `context/` (7), `update/` (8) | below |

All six make real model calls and ask before they start. A diagram run of 3 × 14 scenarios is about 525 calls (about 175 a run), and an hour or two with `--parallel 3`. A shape run is one call per case. Keep the machine awake while one runs: a sleeping laptop stalls the calls.

## Hallucinations (grounding)

`npm run eval:grounding` asks a section writer to explain five synthetic PRs. In each one, the tempting answer is wrong:
- a misleading function name;
- a constant whose old value is only in a stale comment;
- an author claim in the PR body that the code contradicts;
- a dead code path;
- a renamed symbol.

**The metric is ungrounded claims, with a target of 0.** The scorer (`scripts/grounding-eval-lib.ts`) runs the grounding check (`lib/explanation-grounding.ts`) on the writer's own text, before the grounding pass removes anything. Every backticked name or value that is not in the writer's sources counts. Each case also lists forbidden claims that the check cannot see because the value is somewhere in the code, such as the stale comment's number. Each case also reports what the grounding pass would remove, run with no model (the rewrite returns the text unchanged), and how many removed sentences match the case's `correct` patterns: those are false removals. Forbidden claims count only when affirmative, not when negated or credited to a comment. The unit tests (`tests/grounding-eval-set.test.ts`) check, with no model call, that the scorer flags each case's tempting answer and passes its faithful one.

**Cost:** one writer call per case, so 5 calls, plus a retry only when a reply does not parse. Each call is about 10k input tokens (the writer's system prompt and a small diff) and 1–2k output tokens: about 50k input and 10k output tokens in all. A run takes a few minutes. No baseline has been run yet.

## Research before writing

`npm run eval:research` checks that research brings in a fact the diff cannot show, and that the writer states it with a valid finding reference. Each case is a small repository that the script makes with Git at a base and a head commit. The cases need:
- reachability: only a test calls the changed function, though the description says customers get the fix;
- a caller assumption: the only caller adds 1 to a result that can now be `undefined`;
- the old design at base: the replaced session store wrote files to disk with a 24-hour expiry, and that code is outside the diff.

For each case, the script runs the research step (`lib/research-pipeline.ts`) with the real research service, clone and MCP server (`src/research-runner.ts`), with the case's open questions. The MCP server runs under Node (`scripts/research-mcp-stdio.ts`). GitHub reads are off, so the `gh_*` tools answer "not found". A section writer then explains the PR with the checked findings beside the diff.

Then the script runs the research step for the case again, at the same commits, with the findings cache (`lib/research-cache.ts`) that the first pass filled. **This second pass must make 0 research calls.** The cached findings are checked again against the commits, with no model call. A case whose second pass makes a call fails. The report gives each case's research calls and lookups for both passes, and the totals.

**The bar:** in every case, the needed fact is stated with an `[F#]` that names a checked fact, and the text has 0 ungrounded claims. Ungrounded claims are names that no source holds, references to unknown findings or to open questions, and the case's forbidden claims. The scorer is `scripts/research-eval-lib.ts`. The unit tests (`tests/research-eval-set.test.ts`) check, with no model call, that each case's repository builds, that its example finding passes the citation check, and that the scorer passes the faithful answer and flags the tempting one. They also check that without the finding, the faithful answer fails.

**Diagnostics:** each run writes one JSON file per case to `.impeccable/research-eval/<timestamp>/<case>.json` (gitignored) and prints the folder. A file holds:
- the topic and its open questions;
- the researcher's raw answer;
- every tool call with its input, and its result (cut to 2,000 characters) or error;
- each finding's citation verdict: kept, dropped or downgraded, and why;
- the writer's full context, with the `<research_findings>` block, and its raw answer;
- the scorer's verdict per check: the needed-fact pattern and the sentences that match it with their finding references, and each ungrounded item with its reason.

**Cost:** two calls per case, so 6 calls:
- a researcher with up to 10 tool uses. Each turn resends the conversation, so a call is about 50–100k input tokens and 2–4k output tokens.
- a writer, about 10k input tokens and 1–2k output tokens.

In all, about 200–350k input tokens and 10–20k output tokens. The second passes add no model calls and no tokens, only reads of blob ids and cited lines from the clone. A run takes a few minutes. Options are `--provider claude|codex`, `--model <id>` and `--effort <level>`. No baseline has been run yet.

## Comprehension

`npm run eval:comprehension` measures how well a reader understands a PR from its explanation alone. For each case:

1. The app's explanation pipeline explains the diff (`scripts/comprehension-eval/pipeline.ts`). It makes the same library calls as the app's two-phase path in `src/main.ts`, in the same order: the planner, one writer per topic in parallel, the excerpt check, the text edit, the grounding pass, the final overview, and the overview's grounding. It uses the default explanation options: Concise, with review checks.
2. A reader model answers the case's questions from the explanation's text only. It gets no diff and no repository, and its call is isolated, with no tools. The text is the overview, then each section's title, narrative, details and checks, as Markdown. Each code excerpt is replaced by the diff lines it names. The text is cut into numbered passages (`[P3]`), and the reader lists the passages it relied on. When the explanation does not say, it answers "not stated".
3. A judge grades each answer against the expected answer with a strict rubric: correct, partial, wrong or not-stated. A single false claim makes an answer wrong. The judge sees the questions, the expected answers and the reader's answers, but not the explanation or the code.

Some things differ from the app because the cases are diffs only:
- there are no file contents or definitions beside the hunks;
- Reduce noise is off;
- diagrams are off, because the reader reads text only;
- research before writing is off by default. `--research` turns it on, against a repository made for each case (see below).

**Cases** (`tests/fixtures/comprehension-eval/<id>.json`): nine synthetic PRs. Each case reuses a diff from another eval's fixtures by its relative path:

| Case | Change | Diff |
|---|---|---|
| `pagination-last-page` | bugfix | shape-eval |
| `import-batch-size` | config (a stale comment holds an old value) | grounding-eval |
| `thumbnail-cancel` | concurrency | shape-eval |
| `sku-parse-result` | API change | shape-eval |
| `discount-policy` | refactor | shape-eval |
| `prefs-dual-write` | feature with a migration | diagram-eval |
| `project-archived-at` | data model change | shape-eval |
| `customer-summary-queries` | performance | shape-eval |
| `token-refresh` | multi-file, client and server | diagram-eval |

**The context set** (`tests/fixtures/comprehension-eval/context/<id>.json`, run with `--set context`): seven synthetic PRs whose key answers live outside the diff. In the default nine, the old code that a question asks about is in the diff, so research has nothing to add. These cases measure whether research helps. Each case has its own small diff in `context/diffs/`, and the facts are in its research repository: `research.files` holds the whole base text of a changed file, and `research.context` holds the files the diff does not touch. All names are invented.

| Case | Change | What the diff does not show |
|---|---|---|
| `ledger-csv-export` | bugfix | Reachability: the only caller runs behind `legacyCsvExport`, which is off; users get `exportLedgerXlsx`; a test expects the old output |
| `low-stock-index` | performance | Caller assumptions: `plan_reorders` slices the result and needs lowest stock first, `low_stock_badge` calls `len()`, `REORDER_BATCH` is 25 |
| `notify-retry-loop` | refactor | Old design: `retry.Do` made 5 attempts with backoff, stopped on `Permanent` errors (4xx) and on `ctx.Done()` |
| `upload-chunk-size` | config | Config elsewhere: the gateway's `client_max_body_size 8m`, `maxParallelChunks`, and `resumeOffset`'s hard-coded 4 MiB |
| `session-touch-lock` | concurrency | Another writer: the janitor's `sweepExpired` deletes from the same map every `sweepInterval`; `ActiveCount` reads it |
| `money-format-options` | API change | API consumers: `renderInvoiceLines`, `PriceTag` and `refundableCents` in other apps call the old signature or parse the text |
| `event-dedupe-redis` | feature migration | Old mechanism: `seen_recently` keyed by `(event.source, event.id)` in a per-worker LRU of 10_000 |

A question with `needsContext: true` needs those facts: at least 3 per context case. Every alternative of every key fact of such a question must be an identifier or a value, not a common word. It must be absent from the diff, the title, the description and the question, and present in a base or head file, or be its path (`outsideDiffProblems` in `scripts/comprehension-eval/repo.ts`). The unit tests check this, and the eval refuses to start when it fails. The report splits accuracy and the misled rate by the flag, labelled with the mode (baseline or research).

Each case has 6–8 questions, at least one of each kind:
- `what`: what changed and why;
- `risk`: what can break;
- `where`: the function or line to look at first;
- `before-after`: the behaviour before and after;
- `edge`: a condition or edge case;
- `old-behaviour`: what the old code does.

A question has a short `expected` answer, optional `acceptable` variants, and `keyFacts`. A key fact is a string, or a list of alternatives. The loader refuses a key fact that matches almost any answer: shorter than 3 characters, or a common word such as "now" or "kept". A bare number is allowed, because it matches only at word edges: `4` never matches `40`. A question can also have `wrongFacts`: patterns of the tempting wrong claim.

**Deterministic checks** (`scripts/comprehension-eval/judge.ts`):
- An answer of "not stated", or an empty answer, is not-stated, whatever the judge says.
- A "correct" answer that names none of its key facts drops to partial. Key facts match at word edges, without regard to case.
- A wrong-fact match does not change the verdict. The report lists it, for you to check.
- The judge's reply is read leniently: a verdict in other words ("incorrect", "not stated", "partially correct"), an id in other case or with underscores, `questionId` or `grade` as keys, or an object keyed by id. Anything else is not a grade.
- When the reply leaves questions ungraded, one retry asks for only those questions, with their ids and the four verdicts spelled out. A question still ungraded after the retry is unscored, "not stated" ones too. Unscored answers are counted, and the rates leave them out. The dump keeps every judge reply in full (`judgeRaws`).

**Metrics**, per case (pooled over its runs), per run, and pooled over all (`scripts/comprehension-eval/metrics.ts`):
- **misled rate**: wrong answers / scored answers. **This is the most important number.** A wrong answer means that the explanation misled the reader. The report lists every wrong answer.
- **accuracy**: (correct + 0.5 × partial) / scored answers.
- **not-stated rate**: these answers score 0 for accuracy, but are counted apart from wrong.
- **accuracy and misled rate by question kind**.
- **reading cost**, over correct and partial answers: the words before the deepest passage the answer relied on (mean and median), and the share answered from the first screen. The first screen is the overview's first 120 words. A correct or partial answer that cites no known passage is counted as "uncited".
- **explanation length** in words.

**Options:**
- `--runs N` explains and grades every case N times.
- `--parallel N` runs N case runs at a time (default 2). Writers in a case also run in parallel, as in the app.
- `--set default|context` picks the case set (default: the nine cases). `context` runs only the context cases.
- `--cases a,b` runs only the named cases, from the set.
- `--variant <name>` sets a directive variant (see below).
- `--research` turns on research before writing (see below).
- `--provider claude|codex`, `--model <id>` and `--effort <level>` set the model. The reader and the judge use the same model.

**Variants** (`evals/comprehension-variants/<name>.json`, or a path to a `.json` file) change directives without a code edit. A variant sets one or more fields. Each field replaces a text in every system prompt that holds it:
- `overviewDirective` replaces `REVIEW_OVERVIEW_DIRECTIVE` (`lib/review-overview.ts`): in the planner's prompt, which drafts the overview, and in the final overview pass.
- `writerDirective` replaces `SLIDE_NARRATIVE_DIRECTIVE` (`lib/review-overview.ts`): the section writer's directive for its narrative.
- `sectionRecipe` replaces `BASELINE_RECIPE` (`lib/explanation-shape.ts`): in the writer's recipe, and in the planner's prompt, which plans the sections by it.

In a field, `{{BASELINE}}` stands for today's text. The eval applies all fields in one pass where the model calls go out, so text that one field puts in is never replaced by another. The report says when a field was applied to no call. The variants:
- `answer-first`: today's overview, then answer first. It scored 84% accuracy and 0% misled against the baseline's 85% and 1% (2 runs each), but its "what" accuracy fell from 100% to 87%.
- `answer-first-v2`: today's purpose sentence and paragraph first, with an opening sentence that says what changed. Then three one-sentence lines, **What changed**, **What can break** and **Look first**, each ending with its section.
- `old-behaviour-rule`: a writer directive. When a section changes behaviour, it states in one sentence what the old code did, before what changed, and cites the removed lines or a finding. It won the first baseline (below). #735 moves the rule into the app's writer directive.

```
npm run eval:comprehension -- --yes --runs 2
npm run eval:comprehension -- --yes --runs 2 --variant answer-first-v2
npm run eval:comprehension -- --yes --runs 2 --variant old-behaviour-rule
npm run eval:comprehension -- --yes --runs 2 --research
npm run eval:comprehension -- --yes --runs 2 --set context
npm run eval:comprehension -- --yes --runs 2 --set context --research
```

**Research mode** (`--research`) runs the research step as the app does with research on:
1. For each case, the eval makes a Git repository with a base commit and a head commit (`scripts/comprehension-eval/repo.ts`, written by `materializeResearchCase` in `scripts/research-eval-lib.ts`).
   - The files the diff changes come from the diff: each hunk's old side at its line numbers, blank lines between hunks, and the head is the base with the hunks applied.
   - A case's `research.files` gives a changed file's whole base text where the lines before the first hunk matter, such as the type a hunk sits in.
   - Its `research.context` adds files outside the diff to the base: callers, definitions, configuration. All of it is invented.
   - The old code that each old-behaviour question asks about is in the base commit. A unit test checks this.
2. The planner lists open questions per topic.
3. `runTopicResearch` runs the real research step: the research service, the clone and the MCP server under Node (`scripts/research-offline.ts`, shared with the research eval). GitHub reads are off.
4. Each writer gets its topic's checked findings, and the grounding pass accepts them.
5. The reader sees each section's text, then the findings its text cites (`[F2]`), with their claims and cited lines.

The writers still get no file contents, so the two modes differ only by research. The report adds the researcher calls and the lookups, in total and per case. The dumps hold each case's research summary, findings and open questions.

**Output:** the report prints:
- a line per case, per run (with `--runs` above 1) and pooled;
- accuracy by kind;
- when any question needs context: accuracy and the misled rate for those questions and for the rest, labelled with the mode. `summary.json` holds the same split (`pooled.byContext`, `perCase.<id>.byContext`) with the `mode` and the `set`;
- the misled answers;
- the wrong-fact flags to check;
- the calls by step, with tokens estimated from characters.

Each case run writes `.impeccable/comprehension-eval/<timestamp>/<case>[.runN].json` (gitignored). The file holds the plan, the explanation as Markdown with its passages and word offsets, the reader's raw reply, every judge reply, research's findings (with `--research`), each answer with its question, expected answer, judge verdict and reason, key and wrong facts, and override, the case's metrics, and every model call. `summary.json` holds the pooled and per-case metrics and the call totals.

**Cost:** the script prints an estimate before it runs and asks first. Per case and run:
- planner: 1 call;
- writers: 1 call per topic, usually 1–3;
- text edit: 1 call;
- grounding rewrites: 0 calls when every section is grounded, at most 1 per section and 1 for the overview;
- overview: 1 call;
- reader: 1 call;
- judge: 1 call, and 1 retry only for questions its reply left ungraded;
- with `--research`, researchers: 1 call per topic with open questions (0 to T), each with up to 10 tool uses. Each turn resends the conversation, so a call is about 50–100k input tokens.

The estimate assumes one topic per two changed files (1–4). Its typical range runs from no grounding rewrite to a rewrite for every section and the overview. The top of that range is the typical high, not a maximum: a planner that makes more topics, or a retry, costs more. For the nine cases, one run is about 71 calls (typical range 62–88), about 540k input and 100k output tokens. With `--research`, one run is about 88 calls (typical range 62–105), about 1.8M input and 150k output tokens. Most of the input is the researchers' turns. For the seven context cases (one or two changed files each, so one topic), one run is about 49 calls (typical range 42–56), about 340k input and 65k output tokens: 7 cases × (pipeline about 5 + reader 1 + judge 1). With `--research`, one run is about 56 calls (typical range 42–63), about 870k input and 85k output tokens: one researcher per case on top. `--runs 2` doubles these figures. These are rough figures; the run prints the real call count at the end. The unit tests (`tests/comprehension-eval.test.ts`) make no model call. They check that the cases validate (both sets, and that each context case's outside-diff facts are absent from its diff and present in its repository), the scorer's deterministic rules and lenient judge reading, the metrics, the reading cost, the variant fields, each case's research repository (built with Git and compared with the case's base and head), and the CLI's options.

### The Brief against the overview (`--brief`)

`npm run eval:comprehension -- --brief` checks the Brief (lib/explanation-brief.ts) before it ships. For each of the nine default cases, the pipeline writes the explanation and then the Brief, with the app's checks and one tighten rewrite (`scripts/comprehension-eval/pipeline.ts`). Unlike the app, it writes a Brief for a one-section explanation too, so every case counts; the report marks those cases. The reader then answers the case's high-level questions twice: from the Brief alone, and from the overview alone. The questions are the case's `what`, `before-after` and `risk` questions, and one `impact` question per case from `tests/fixtures/comprehension-eval/brief/impact-questions.json`. The normal run never asks the impact questions. The judge grades both sets of answers against the same expected answers. A Brief that fails its checks gives the Brief arm "not stated" for every question, as the app then shows no Brief.

A soft rubric judge reads the Brief alone and scores 1–5 for "readable without the code" and "no nitty-gritty", with a reason each.

**The bar:** the Brief answers more (higher accuracy than the overview) and misleads on none (0 wrong answers). The report prints both arms per case, pooled and by kind, the Brief's wrong answers, the rubric means, how many Briefs were written and their length, and PASS or FAIL.

**Cost:** per case, the explanation as above, the Brief (1 call, plus 1 tighten rewrite when a check fails), 2 readers, 2 judges and the rubric: about 107 calls for the nine cases (typical range 98–133), about 680k input and 130k output tokens. `--dry-run` prints the estimate and the questions and makes no call.

### Section reuse after a push (`--update`)

`npm run eval:comprehension -- --update` checks section reuse after a push (lib/explanation-reuse.ts) before it ships. The update set (`tests/fixtures/comprehension-eval/update/<id>.json`) has eight synthetic PRs with two pushes each, from the same base: `previousDiffPath` is the first push and `diffPath` the second. `push` names what the second push does. Six small cases (one or two sections each) cover a line shift only, a callee changed in another file, a rename a kept section names, a new file, a change in a hunk's context lines, and a test-only change. Two large cases (`"scale": "large"`, about ten files and 6–8 sections) have a typical "address review comments" second push: it changes one or two areas, shifts one unchanged hunk's lines, and leaves the rest byte-identical; in `order-pricing-review`, an unchanged API section depends on the pricing code the push changes. The questions ask about the second push. `--only a,b` (or `--cases a,b`) runs only those cases.

Two arms explain the second push. The full rewrite runs the pipeline on the second diff. The reuse update runs it on the first diff, then on the second as an update (`previous` in `scripts/comprehension-eval/pipeline.ts`): sections whose hunks are unchanged and that still ground are kept, the planner sees them as fixed, and the overview is written again. The reader and judge grade both arms.

**The bar:** the update misleads on no question that the full rewrite answers correctly, and it makes at least 40% fewer explanation calls (the reader's and judge's calls are left out; the first push's explanation is reported apart, since the app pays for it once whatever happens next). The report prints both arms' metrics, calls and input tokens, what each update kept, pass or FAIL for each part of the bar, and the savings and misleads for the large cases on their own beside the small ones and the total.

**Diagrams** (`--diagrams automatic`, `--update` only): both arms draw the explanation's diagrams as the app does by default: one intents call for the overview and every section, then each planned diagram drawn, checked, fixed or shortened, reviewed, repaired and, when it stays wrong, redrawn smaller (`drawDiagrams` in lib/diagram-pipeline.ts). An offscreen Electron renders them for the reviewer, as the diagram eval's renderer does (`scripts/diagram-eval/render.ts`). In the reuse arm the kept sections keep their diagrams and cost no call; the overview map is drawn again from every section. The report counts diagram calls per arm, and they count as explanation calls.

**Large cases.** `order-pricing-review` and `subscription-renewals-review` are 14–15 files of separate modules (pricing, validation, stock, fulfilment, emails, refunds; plan changes, renewals, card updates, reminders, invoices, seats), with a description that lists each, so the first push should plan 6–8 sections. With large cases in the run, the savings bar is checked on them.

**Cost:** without diagrams, about 191 calls for the eight cases (typical range 167–254), about 1.6M input and 280k output tokens; with `--diagrams automatic`, about 395 (311–638). The two large cases alone with diagrams (`npm run eval:comprehension -- --update --diagrams automatic --only order-pricing-review,subscription-renewals-review --yes`): about 146 calls (116–254), about 1.4M input and 230k output tokens. `--dry-run` prints the estimate, and the large cases' share, and makes no call.

### Cross-file research (`--cross-file`)

`npm run eval:comprehension -- --cross-file` checks cross-file research: the impact map before planning (lib/impact-map.ts), typed open questions with a recipe per kind (lib/research-questions.ts), lookups by risk (`allocateLookups` in lib/research-pipeline.ts), and the writers' `<research_covered>` line. The cases are the cross-file set (`tests/fixtures/comprehension-eval/cross-file/<id>.json`, four synthetic PRs whose repositories hold the code the change affects: a function whose callers break, an interface with two implementers that ignore the change, a removed setting still read, a behaviour change no test covers) and the update set's two large cases at their second push. Questions marked `"crossFile": true` hinge on an effect in another file; most carry `wrongFacts` for the plausible wrong answer.

Two arms explain the same cases, both with research before writing against each case's repository: the baseline (cross-file research off, as before) and the new arm (on). In the app, `GNOSIS_CROSS_FILE_RESEARCH=off` turns it off, so one build runs both ways. The same reader and judge grade both.

**The bar:** fewer misleads on cross-file questions; no new mislead on any other question; accuracy over all questions not lower; and at most 20% more explanation calls. The report prints, per arm, accuracy, misleads and not stated on cross-file, other and all questions; research calls and lookups; explanation calls and input tokens; per-case results; and pass, FAIL or inconclusive (no baseline misleads to remove) for each part of the bar.

**Cost:** about 120 calls for the six cases (typical range 84–144), about 2.5M input and 205k output tokens. `npm run eval:comprehension -- --cross-file --dry-run` prints the estimate and makes no call.

### First baseline, 2026-12-08

Two runs of each configuration over the nine cases, model `claude-opus-5-5`, with the same reader and judge. The cells left as — were not reported for that run.

| Configuration | Accuracy | Misled | Not stated | Old-behaviour accuracy | "What" accuracy | First screen |
|---|---|---|---|---|---|---|
| Baseline | 85% | 1% | 7% | 61% | 100% | 10% |
| `--research` | 85% | — | — | 61% | — | — |
| `--variant answer-first-v2` | no gain | — | — | — | 88% | — |
| `--variant old-behaviour-rule` | **91%** | — | **3%** | **81%** | — | — |

An earlier pair of runs of `answer-first` (v1) gave 84% accuracy, 0% misled, 87% "what" accuracy and 12% first screen.

What it showed:
- **Old behaviour was the gap.** Baseline explanations answered only 61% of the old-behaviour questions. The old-behaviour rule raised that to 81%, and accuracy overall to 91%. It also halved the not-stated rate. Its explanations were the same length as the baseline's.
- **Research did not help these cases.** The old code each question asks about is already in the diff, so the findings added nothing a reader needed.
- **Neither answer-first overview gained.** Both lowered "what" accuracy (87% and 88%, against 100%).

The `empty-code` question of `sku-parse-result` had a wrong expected answer in these runs. It said that `unwrap_or_default` falls back to the default. In fact, splitting an empty string yields one empty part, so the family is empty and fails the length check. The expected answer is fixed. The result is the same, Err(SkuError::Family), so the numbers above stand within about one answer.

## Explanation diagrams, 2026-12-07

`diagrams/2026-12-07/summary.json` is the run that passed the bar: model `claude-opus-5-5`, main at #711. For every scenario and run it holds:
- the plan and the diagram intents;
- each diagram's Mermaid or SVG source and its attempt history (generate, fix, review and repair, with severity);
- the judge's scores and notes;
- the bar.

The gallery images are not committed (about 7 MB). Rerun to regenerate them.

**The bar** (since #711): one invocation with `--runs 3`.

| Pooled over every run's shown diagrams | Must hold in every run |
|---|---|
| Kind precision ≥ 0.85, recall ≥ 0.85 | Shown diagrams valid (every free check passed) |
| "None" scenarios get no diagram | Zero diagrams judged wrong |
| Judge accuracy mean ≥ 4.5 | No clarity below 3 |
| Mental model mean ≥ 4, clarity median ≥ 4 | |

**Result:**

| Measure | Result |
|---|---|
| Precision / recall | 0.88 / 0.95 |
| "None" respected | 6/6 |
| Accuracy | 4.72 |
| Clarity median (lowest) | 4.0 (3) |
| Mental model | 4.53 |
| Wrong | 0 |
| Drop rate | 28% |
| Calls | 273 |

**How it got there.** One run per round, except where noted. Rounds 1–7 used the earlier per-run bar: clarity mean ≥ 4, two passing runs in a row.

| Round | Change | Precision | Recall | Accuracy | Clarity | Wrong |
|---|---|---|---|---|---|---|
| 1 | First pipeline (#708) | 0.70 | 0.54 | 4.40 | 4.00 | 0 |
| 2 | Placement rules, review severity, safe labels, structure in every frame | 0.92 | 0.92 | 4.58 | 3.92 | 0 |
| 3 | One meaningful band, outcomes, call-direction edges, quieter context nodes (#709) | 0.92 | 0.85 | 4.67 | 3.92 | 0 |
| 4 | ELK layout, sharper overview rule | 0.92 | 0.85 | 4.80 | 3.90 | 0 |
| 5 | Dedicated intent call, guard styling, "changed" chip | 0.81 | 1.00 | 4.50 | 3.79 | 0 |
| 6 (×2) | Conditional edges, no unreviewed diagrams, one diagram per section | 0.86 / 0.81 | 0.92 / 1.00 | 4.75 | 3.83 | 0 |
| 7 (×2) | Wiring-edge lint, fewer section diagrams | 0.80 / 0.87 | 0.92 / 1.00 | 4.33 / 4.54 | 3.75 / 3.85 | 0 |
| 8 (×3 pooled) | Recalibrated bar, judge anchors, `--parallel` | 0.86 | 0.92 | 4.67 | median 4.0 | 0 |
| 9 (×3 pooled) | Hard show gate, planner retry, UI-state rule | **0.88** | **0.95** | **4.72** | **median 4.0** | **0** |

**What we learned:**
- **Clarity hit a ceiling.** It plateaued at 3.8–3.9 because the judge gave almost every diagram 4 and never 5.
- **Single runs are too noisy to judge on.** The same code scored precision 0.80 on one run and 0.87 on the next, so the bar pools 3 runs.
- **Architecture maps are the weakest kind.** The problems were wiring edges, crossings, missing conditions and width. A known follow-up: switch wide maps to top-to-bottom layout.

## Explanation shapes, 2026-12-07

`shapes/2026-12-07/run1.txt` and `run2.txt` hold the per-case lines (HIT, OK as an acceptable alternative, MISS) and the summary of two runs over the 63 cases, model `claude-opus-5-5`.

| Run | Code | Primary | Extras not expected | No-extras clean |
|---|---|---|---|---|
| run1 | #703 + #704 | 62/63 | 6 | 4/5 |
| run2 | + #707 (a refactor needs evidence in the diff) | 63/63 | 7 | 4/5 |

## Prose style

The grounding eval and the shape eval also print a `PROSE STYLE` block after their own report. It checks the model's text against the writing rules in `lib/prose-style.ts` (connected paragraphs, Simple English). The checker is `lib/prose-style-check.ts`, and the report is `scripts/prose-style-eval-lib.ts`. Both are pure code: the block adds no model call and no cost to either eval.

- `npm run eval:grounding -- --yes` checks each case's section narrative (with its title) and, apart, its details: 5 calls, as above.
- `npm run eval:shapes -- --yes` checks each case's overview summary from the planner: 63 calls, one per case, as above.

Each text gets one line: bullet lines out of prose lines, sections that are only bullets (and how many of them are not a real list), sentences over 25 words, banned modals (should, would, may, might, could), semicolons, and "e.g.", "i.e." or "etc.". Fenced code and inline code are not read. The findings follow under the line.

**The bar**, over the whole run: bullet lines under 40% of prose lines, 0 all-bullet sections that are not a list, 0 banned modals and 0 semicolons. A section that is only bullets counts as a list when it is a numbered list, a single item, or one-sentence items where no item continues the one before with a reasoning connector ("So…", "Then…", "As a result…"). Long sentences and "e.g." are reported but are not in the bar. No baseline has been run yet.

### Code excerpts

The grounding eval also runs each section's excerpts (narrative and details together) through the app's excerpt check, `lib/explanation-excerpt-relevance.ts`, against the case's hunks. It is pure code, with no extra call. The section's line ends with `excerpts N (tied T, trimmed R, dropped D)`, and an `Excerpts` line after the style bar gives the totals:

- **per section**: excerpt fences the writer wrote, over the sections checked;
- **tied before trimming**: the share whose lines hold a name, path or value that the paragraph above puts in backticks (rule a), before any trimming;
- **trimmed**: the share shown, but cut to fewer lines (rule b, at most 6 lines unless one whole control-flow block, up to 12; rule d, at most 3 lines of a data file);
- **dropped**: the share removed: unresolved, untied, a repeat still over half of a hunk longer than 6 lines after trimming (rule c), or past the limit of 2 per section.

Each share is of the excerpts written. There is no bar yet: a good run has a high tied share and few excerpts per section. No baseline has been run yet.

## Comparing a new run

1. Run the eval on the same scenarios, with the same model.
2. Diagrams:
   - the new run writes `.impeccable/diagram-eval/<time>/summary.json`;
   - compare its pooled bar with the result above;
   - for any scenario that changed, compare the `planned` intents and the shown diagrams' sources and judge notes with the baseline file.
3. Shapes: diff the HIT, OK and MISS lines with `shapes/<date>/run*.txt`.
4. When a change is accepted, add a dated folder here and a row to the history tables.

## Schema model reader

`npm run eval:schema-model` asks the schema diff's model reader (`lib/schema-dialects/model.ts`) to read five synthetic migrations: MySQL alters, a SQLite table rebuild, SQL Server with a conditional change, Postgres with a procedure that builds DDL at run time, and MySQL with a prepared statement. Code verifies each answer as the app does, and `scripts/schema-model-eval-lib.ts` scores the verified operations against the hand-written ones in `cases.json`, by operation, table and subject.

**The metrics are verified-operation precision and recall.** Unverified operations are dropped before anything is shown, so the app shows 0 of them; the report counts them, and they lower recall. A conditional or dynamic statement is expected as one `uncertain` operation on its line, whatever tables it names.

**Cost:** one call per case, 5 calls, each about 1.5k tokens in and up to 1.5k out: a few cents and a minute or two. No baseline has been recorded yet. The unit tests (`tests/schema-diff.test.ts`) check, with no model call, that every expected answer passes verification and scores 100% against itself.
