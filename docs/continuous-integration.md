# Continuous integration

Pull requests run a light set of checks. The heavy suites run on every push to `main`, after the merge, and every night, and a release ships only a commit whose `main` run passed. A PR can opt into the heavy suites with a label.

| Check                                                 | Pull request (light set) | `main`, nightly, manual run, or PR with `full-ci` (full set) |
| ----------------------------------------------------- | ------------------------ | --------------------------------------------------- |
| `Check (ubuntu-latest)`: lint and TypeScript         | Yes                      | Yes                                                 |
| Linux unit tests, `Unit tests (ubuntu-latest n/2)`    | Yes                      | Yes                                                 |
| Startup bundle, shard verification, Electron smoke    | Linux                    | Linux; Electron smoke on all platforms (on a PR, macOS's runs in `Package (macos-latest)`) |
| `Package`: unsigned app and installers, all platforms | No                       | Yes                                                 |
| Website, Browser extension                            | When they change         | When they change (Website on PRs only)              |
| `Share Worker`: share/worker typecheck and tests      | When it or the reader changes | Every push to `main` that changes the app      |
| Linux browser suites, `Browser (shard n/8)`           | No                       | Yes, every suite                                    |
| Windows unit tests, `Unit tests (windows-latest n/2)` | No                       | Yes                                                 |
| `Check` on Windows                                    | No                       | Yes                                                 |
| `Check` on macOS                                      | No                       | `main`, nightly and manual runs only; not on a PR with `full-ci` |
| macOS and Windows browser suites                      | Only with `native-ci`    | Yes. PR: the OS-sensitive suites, 2 / 3 shards. Otherwise every suite, 4 / 5 shards |

The table is for a change to the app; see [What each change runs](#what-each-change-runs) for changes that touch only docs, the website or the browser extension. You can start the full set on any branch by hand (Actions, Checks, Run workflow); a manual run also runs every browser suite on macOS and Windows. To iterate on one failing suite, run only that suite: see [Run one suite](#run-one-suite).

### macOS runners

macOS runners are the scarce ones. The account runs at most 5 macOS jobs at once, and in 14 runs before 2026-12-09 a macOS job waited 155 s for a runner on average and up to 10 minutes (Linux 17 s, Windows 5 s); some were cancelled after about 15 minutes without one. So on a pull request, also with `full-ci`, macOS runs only what is likely to differ there: the OS-sensitive browser suites (`Browser (macos-latest n/2, OS-sensitive)`) and `Package (macos-latest)`. `Check (macos-latest)` (unit tests on macOS) runs on a push to `main`, the nightly run and a manual run; on a PR, `Package (macos-latest)` runs the macOS Electron smoke after its build instead. Linux and Windows run on a PR what they ran before. On `main`, the macOS browser suites run in 3 shards at once (`max-parallel: 3` on `native-browser-macos`). They were 4 shards run 2 at a time: two rounds of about 22 minutes, which made them the longest path of 202 of the 227 full runs in December 2026. They are a job of their own, apart from `native-browser-windows` with the same steps, because `max-parallel` limits a whole matrix, not one OS. `Package` waits for `Check`, so a push to `main` holds the 3 shards and one of `Check (macos-latest)` (about 9 minutes) or `Package (macos-latest)` (about 4), never both: 4 macOS runners at most, one left for other runs. Check and Package together end long before the shards (about 30 minutes), so the run takes no longer. A `full-ci` PR holds at most 3.

### Labels

- **`full-ci`** runs the full set on the PR. Linux runs every browser suite, as on `main`; macOS and Windows run only the OS-sensitive suites ([Browser suites per platform](#browser-suites-per-platform)), and macOS runs no `Check` ([macOS runners](#macos-runners)). Add it to a PR that changes platform code, packaging, the browser suites or CI itself, or when you want the heavy results before the merge.
- **`native-ci`** adds only the macOS and Windows browser suites (the OS-sensitive ones) to the light set, and runs every part, also for a docs-only PR. It is kept for older PRs and scripts; prefer `full-ci`.

Adding or removing either label on an open PR starts a new run that replaces the one in progress. Any other label, and any label change on a closed PR, starts a run in which every job skips; it does not cancel the run in progress. The `changes` job reads the labels when it runs, so re-running all jobs after a label change also works. If it can't read them, everything runs.

### A red `main`

The heavy suites first run on `main`, so a PR can merge green and still break `main`. **Fix a red `main`, or revert the PR that broke it, before you merge anything else.** Each merge after it hides which commit broke it, and a release needs a green `main` run on the tagged commit (see [Releases](#releases)).

A new commit on a PR cancels that PR's obsolete Checks run. Every push to `main` finishes its run: the heavy suites run only there, so each merged commit gets its own result, and a later push doesn't cancel it.

## What each change runs

The `Which checks run` job (`changes`) decides two things. Its `heavy` output picks the light set or the full set, from the event and the labels (see above); the heavy jobs check only that output. And it lists the files that a PR changes, or that a push to `main` changes since the commit before it, with [`dorny/paths-filter`](https://github.com/dorny/paths-filter) (pinned to a commit). Its filters in `checks.yml` sort them into four parts, and each job runs only for its part:

| Part      | Jobs                                                                                                   | Changed by                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| App       | Check, Unit tests (Linux, Windows), Browser (Linux shards), Package, and the macOS and Windows browser suites | any file that is not documentation, the website or the extension; also the extension (its unit tests run in `npm test`) |
| Website   | Website (the site build with its docs check, PRs only; `site.yml` builds `main`)                       | `site/`                                                                                                                 |
| Extension | Browser extension                                                                                      | `extensions/`                                                                                                           |
| Worker    | Share Worker (every push to `main` that changes the app too: its content page inlines the reader)      | `share/`, and the reader's files its content page inlines (`vite.reader.config.ts`, `src/explanation-reader.*`, …)       |

Documentation runs nothing: `docs/`, `.github/ISSUE_TEMPLATE/`, license files (`LICENSE`, `COPYING`, `NOTICE`, with or without an extension), and Markdown files, except under `tests/`, `src/`, `lib/`, `components/`, `scripts/`, `resources/` and `extensions/` (there Markdown can be test data, as in `tests/fixtures/conflicts`). A docs-only PR or push shows every job as skipped, and its Checks run still counts as passed, also for the release guard.

Every part runs when a change touches `package.json`, `package-lock.json`, `tsconfig.json` or `.github/workflows/checks.yml`, when the PR has the `native-ci` label, for a manual or nightly run, or when the files can't be listed. The nightly run runs only when `main`'s head lacks a full run (see [Browser suites per platform](#browser-suites-per-platform)). On a PR, that is still the light set unless the PR has `full-ci`. The `app` filter is every path except the documentation and website ones, so a new kind of file runs the app's checks without a change here.

`main` has no required status checks (the `protect-main` ruleset requires a pull request, and blocks deletion and force pushes), so a skipped job does not block a merge. If a job becomes required, a skipped job counts as passed.

CI runs these suites, so you don't need to run them locally. These runs take over the machine. If you choose to run them on your own Mac or Windows machine:

```sh
npm run test:native-local -- --list --shard 1/3   # the suites of Browser (macos-latest 1/3)
npm run test:native-local -- --shard 1/4          # run them, natively
npm run test:native-local -- --os-sensitive --shard 1/2   # a PR's Browser (macos-latest 1/2, OS-sensitive)
```

It uses the CI shards for this platform, opens the test windows no larger than the runner's work area on macOS (1024x677, `GNOSIS_TEST_WORK_AREA`), keeps timing budgets report-only as on CI, and ends with a summary of every suite. The windows take focus. A suite that also fails on an untouched `main` checkout here is a host difference: say so in the PR.

## Smoke coverage

`npm run test:electron-smoke` starts Electron with a temporary profile and the production preload. It checks context isolation, real IPC calls, SQLite worker persistence across reopening, and native navigation events sent through the preload. The IPC handlers are test adapters; this does not launch an installed application or contact GitHub.

`npm run check:startup-bundle` builds the renderer and fails if the entry chunk, or a chunk it imports, contains `@pierre/diffs`, `@pierre/words`, `shiki`, `react-markdown` or `@xyflow`. These load with the screens that use them. It also fails if the review page loads `@xyflow`, and prints the size of each lazy screen. See [Startup](startup.md).

`npm run test:browser-smoke` runs the explainer sandbox tests, review navigation tests, and command palette tests. These cover playback, isolation, mouse navigation, keyboard navigation, and search in Electron. `Check (windows-latest)` runs it only on a PR whose run doesn't also run the macOS and Windows browser suites. Those suites include it, and on macOS the native swipe navigation case. `Check (macos-latest)` doesn't run on a PR.

The `Check (ubuntu-latest)`, `Check (macos-latest)`, and `Check (windows-latest)` names stay stable. Only `Check (ubuntu-latest)` reports on a PR without `full-ci`: `Check (macos-latest)`, `Check (windows-latest)` and every `Package (...)` job don't appear there at all, and `Check (macos-latest)` doesn't appear on any PR, so don't make them required checks. Separate `Package (...)` jobs report installer-build failures without waiting for the browser suites.

## Browser shards

In the full set, eight `Browser (shard n/8)` jobs on Linux run the full explainer, workbench and D2 browser suites in parallel (`LINUX_SHARDS`). Run one after another, the suites take about 70 minutes on a Linux runner. A shard takes about 9 minutes, and a failed shard can rerun alone. Setup takes under a minute a job, so another shard costs little.

`scripts/run-browser-suites.mjs` reads the suite list from the `test:explainer`, `test:workbench` and `test:diagrams` scripts in `package.json`, so a new suite needs no other change. It balances shards by the measured durations in `scripts/browser-suite-durations.json`. A suite without a measurement gets the median duration. Each shard runs all of its suites after a failure and lists every failed suite at the end. A suite is stopped only when it hangs, and a failed suite runs once more to tell a flake from a failure ([Hangs and flaky suites](#hangs-and-flaky-suites)).

The macOS and Windows jobs balance with their own measurements, `scripts/browser-suite-durations-macos.json` and `scripts/browser-suite-durations-windows.json` (`--weights`). A suite's share of the time differs a lot between the platforms. All three files hold the median of each suite's measured duration in the `browser-suite-durations-*` artifacts of the passing `main` push runs from 2026-12-14 to 2026-12-25 (up to 12 runs a suite on each platform; suites added since keep their earlier number). The December 2 numbers had drifted: `since-review` took 258 s on Linux against 75 s on file, and `explanation-export` 136 s against 30 s, so the shards that held them ran longest.

`Check (ubuntu-latest)` runs `--verify` for the Linux, macOS and Windows shards, which fails if a suite is missing from the shards or appears in more than one. Each Linux and native shard uploads its measured durations as an artifact (`browser-suite-durations-<n>`, `browser-suite-durations-<platform>-<n>`). When shards drift out of balance, update the matching file from them. Take the macOS and Windows numbers only from runs that ran every suite (`main`, manual or nightly runs): a PR's native jobs run only the OS-sensitive suites. Merge the new numbers into the file rather than replacing it, so every suite keeps a measurement (`tests/unit-shards.test.ts` fails for an unmeasured one). If you change the number of shards, change `LINUX_SHARDS`, `NATIVE_SHARDS` or `NATIVE_PR_SHARDS` in `scripts/run-browser-suites.mjs` too; `tests/unit-shards.test.ts` checks that they match.

### Browser suites per platform

On a pull request (`full-ci` or `native-ci`), the macOS and Windows browser jobs run only the OS-sensitive suites, `--os-sensitive`: 44 of the 122, about 42 minutes on macOS, in 2 macOS and 3 Windows shards (`NATIVE_PR_SHARDS`). Linux still runs every suite, so `full-ci` gives a full Linux run. A push to `main`, a manual run and the nightly run run every suite on every platform. The nightly run (06:17 UTC, the quietest hour in the run history) is not an every-night re-run. It fills in only when `main`'s head lacks a full run: a docs-only push skips the heavy jobs, for example. It runs nothing when a push or nightly run on the head passed every browser shard on Linux, macOS and Windows, or is still queued or running (`scripts/full-checks-run.mjs`). If it can't read the runs, it runs. The macOS runners are the bottleneck: the account runs at most 5 macOS jobs at once, so the shorter PR jobs leave runners free for `main` and other PRs.

`scripts/browser-suite-platforms.mjs` classifies every suite. `OS_SENSITIVE_SUITES` names each OS-sensitive suite with a one-line reason; `OS_AGNOSTIC_SUITES` lists the rest. A new suite must go in one of them, or `tests/browser-suite-registration.test.ts` fails; until then it runs on every platform. The renderer always sees the fixture's platform, `darwin`, and main is mocked, so the app's own platform branches run the same everywhere. A suite is OS-sensitive when it depends on what the host changes: the window size the screen allows (the macOS and Windows runners clamp a 1280px window to about 1024px), font metrics, scrollbars, window focus, native input (modifier keys, mouse buttons, wheel and swipe), child processes or workers, or when it failed on one platform only in recent runs. When a suite fails on `main` on macOS or Windows only, move it to `OS_SENSITIVE_SUITES`.

```sh
node scripts/run-browser-suites.mjs --list --os-sensitive --shard 1/2 --weights scripts/browser-suite-durations-macos.json
```

### Screenshots

The browser suites take screenshots only when asked. CI keeps no screenshot artifacts, so a CI run takes none. `screenshotsEnabled()` in `tests/workbench-ready.ts` is the switch. It is on when `GNOSIS_SCREENSHOTS=1` or `GNOSIS_SCREENSHOT_DIR` is set, and off otherwise. When it is off, a suite's `capture` helper still does the waits that come before the capture (and `settleStill`, the stillness wait of `captureStill`), then returns without capturing or writing a PNG. A capture is never an assertion and never the only wait: a step after it waits for the state it reads.

```sh
GNOSIS_SCREENSHOTS=1 node scripts/test-workbench.mjs --review-evidence   # writes .impeccable/review/review-evidence/
GNOSIS_SCREENSHOT_DIR=/tmp/shots node scripts/test-workbench.mjs         # suites that use the folder write there
```

Each suite writes to its own place: `.impeccable/review/<suite>/`, the system temp folder, or `GNOSIS_SCREENSHOT_DIR` for the few that read it. Docker keeps no files, so take screenshots on the host. The review modes that print PNGs to the log (`GNOSIS_CONFLICT_SHOTS`, `GNOSIS_NAV_SHOTS`, `GNOSIS_CHAT_SHOTS` and the like) keep their own switches. The conflict gallery (`test:conflict-gallery`, local only) always takes its screenshots: they are its output. The docs screenshots (`scripts/capture-docs-screenshots.mjs`) use their own capture code and set `GNOSIS_SCREENSHOTS=1`.

## Run one suite

The Suite workflow (`.github/workflows/suite.yml`) runs one browser suite on any branch or commit, on demand, with the setup of the browser jobs in Checks. Use it to iterate on a failing suite: it needs no `full-ci` label and takes minutes, not a full run.

```sh
gh workflow run suite.yml -f ref=<branch or SHA> -f suite=<suite> -f os=<ubuntu|windows|macos|all>
gh workflow run suite.yml -f ref=my-branch -f suite=diff-gaps -f os=windows -f repeat=3
gh run list --workflow suite.yml --limit 3     # find the run, then:
gh run watch <run-id> --exit-status
```

- `suite` is a key from `node scripts/run-browser-suites.mjs --list`: a `scripts/test-workbench.mjs` flag with or without its `--` (`diff-gaps`, `--diff-gaps`), `explainer`, or `default` for the workbench suite without a flag. A name that is not a CI suite fails the `Validate suite` job at once, with the list of suites, before a macOS or Windows runner is taken.
- `os` is `ubuntu` (the default), `windows`, `macos` or `all`. Use `macos` only for a failure seen on macOS: those runners are scarce ([macOS runners](#macos-runners)).
- `repeat` (1 to 5, default 1) runs the suite that many times, each run on its own and without the automatic rerun (`--no-rerun`). The job summary lists each run. Some runs failing is a flake; every run failing is a failure.
- `screenshots` (default `false`) sets `GNOSIS_SCREENSHOTS=1` and `GNOSIS_SCREENSHOT_DIR`, and uploads them also when the suite passes.
- On a failure or a cancel, and whenever screenshots were asked for, the job uploads `suite-<suite>-<OS>-<attempt>`: each run's log, the screenshots, `.impeccable/review/`, and the images and dumps the suite left in the temp folder. Download it with `gh run download <run-id>`.
- It runs the suite as a Checks browser shard does, with three differences: no automatic rerun of a failed suite (`--no-rerun`), a private temp folder (`TMPDIR`, `TEMP` and `TMP` under the runner's temp folder, so the dumps can be collected), and no shard, so no other suite runs before it in the same job.

`gh workflow run suite.yml` uses the workflow file on the default branch; to try a changed `suite.yml` from a branch, add `--ref <branch>`. The `Validate suite` job resolves `ref` to a commit, and every suite job tests that commit, even if the branch moves on. Each dispatch of the same suite (by its key), ref and OS replaces the one in progress; it never cancels a Checks run, and Checks never cancels it. A ref from before the workflow existed fails the `Validate suite` job: update it from `main`.

## Hangs and flaky suites

A browser suite is not stopped because it is slow. A total time limit per suite failed suites that were still working on a slow runner: syntax-scope ran 281–302 s against 300 s. `scripts/run-browser-suites.mjs` stops a suite only when it hangs:

- **No progress for 5 minutes** (`HANG_SECONDS`): no call into a page returned, and the suite printed no step or result line: a test runner's `✔`, `✖`, `▶`, `ok N` or `not ok N` line, or a suite's own `PASS: …` or `<what> passed` line. Other output, such as errors, `[perf]` lines and the page's console, is not progress: a stuck suite can keep printing it. Many suites print nothing until they pass, so `tests/timed-js.ts` touches a progress file (`GNOSIS_SUITE_PROGRESS_FILE`) when a page call returns, at most once a second. On a hang, the runner prints the suite's last 40 output lines and the last page call that returned, then kills the suite's process tree.
- **Each page call gives up after 180 s** with the page's URL, load state and text (`tests/timed-js.ts`). That is shorter than the 5 minutes, so a call that never returns fails the suite first, with the page's state. The longest single call on CI took 117 s (syntax-scope's slowed-down scroll on Windows).
- **A last-resort ceiling:** three times the suite's measured duration, at least 5 minutes and at most 15.5 (`suiteCeilingSeconds`), so one stuck suite cannot use up its job. A suite with no measurement gets the 15.5 minutes. `scripts/test-workbench.mjs` also stops any suite 15 minutes after its process starts, for a run outside the runner. A suite still making progress at that point is stopped as too slow.

A suite that fails or hangs runs once more in the same job, up to 3 times per shard (`MAX_RERUNS`), when the rerun and the suites still to run fit in the job's time. That budget is the job's `timeout-minutes` less 6 minutes of setup. A step cannot read its job's timeout, so `JOB_TIMEOUT_MINUTES` in the runner holds it by platform and shard count: 24 minutes for Linux, and 29 for every macOS and Windows job. `tests/browser-suite-watchdog.test.ts` checks the table against `checks.yml`. `GNOSIS_JOB_BUDGET_SECONDS` overrides it, and outside CI there is no budget. A rerun that might not fit is skipped, so the job still ends with its summary and durations:

- **It passes the second time:** the job passes, and the suite is a flake. The runner prints `::warning title=Flaky suite::<suite> failed then passed: <first failure line>`, which shows on the run's summary page, and adds the suite to a "Flaky browser suites" table in the job summary. Fix every flaky suite at its cause; the rerun only keeps an unrelated PR from going red.
- **It fails again:** the job fails, as before.
- **It reached the ceiling:** it does not run again. It was slow, not flaky, and a second run could use up the job's time.

`--no-rerun` turns reruns off. `npm run test:perf` (`--perf`) never reruns, since a second try could hide a regression.

## Timed waits in tests

`scripts/check-test-timing.mjs` counts the fixed-time waits in `tests/**/*.ts` and `*.tsx`, outside `tests/fixtures`: calls to `sleep(…)` or to a helper whose whole body is a timer promise or a frame wait (also a multi-line `function`; when its delay is fixed, its definition counts too), inline timer promises such as `new Promise((r) => setTimeout(r, n))` or `setTimeout(() => r(x), n)` (also over several lines, and in page code inside a string), `setTimeout` from `node:timers/promises`, animation-frame waits (`new Promise((r) => requestAnimationFrame(r))`, nested `requestAnimationFrame`) and `waitForTimeout(…)`. A wait marked `// timing-ok: <reason>`, on any line it covers or on a comment line above it, does not count. On a helper's definition, the mark allows the helper and all its calls: use it for a fake's simulated latency that no check waits on (`timing-ok: latency`). Use `timing-ok: poll` for the interval of a loop that re-checks a condition, and `timing-ok: measure` for frames a performance measurement counts.

Existing waits are being removed, so `scripts/test-timing-baseline.json` holds each file's count. The check fails when a file has more waits than its count, or when a file without an entry has any. `npm test` runs it (`tests/check-test-timing.test.ts`), so `Check (ubuntu-latest)` enforces it. `npm run check:test-timing` runs it alone.

```sh
npm run check:test-timing                      # the check
node scripts/check-test-timing.mjs --list      # every counted line
node scripts/check-test-timing.mjs --update    # lower the baseline after removing waits; it never raises a count
```

## Unit tests in their own jobs

`npm test` on Linux runs in two `Unit tests (ubuntu-latest n/2)` jobs beside `Check (ubuntu-latest)`, in the light set too: the unit tests were 3 of Check's 4.7 minutes, so a PR now waits for the slower of the two jobs instead of their sum. In the full set, `npm test` on Windows runs in two `Unit tests (windows-latest n/2)` jobs instead of in `Check (windows-latest)`. Spawning git is several times slower there, and the conflict-resolution tests, which run twice (full history and shallow), took about 16 minutes in one file. `scripts/run-unit-tests.mjs --shard i/n` gives each job a share of the files. A file that takes `test` from `tests/support/test-part.ts` runs in every job, in a separate `tsx --test` process that alone gets `GNOSIS_TEST_PART`, and each job runs every n-th of its tests. Every other file runs in a process without that variable, so it always runs in full. In a split file, `test.only`, `it`, `describe` and `suite` throw: they would register outside the part count. Use it for any other unit test file that grows that long.

```sh
node scripts/run-browser-suites.mjs --list --shard 2/8    # suites in one shard, with weights
npm run test:browser:docker -- node scripts/run-browser-suites.mjs --shard 2/8
```

## Performance tests

Performance tests run locally only. CI does not enforce timing budgets. Shared runners are too noisy for them: the checks kept failing on runner load, not on regressions.

When `CI` is set (GitHub Actions sets `CI=true`), every browser suite and unit test still runs, with all its functional assertions. Only the timing budgets change: they go through `assertPerf` and `withinPerf` in `tests/perf-budget.ts`, which log `[perf] <name>: <value> (budget <budget>)` and do not fail. On GitHub Actions, a value over its budget also shows as a warning annotation. A measurement that is not a number fails in every mode.

Some checks that use time stay enforced on CI, because they check behaviour, not speed:

- Scheduling (`--syntax-scope`): the file in view, and the file the reader jumps to, wait less than 400 ms for the syntax worker, where waiting behind prefetch takes seconds; and parsing runs in the worker, not on the page.
- Heap growth after a forced garbage collection (`--renderer-heap`): once every tab closes, the heap returns within a wide margin (60 MB, twice its budget) of where it started. That is about leaks, not load. Its tighter heap budgets (the peak with six tabs open, the heap after the tabs close, and what the idle sweep frees) go through `assertPerf`, because heap MB depends on when V8 collects.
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
- The CI browser suites that use it: `npm run test:perf:browser` runs them, and `node scripts/run-browser-suites.mjs --list --perf` lists them. They include `--interaction-perf`, `--comment-typing`, `--diff-gaps`, `--syntax-scope` and `--breadcrumb-nav`. `--interaction-perf` and `--comment-typing` run their timing loops and traces only where budgets are enforced. On CI they run their structural checks alone: for `--interaction-perf`, layout shift under sync, virtualized lists, listeners, detached DOM and the input-delay probes; for `--comment-typing`, that no key is lost and the field stays in view. On a dev machine they run in Docker, through `npm run test:browser:docker`. Set `GNOSIS_BROWSER_ON_HOST=1` to run them natively; they open windows. The budgets were calibrated in Docker.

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

A pushed tag starts the Release workflow. It releases only a commit whose Checks run on `main` passed: a push run, which always has the full set, or a nightly run that ran every browser shard on Linux, macOS and Windows (`scripts/full-checks-run.mjs release`). Its `Free macOS runners` job then cancels the Checks runs still in flight, so the release's macOS build gets a runner. It never cancels the tagged commit's run, which has already passed. It warns for each `main` push or nightly run it cancels: that is a later commit's only full run, so re-run it after the release. `vX.Y.Z` publishes a stable release and `vX.Y.Z-beta.N` publishes a GitHub prerelease for the Pre-release update channel. See [Releasing](releasing.md).

## Local checks

```sh
npm run typecheck
npm test
npm run check:startup-bundle
npm run test:electron-smoke
npm run test:browser-smoke
```

For full browser coverage, run `npm run test:explainer`, `npm run test:workbench`, and `npm run test:diagrams`. For timing and memory budgets, run `npm run test:perf` (see [Performance tests](#performance-tests)). On headless Linux, prefix each Electron test command with `xvfb-run -a` after configuring the Electron sandbox, as the workflow does.
