# Explanation shapes

An explanation's shape tells its writers which questions the reader needs answered. The code is in
`lib/explanation-shape.ts`.

## Baseline and shapes

Every explanation follows the baseline recipe, in this order:

1. What changes, for whom: the behaviour difference in one or two sentences, "before X, now Y" when there is a before.
2. Why: credited to the author when it comes from the PR description, stated plainly only when the code shows it.
3. How: the mechanism with real excerpts, split by reader question, not by file.
4. Consequences: side effects, failure behaviour, compatibility.
5. Evidence: what the tests set up and assert, without a claim that they passed. It says so when no test covers the new
   behaviour.
6. Open questions: what the code leaves uncertain, as a question.

Points 1–3 are always required. Points 4–6 appear only when the code shows something for them.

A shape adds required points to the baseline or changes its order. It never replaces the baseline. An explanation with no
shape uses the baseline only and is labelled **General**. There are eleven shapes, each with an entry test:

| Shape | Entry test: the change… |
|---|---|
| bugfix | corrects a wrong outcome for a specific input or state |
| refactor | moves or restructures code, and the behaviour is meant to stay the same |
| performance | makes the same work faster or cheaper |
| ui | changes what a user sees or does on screen |
| api | adds or changes an interface that other code or people use |
| data | changes the shape of stored or sent data |
| dependency | adds, removes or updates a third-party dependency or a toolchain version |
| mechanical | applies the same rule in many places |
| revert | undoes an earlier commit or PR |
| concurrency | changes ordering, locking, queues, asynchronous work, retries or cancellation |
| security | changes a trust boundary |

## Detection

The planner detects the shapes in the call that plans the explanation. The single-pass writer detects them in its one
call. There is no extra model call. The answer is a `shapes` list. Each entry has `shape`, `role` (`primary` or
`extra`), a one-line `reason` that cites the change, and a `confidence` (`high` or `low`).

The planner's context lists the PR's public API changes in `<public_api_changes>` (#397, `lib/public-api.ts`): each
exported or public function, type, method or field whose signature the PR adds, removes or changes, compared from both
versions of the file, or marked partial when Gnosis had only the diff. These are the facts for the **api** shape's
entry test. Files in languages without rules are not listed, so a missing file is not evidence of no change. The eval
(below) builds the same block from each case's diff, marked partial, as it has no file contents.

`resolveShapeDetection` enforces the rules in code:

- At most one primary shape, which sets the order. Up to two extra shapes, which only add their required points.
- Only high-confidence entries with a known shape, a role and a reason apply.
- Without a valid primary shape, the explanation is General, extras included. Low confidence, a missing reason, an unknown
  shape or a malformed answer all give General.

## The Shape setting

**Shape** in the explanation options is **Detect** (the default), **General**, or one of the shapes.

- A shape gives exactly that primary shape, with no extras. General gives the baseline only. In both cases the planner
  is told the shape and does not detect.
- The setting belongs to one explanation. "Remember for this repository" never saves it.
- Regenerate restores the explanation's options: a shape set by the reader stays, and Detect detects again.
- Changing it in the options of an existing explanation shows a note, and the button reads **Regenerate**.
- An update of a local explanation keeps the explanation's shapes and does not detect again.

## What is saved

The explanation saves `shape` (the primary shape, absent for General), `shapeExtras`, `shapeReasons`,
`shapeConfidence` and `shapeSource` (`detected` or `user`). Older explanations are mapped when they are read. The file
is not rewritten:

| Saved shape | Read as | Shape line |
|---|---|---|
| `small-fix` (#691) | bugfix | "Detected earlier." |
| `api`, `concurrency`, `refactor` (#691) | the same shape | "Detected earlier." |
| `feature` (#691) | General | "Detected earlier." |
| none (before #691) | General | no shape line |

## The shape line

The overview, or the context of a single-section explanation, shows one muted line above the provenance line:

- "**Bugfix** · also concurrency — Detected: *reason* · Change"
- "**Bugfix** — Set by you · Change"
- "**General** — No specific shape matched, so this uses the general explanation. · Change"

**Change** opens the explanation's options with Shape focused. Queue rows, the drawer and Triage show no shape.

## One section

When the planner writes exactly one section, the explanation is a single page for any shape, General included. The
planner is told: "If the whole change answers one reader question, write one section; do not split a small change to
fill an overview." Such a change is usually under about 80 changed lines in 1–3 files. This is guidance, not a limit.

## Override log

When you regenerate with a Shape other than the one the explanation detected, Gnosis adds
`{ detected, chosen, prUrl, at }` to a local log. The log keeps the newest 200 entries. It is never sent anywhere. It is
in the diagnostics export (Settings › Diagnostics) as `explanationShapeOverrides`.

## Shape eval

`npm run eval:shapes` runs the planner's detection over a labelled set and prints the hits and the confusions.

- It makes one real model call per case, within your usage limits. It asks before it starts. Add `--yes` to run it
  without asking. Without a terminal and without `--yes`, it calls nothing. Tests never run it.
- Options: `--set <file>`, `--provider claude|codex`, `--model <id>`, `--effort <level>`.
- The default set is `tests/fixtures/shape-eval.json`, with its diffs in `tests/fixtures/shape-eval/`.

### Compare a change to the context

To see whether a change to what the planner or the writers read (such as #397's public API block or #399's whole
definitions) makes detection better or worse, run the eval on both versions with the same model:

1. On `main`: `npm run eval:shapes -- --yes > before.txt`.
2. On the branch: `npm run eval:shapes -- --yes > after.txt`.
3. Compare the hits and the confusions at the end of each file. One run is noisy: run each side two or three times and
   compare the totals.

`npm run eval:context-size` measures the size side with no model calls. It builds each case's planner and writer context
with and without #397 and #399, and prints the characters (and tokens, at 4 characters each) per case and in total.
The cases are diffs only, so their files are rebuilt from the hunks, with blank lines between them: a real PR saves more.
`npm run eval:context-size -- --commits 40` measures this repository's last 40 commits with their real files instead.
`--show <case>` prints one case's contexts, before and after.

### The shipped set

The set has 40 synthetic cases. Every diff, title and description was written for the set. The cases are modelled on
the kinds of change in real work: bug fixes with a test, module splits, query and allocation fixes, empty states,
endpoints and CLI options, migrations and file-format versions, package and toolchain bumps, renames and lint fixes,
reverts, worker pools and background queues, and path, authorization and CI-secret fixes. No code, names, paths,
URLs or descriptions were copied from any repository. Names are neutral ("widget", "inventory", "tidewatch"), e-mail
addresses use `example.com`, and lockfile hashes and action SHAs are public, or made up.

The languages are TypeScript and React, Rust, C#, Go and Python, with SQL migrations, YAML, CSS and lockfiles.

- Each shape is the expected primary of at least two cases, and five cases are General.
- `ambiguous` cases fit two shapes, such as a cache that is both performance and concurrency, or a bug fix done in a
  migration. They list the second reading as an extra or in `acceptablePrimary`.
- `trap` cases mislead: a description that claims a speed-up for a refactor, a "Fix:" title on a feature, a revert of
  a revert, and the project's own version bump.

### A case

```json
{
  "id": "amb-sql-unique-email-soft-delete",
  "kind": "ambiguous",
  "diffPath": "shape-eval/amb-sql-unique-email-soft-delete.diff",
  "title": "Let removed members be invited again",
  "description": "Re-inviting someone who had left a workspace failed ...",
  "expectedPrimary": "bugfix",
  "expectedExtras": ["data"],
  "acceptablePrimary": ["data"],
  "why": "Fixes a wrong outcome for a specific state, through a schema migration with a down path."
}
```

- Give one of `diffPath` (a unified diff, relative to the set file) or `prUrl` (read with `gh pr view` and
  `gh pr diff`). The shipped set uses only `diffPath`.
- `expectedPrimary` is `general` or one shape. `expectedExtras` lists up to two other shapes. A `general` case has no
  extras, because detection drops extras without a primary shape.
- `acceptablePrimary` is optional: other primaries that reasonable people could pick. The report marks such an answer
  `OK` and counts it as right, not as a confusion. Its extras are then scored against the expected primary and
  extras, less the detected primary, so a swapped primary and extra is not counted twice. Otherwise extras are scored
  exactly as listed.
- `description` is the PR description that the planner reads for a diff file. `why` is one line on why the labels are
  right, for whoever audits them. `kind` is `clear`, `ambiguous` or `trap`.
- The planner gets the diff and the title and description, without whole file contents.

### Adding a case

1. Write a new change. Do not paste code, names or descriptions from a real repository, private or public.
2. Save it as `tests/fixtures/shape-eval/<id>.diff`, in `git diff` format. One way is to write the before and after
   files in a scratch folder and run `git diff --no-index before after`, then fix the `a/` and `b/` paths. Keep it to
   10–200 changed lines.
3. Add the case to `tests/fixtures/shape-eval.json` with an `id`, a `title`, a `description`, the labels, a `why` and
   a `kind`.
4. Run `npx tsx --test tests/shape-eval-set.test.ts`. It checks without a model call that each diff parses and its
   hunk counts match, that the labels are valid, that ids are unique, that every shape has at least two cases, and
   that there are no keys or e-mail addresses outside `example.com`.
