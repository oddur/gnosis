# Agent instructions

## Running tests

**Agents run browser and performance tests in CI, not on the developer's machine.** These runs, in Docker or on the host, take over the machine: it can't be used while they run.

- **Locally, run only fast checks:**
  - `npm run typecheck` (TypeScript 7, about 2 s);
  - `npm run lint` on the files you changed;
  - the unit test files you changed or that cover your change, for example `npx tsx --test tests/foo.test.ts`.

  Run each at most once per change. Don't run the whole `npm test` in a loop.
- **Don't run these locally,** unless the user asks for that run:
  - browser suites (`test:workbench`, `test:explainer`, `test:diagrams`, `test:browser-smoke`, `test:electron-smoke`, `node scripts/test-workbench.mjs --<check>`), in Docker (`npm run test:browser:docker`) or on the host;
  - `npm run test:native-local`;
  - `npm run test:perf`;
  - the conflict lab or resolver audit;
  - any repeated or looped run.
- **PR CI runs the light set:** `Check (ubuntu-latest)` (lint, TypeScript, startup bundle, Electron smoke), `Unit tests (ubuntu-latest n/2)`, and the website and extension builds when they change. The browser suites, the Windows unit tests, Check on macOS and Windows, and Package on every platform run on `main` after the merge. Add the `full-ci` label to run them on the PR too, for a change to platform code, packaging, the browser suites or CI. On a PR, Linux then runs every browser suite, macOS and Windows run only the OS-sensitive ones, and macOS runs no `Check`; `main` and the nightly run keep everything on every platform ([details](docs/continuous-integration.md#labels)).
- **Iterate on one failing suite with the Suite workflow,** not a full run or the `full-ci` label: `gh workflow run suite.yml -f ref=<branch or SHA> -f suite=<suite> -f os=<ubuntu|windows|macos|all>`, with `-f repeat=3` (up to 5) to tell a flake from a failure. `<suite>` is a key from `node scripts/run-browser-suites.mjs --list`, such as `diff-gaps`. Watch it with `gh run watch`; a failed run uploads its logs and dumps as an artifact, and `-f screenshots=true` adds screenshots ([details](docs/continuous-integration.md#run-one-suite)). Use `os=macos` only when the failure is macOS-only: macOS runners are scarce.
- **A red `main` comes first:** fix it, or revert the PR that broke it, before you merge anything else.
- **Push once per round:** batch the fixes from one review into a single push, and don't update a PR from `main` while its CI is running. Each push cancels the run in progress, and its runner time is lost.
- **Push the branch and let CI run them:** the PR's run with `full-ci`, or `main`'s run after the merge ([list](docs/continuous-integration.md)). To reproduce a flaky failure, rerun the job or add diagnostics. Don't loop it locally.
- **Read failures from the job logs:** `gh api repos/oddur/gnosis/actions/jobs/<id>/logs` (`gh run view --log-failed` can come back empty).
- Never set `GNOSIS_BROWSER_ON_HOST=1`.
- **Screenshots are off unless asked for.** A browser suite writes PNGs only with `GNOSIS_SCREENSHOTS=1` or `GNOSIS_SCREENSHOT_DIR` set (`screenshotsEnabled()` in `tests/workbench-ready.ts`). CI sets neither. A new `capture` helper returns early when the switch is off, after the waits it does first. A capture never stands in for a wait: wait for the state you read next ([details](docs/continuous-integration.md#screenshots)).

The commands below stay available for a developer who chooses to run a suite locally:

```bash
npm run test:browser:docker -- --review-evidence        # one workbench check, in Docker
npm run test:native-local -- --shard 1/3                # the suites of Browser (macos-latest 1/3), natively
npm run test:native-local -- --os-sensitive --shard 1/2 # a PR's Browser (macos-latest 1/2, OS-sensitive)
```

## Tests wait for a state, never for time

A fixed wait is too short on a slow CI runner, and the check then fails at random. These rules apply to every test: browser suites, unit tests and their helpers.

- **Wait for a state.** After an action, a check waits for a settled signal or for a condition the page reports, then reads layout or the DOM. Never read or assert after a fixed sleep, a `setTimeout` delay or a number of animation frames. Wait on `waitSettled(contents, key)` from `tests/workbench-ready.ts` for a part that registers with `lib/test-settled.ts` (a virtualized list registers with `useVirtualizerSettled`), and add a key there when a check needs one. Before reading where diff lines are, wait on `waitDiffLayout`: its `diff-heights` key (`lib/diff-heights.ts`) says the file groups and slices near the view have their real heights, not content-visibility placeholders, with every resize delivered. It covers the Changes stream and the Explanation document only, not Conflicts, Conversation or step cards. After `win.setSize`, wait until `innerWidth` shows the new size.
- **A poll loop is fine.** A loop that re-checks a condition every few milliseconds, with a backstop that fails with a state dump, does not wait on time: the interval is not the assertion. Mark its interval `// timing-ok: poll`. A loop that waits until a value stops changing is not a poll: it guesses how long the value takes to settle, so wait for a settled key the app reports instead.
- **Prove an absence with a positive signal.** To show that something did not happen, such as Enter not submitting, wait for a signal that the event was handled (a flag a listener sets, a settled key), then assert the absence.
- **Control the clock.** Unit tests inject `now` or use fake timers (`mock.timers` from `node:test`, or the module's own clock). Advance the clock instead of waiting for an interval, a debounce or a TTL, and never assert on real elapsed milliseconds.
- **Perf is not pass/fail.** Report durations through `assertPerf` or `withinPerf` (below). Where the property is structural, assert the structure: where the work ran, how many renders, the order the worker started its jobs in.
- **Control concurrency.** A test never races live background work such as sync, polling or prefetch: pause or step it through a test hook, or assert an invariant that holds whatever the timing.
- **Timeouts only catch hangs,** and print what was waited on and the relevant DOM or model state, so the CI log alone explains the failure.
- **Identify browser controls by action.** Use `clickControl(win.webContents, 'changes')` from `tests/workbench-controls.ts` for shared workbench controls. Use the same selectors for pointer and keyboard tests. Wait for the resulting state (selected tab, changed count, visible panel). Keep exact checks for fixture data, filenames and intentional copy contracts.
- **Assert the directive, not the wording.** For prompts and UI copy, check that a directive or label is present or absent, and keep safety negatives (never "Nothing was pushed" after a push). Don't pin whole sentences, exact pixels, colours or the library's own behaviour.
- **Fix the cause.** A flake that shows a race or a layout shift in the product is fixed in the product. For a failure seen only in CI, add the state dump first, read it from CI, then fix it.

`npm test` and `npm run check:test-timing` run `scripts/check-test-timing.mjs`, which counts the fixed-time waits in `tests/` (`sleep(…)`, timer promises, frame waits and frame loops, loops that wait until a value reads the same a few times running, `waitForTimeout`). Existing waits are being removed, so each file may have at most its count in `scripts/test-timing-baseline.json`, and a new file none. When you remove waits, lower the baseline with `node scripts/check-test-timing.mjs --update`. Never raise it.

In CI, `scripts/run-browser-suites.mjs` stops a browser suite only when it makes no progress for 5 minutes (no page call returns and it reports no step or result), or when it runs far longer than it usually takes, and prints its last output. A suite that fails or hangs runs once more. If it passes then, the job passes, and the suite is reported as flaky in a warning and in the job summary. Treat a flaky suite as a failure to fix at its cause ([details](docs/continuous-integration.md#hangs-and-flaky-suites)).

## Performance budgets

- CI does not enforce timing budgets. When `CI` is set, every suite still runs its functional assertions, and timing assertions only log their value against the budget as `[perf]` lines.
- After you change rendering, scrolling, sync, diff or queue code, copy the `[perf]` lines for the suites you touched into the PR description, and say which budgets went over. Take them from the PR's CI job logs when it ran with `full-ci`; otherwise from `main`'s run after the merge, as a PR comment. Don't run `npm run test:perf` locally unless the user asks.
- Timing loops and traces in a CI suite can run only where budgets are enforced (`PERF_ENFORCED`, as in `--interaction-perf` and `--comment-typing`), with the structural checks always on. Their `[perf]` lines then come from `npm run test:perf`, not from CI.
- Use `assertPerf` or `withinPerf` from `tests/perf-budget.ts` for any new timing budget, never a plain `assert`. `npm run test:perf` finds the tests that use it by itself. A check that guards behaviour (order, a leak, a timeout) must not depend on the machine's speed: use mocked timers, or check order instead of milliseconds.
- See [Performance tests](docs/continuous-integration.md#performance-tests).

## Diff presentation

- Diff presentation is shared: Changes (PrFileInspection/ChangesDiff) and Explanation slides (SlideView/ReviewDiff) must render diffs through the same components; any change to diff presentation must land in both, and both must be checked in screenshots and tests.
- The shared pieces are `components/ChangesDiff.tsx`, `components/DiffFileHeader.tsx`, `components/useDiffFileModel.tsx` and `lib/diff-gaps.ts`. Topic-only features (inline explanations, review-check pins, the topic's hunk subset) ride on top through props and annotations. `--explanation-parity` checks that both surfaces render the same hunk headers and palette, and that the Conflicts view (`components/ConflictDiff.tsx`) does too.
