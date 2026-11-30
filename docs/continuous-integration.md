# Continuous integration

Pull requests run a light set of checks. The heavy suites run on every push to `main`, after the merge, and a release ships only a commit whose `main` run passed. A PR can opt into the heavy suites with a label.

| Check                                                 | Pull request (light set) | `main`, manual run, or PR with `full-ci` (full set) |
| ----------------------------------------------------- | ------------------------ | --------------------------------------------------- |
| `Check (ubuntu-latest)`: TypeScript and unit tests    | Yes                      | Yes                                                 |
| Startup bundle, shard verification, Electron smoke    | Linux                    | Linux; Electron smoke on all platforms              |
| `Package`: unsigned app and installers, all platforms | No                       | Yes                                                 |
| Website, Browser extension                            | When they change         | When they change (Website on PRs only)              |
| Linux browser suites, `Browser (shard n/6)`           | No                       | Yes                                                 |
| Windows unit tests, `Unit tests (windows-latest n/2)` | No                       | Yes                                                 |
| `Check` on macOS and Windows                          | No                       | Yes                                                 |
| macOS and Windows browser suites                      | Only with `native-ci`    | Yes (PR: 2 / 5 shards; `main`: 4 / 5 shards)        |

The table is for a change to the app; see [What each change runs](#what-each-change-runs) for changes that touch only docs, the website or the browser extension. You can start the full set on any branch by hand (Actions, Checks, Run workflow).

### Labels

- **`full-ci`** runs the full set on the PR, as on `main`. Add it to a PR that changes platform code, packaging, the browser suites or CI itself, or when you want the heavy results before the merge.
- **`native-ci`** adds only the macOS and Windows browser suites to the light set, and runs every part, also for a docs-only PR. It is kept for older PRs and scripts; prefer `full-ci`.

Adding or removing either label on an open PR starts a new run that replaces the one in progress. Any other label, and any label change on a closed PR, starts a run in which every job skips; it does not cancel the run in progress. The `changes` job reads the labels when it runs, so re-running all jobs after a label change also works. If it can't read them, everything runs.

### A red `main`

The heavy suites first run on `main`, so a PR can merge green and still break `main`. **Fix a red `main`, or revert the PR that broke it, before you merge anything else.** Each merge after it hides which commit broke it, and a release needs a green `main` run on the tagged commit (see [Releases](#releases)).

A new commit on a PR cancels that PR's obsolete Checks run. Every push to `main` finishes its run: the heavy suites run only there, so each merged commit gets its own result, and a later push doesn't cancel it.

## What each change runs

The `Which checks run` job (`changes`) decides two things. Its `heavy` output picks the light set or the full set, from the event and the labels (see above); the heavy jobs check only that output. And it lists the files that a PR changes, or that a push to `main` changes since the commit before it, with [`dorny/paths-filter`](https://github.com/dorny/paths-filter) (pinned to a commit). Its filters in `checks.yml` sort them into three parts, and each job runs only for its part:

| Part      | Jobs                                                                                                   | Changed by                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| App       | Check, Browser (Linux shards), Unit tests (Windows), Package, and the macOS and Windows browser suites | any file that is not documentation, the website or the extension; also the extension (its unit tests run in `npm test`) |
| Website   | Website (the site build with its docs check, PRs only; `site.yml` builds `main`)                       | `site/`                                                                                                                 |
| Extension | Browser extension                                                                                      | `extensions/`                                                                                                           |

Documentation runs nothing: `docs/`, `.github/ISSUE_TEMPLATE/`, license files (`LICENSE`, `COPYING`, `NOTICE`, with or without an extension), and Markdown files, except under `tests/`, `src/`, `lib/`, `components/`, `scripts/`, `resources/` and `extensions/` (there Markdown can be test data, as in `tests/fixtures/conflicts`). A docs-only PR or push shows every job as skipped, and its Checks run still counts as passed, also for the release guard.

Every part runs when a change touches `package.json`, `package-lock.json`, `tsconfig.json` or `.github/workflows/checks.yml`, when the PR has the `native-ci` label, for a manual run, or when the files can't be listed. On a PR, that is still the light set unless the PR has `full-ci`. The `app` filter is every path except the documentation and website ones, so a new kind of file runs the app's checks without a change here.

`main` has no required status checks (the `protect-main` ruleset requires a pull request, and blocks deletion and force pushes), so a skipped job does not block a merge. If a job becomes required, a skipped job counts as passed.

CI runs these suites, so you don't need to run them locally. These runs take over the machine. If you choose to run them on your own Mac or Windows machine:

```sh
npm run test:native-local -- --list --shard 1/4   # the suites of Browser (macos-latest 1/4)
npm run test:native-local -- --shard 1/4          # run them, natively
```

It uses the CI shards for this platform, opens the test windows no larger than the runner's work area on macOS (1024x677, `GNOSIS_TEST_WORK_AREA`), keeps timing budgets report-only as on CI, and ends with a summary of every suite. The windows take focus. A suite that also fails on an untouched `main` checkout here is a host difference: say so in the PR.

## Smoke coverage

`npm run test:electron-smoke` starts Electron with a temporary profile and the production preload. It checks context isolation, real IPC calls, SQLite worker persistence across reopening, and native navigation events sent through the preload. The IPC handlers are test adapters; this does not launch an installed application or contact GitHub.

`npm run check:startup-bundle` builds the renderer and fails if the entry chunk, or a chunk it imports, contains `@pierre/diffs`, `@pierre/words`, `shiki`, `react-markdown` or `@xyflow`. These load with the screens that use them. It also fails if the review page loads `@xyflow`, and prints the size of each lazy screen. See [Startup](startup.md).

`npm run test:browser-smoke` runs the explainer sandbox tests, review navigation tests, and command palette tests. These cover playback, isolation, mouse navigation, keyboard navigation, and search in Electron. `Check` on macOS and Windows runs it, and on macOS also the native swipe navigation case, only on a PR whose run doesn't also run the macOS and Windows browser suites. Those suites include both.

The `Check (ubuntu-latest)`, `Check (macos-latest)`, and `Check (windows-latest)` names stay stable. Only `Check (ubuntu-latest)` reports on a PR without `full-ci`: `Check (macos-latest)`, `Check (windows-latest)` and every `Package (...)` job don't appear there at all, so don't make them required checks. Separate `Package (...)` jobs report installer-build failures without waiting for the browser suites.

## Browser shards

In the full set, six `Browser (shard n/6)` jobs on Linux run the full explainer, workbench and D2 browser suites in parallel. Run one after another, the suites take about 30 minutes. A shard takes about a sixth of that, and a failed shard can rerun alone.

`scripts/run-browser-suites.mjs` reads the suite list from the `test:explainer`, `test:workbench` and `test:diagrams` scripts in `package.json`, so a new suite needs no other change. It balances shards by the measured durations in `scripts/browser-suite-durations.json`. A suite without a measurement gets the median duration. Each shard runs all of its suites after a failure and lists every failed suite at the end.

The macOS and Windows jobs balance with their own measurements, `scripts/browser-suite-durations-macos.json` and `scripts/browser-suite-durations-windows.json` (`--weights`). A suite's share of the time differs a lot between the platforms. These files were seeded with the median of each suite's `✔ name (Ns)` lines in the native job logs of five `main` runs on 2026-11-23 and 2026-11-24.

`Check (ubuntu-latest)` runs `--verify` for the Linux, macOS and Windows shards, which fails if a suite is missing from the shards or appears in more than one. Each Linux and native shard uploads its measured durations as an artifact (`browser-suite-durations-<n>`, `browser-suite-durations-<platform>-<n>`). Copy them into the matching file when shards drift out of balance. If you change the number of native shards, change `NATIVE_SHARDS` in `scripts/run-browser-suites.mjs` too; `tests/unit-shards.test.ts` checks that they match.

## Windows unit tests

In the full set, `npm test` on Windows runs in two `Unit tests (windows-latest n/2)` jobs instead of in `Check (windows-latest)`. Spawning git is several times slower there, and the conflict-resolution tests, which run twice (full history and shallow), took about 16 minutes in one file. `scripts/run-unit-tests.mjs --shard i/n` gives each job a share of the files. A file that takes `test` from `tests/support/test-part.ts` runs in every job, in a separate `tsx --test` process that alone gets `GNOSIS_TEST_PART`, and each job runs every n-th of its tests. Every other file runs in a process without that variable, so it always runs in full. In a split file, `test.only`, `it`, `describe` and `suite` throw: they would register outside the part count. Use it for any other unit test file that grows that long.

```sh
node scripts/run-browser-suites.mjs --list --shard 2/6    # suites in one shard, with weights
npm run test:browser:docker -- node scripts/run-browser-suites.mjs --shard 2/6
```

## Performance tests

Performance tests run locally only. CI does not enforce timing budgets. Shared runners are too noisy for them: the checks kept failing on runner load, not on regressions.

When `CI` is set (GitHub Actions sets `CI=true`), every browser suite and unit test still runs, with all its functional assertions. Only the timing budgets change: they go through `assertPerf` and `withinPerf` in `tests/perf-budget.ts`, which log `[perf] <name>: <value> (budget <budget>)` and do not fail. On GitHub Actions, a value over its budget also shows as a warning annotation. A measurement that is not a number fails in every mode.

Some checks that use time stay enforced on CI, because they check behaviour, not speed:

- Scheduling (`--syntax-scope`): the file in view, and the file the reader jumps to, wait less than 400 ms for the syntax worker, where waiting behind prefetch takes seconds; and parsing runs in the worker, not on the page.
- Heap growth after a forced garbage collection (`--renderer-heap`): that is about leaks, not load.
- Instant views (`--instant-views`): a prepared PR or the saved queue shows well before the fixture's slow network or slow start would answer.
- Timeouts with wide margins: an interactive read stops waiting for a 1 s fetch (`local-clone`), and a status read waits for a stuck preload for about 250 ms (`pr-status`). Quit flushing (`quit-flush`) uses mocked timers.

The timed browser suites run in the full set only. After you change rendering, scrolling, sync, diff or queue code, add the `full-ci` label and put the `[perf]` lines from the PR's CI job logs in the PR description. Without `full-ci`, take them from `main`'s run after the merge, and add them to the PR as a comment. CI logs every budget but doesn't enforce them. `npm run test:perf` enforces them locally and takes over the machine while it runs, so run it only when you choose to, for example before a release.

```sh
npm run test:perf                  # unit timing tests on this machine, then the timed browser suites in Docker
npm run test:perf -- --unit        # only the unit timing tests
npm run test:perf -- --browser     # only the timed browser suites, in Docker
GNOSIS_PERF_STRICT=1 npm run test:perf
npm run test:browser:docker -- --diff-gaps            # one timed suite in Docker, budgets enforced
CI=true npm run test:browser:docker -- --diff-gaps    # the same, report-only, as on CI
```

`test:perf` finds its tests from the files that use `tests/perf-budget.ts` (an import, a re-export, or a local helper that does):

- The unit tests in `npm test` that use it, such as main-process blocking during sync and discovery (`main-sync-blocking`) and regrouping 4,000 PRs (`group-subjects`). They run on the host, one file at a time.
- The CI browser suites that use it: `npm run test:perf:browser` runs them, and `node scripts/run-browser-suites.mjs --list --perf` lists them. They include `--interaction-perf`, `--comment-typing`, `--diff-gaps`, `--syntax-scope` and `--breadcrumb-nav`. On a dev machine they run in Docker, through `npm run test:browser:docker`. Set `GNOSIS_BROWSER_ON_HOST=1` to run them natively; they open windows. The budgets were calibrated in Docker.

| Variable                   | Effect                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GNOSIS_PERF`              | `1` enforces timing assertions, also with `CI` set. `0` makes them report-only. Without it, they are enforced unless `CI` is set. `test:perf` sets `1`. |
| `GNOSIS_PERF_STRICT`       | `1` enforces the budgets as written, with no scale factor.                                                                                              |
| `GNOSIS_PERF_BUDGET_SCALE` | The scale factor for budgets when not strict: a number above 0. The default is 1.6, which leaves room for a busy laptop or for Docker on a Mac.         |

`CI=0` and `CI=false` count as not set. The Docker container does not set `CI`, so budgets are enforced there unless you pass `CI` or `GNOSIS_PERF=0`. `npm run test:browser:docker` passes these variables, `CI`, and the suites' own tuning variables (`GNOSIS_INTERACTION_CPU_SLOWDOWN`, `GNOSIS_TYPING_CPU_SLOWDOWN`, `GNOSIS_LONG_TASK_BUDGET`, `GNOSIS_INTERACTION_ONLY`, `GNOSIS_INTERACTION_PROFILE`) into the container.

## Downloadable builds

Every full-set run that changes the app builds with `npm run make` and uploads `gnosis-unsigned-<OS>-<architecture>-<commit>` artifacts for seven days. A PR builds them only with `full-ci`. Artifacts contain the platform's normal distributables: macOS ZIP/DMG, Windows Squirrel installer files, or Linux DEB/RPM. Linux packaging uses Ubuntu 24.04, matching the release workflow's RPM requirement.

These preview builds are unsigned and do not use signing, notarization, publishing, or GitHub OAuth secrets. OS security prompts can differ from released builds; GitHub's device login remains available. The workflow does not publish a release or update the Homebrew tap. Signing and publishing stay in the Release workflow.

## Releases

A pushed tag starts the Release workflow. It releases only a commit whose Checks run on `main` (a push run, which always has the full set) passed. Its `Free macOS runners` job then cancels the Checks runs still in flight, so the release's macOS build gets a runner. It never cancels the tagged commit's run, which has already passed. It warns for each `main` run it cancels: that is a later commit's only full run, so re-run it after the release. `vX.Y.Z` publishes a stable release and `vX.Y.Z-beta.N` publishes a GitHub prerelease for the Pre-release update channel. See [Releasing](releasing.md).

## Local checks

```sh
npx tsc --noEmit
npm test
npm run check:startup-bundle
npm run test:electron-smoke
npm run test:browser-smoke
```

For full browser coverage, run `npm run test:explainer`, `npm run test:workbench`, and `npm run test:diagrams`. For timing and memory budgets, run `npm run test:perf` (see [Performance tests](#performance-tests)). On headless Linux, prefix each Electron test command with `xvfb-run -a` after configuring the Electron sandbox, as the workflow does.
