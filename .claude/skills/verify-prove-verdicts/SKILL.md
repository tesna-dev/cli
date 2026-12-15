---
name: verify-prove-verdicts
description: Exhaustively check that `tesna prove` calls a test case proven only when its test really failed a check without the change and passed with it, that a case whose reruns disagree is flaky and never proven, that the upload and exit code never read as a pass otherwise, that the summaries count only agreed test cases as agreed, and that a red run never reads as full success. Use after any change to src/prove.ts (parseJUnit, rulesFor, RUNNERS, find, judge, settle, withFailures, isOk, tally, summaryMarkdown), to src/report.ts or src/github.ts, or to proveWith or proveRun in src/cli.ts, when adding a test runner or a JUnit shape, or when a review questions a verdict.
metadata:
  internal: true
---

# Verify prove verdicts

`tesna prove` promises one thing: a test case is **proven** only when its test failed a real check on the base commit and passes on the head commit. If that breaks, Tesna shows proof that nothing showed, uploads it from CI and moves stories forward on it. Three reviews in one week found breaks that the example tests missed. This check runs the real functions over every combination in a stated bound.

## Run it

```sh
node --test test/prove-verdicts.test.ts
```

It takes about 40 seconds on Node 24 and needs no dependencies. `npm test` runs it too. Each failing property prints how many kinds of counterexample it found, and the smallest of each kind first, in plain words:

```
- without the change chromium failed with STEP_TIMEOUT; with it chromium passed -> proven (failed -> passed)
  with e2e; Vitest + e2e
```

Read that as: the test reported `STEP_TIMEOUT` on the base run and passed on the head run, the CLI said `proven` (it parsed the base as `failed`), and it happens with the e2e runner and the Vitest + e2e command.

To confirm that the check can still fail, run the mutation pass (about 3 minutes):

```sh
node .claude/skills/verify-prove-verdicts/mutate.ts
```

It applies 68 scratch breaks to `src/prove.ts`, `src/cli.ts`, `src/report.ts` and `src/github.ts` one at a time, reruns the check, restores the file and prints `CAUGHT` or `MISSED` for each. A break counts as caught when some property gets more counterexamples than at baseline. Three breaks (which cases are rerun, when the upload is resent, the workflow flag) change no verdict, so a break there counts as caught when `test/airtight.test.ts` fails instead (`by` in `mutate.ts`). It exits 1 if any break is missed or any anchor is `STALE`. If you interrupt it, run `git checkout src/` to undo the break it left in place.

## Properties

Each property names the code it covers. The check derives what is right from what each report means (the README and the runners' own docs), never from the code under test.

1. **Never a false proof.** A test case is never `proven` unless at least one of its tests really failed a check without the change, and with the change it passed on some target and failed or errored on none. Harm: a pull request gets proof that its test can fail when nothing showed it. Covers `parseJUnit`, `rulesFor`, `RUNNERS`, `find`, `judge`, `withFailures`. An `<error>` is a failed check only for a command no known runner owns. For Playwright and pytest a failure that is a crash (a thrown error, hook or fixture failure, an import that did not load, an exception that is not an assertion) is not a failed check either, and a failed assertion still is. The check takes Playwright 1.58.2 and 1.66.0 and pytest 9.2.0 output from `test/fixtures/runners/`, which are real reports.
2. **Never a hidden proof.** When both hold, the test case is `proven`, guard or not. Harm: a real proof shows as a problem and CI blocks a good pull request. Same code.
3. **OK means it passed with the change.** `isOk` is true only when the test ran and passed with the change, with no failure or error on any target. Harm: a pull request whose test fails, errors or never ran passes CI. Covers `judge`, `isOk`.
4. **A guard that passes is OK.** Harm: a guard counted as a problem blocks a pull request that broke nothing. Covers `judge`.
5. **No key, no proof.** A test case without a test key is never proven or OK. Covers `judge`.
6. **isOk is exactly proven or guard.** Covers `isOk`.
7. **The upload and the exit code.** `proveRun` (what `tesna prove` and `tesna demo` both run) uploads a `passed` status only for a proven or guard verdict, sends the verdict as `proof`, and `tesna prove` exits 0 only when every test case of the story is proven or a guard (README: "a test case with no test counts as not proven"). Harm: Tesna records a pass, or CI goes green, for a test case that proved nothing. Covers `proveRun` in `src/cli.ts`, run end to end through `run(["prove", ...])` against a local fake Tesna and a throwaway git repo. Assumed test cases (`assumed: true` from the server) change none of it: the same exit code, the same upload (every test case that ran is sent, with the same status and proof), and `assumed` is carried to the verdict in `--json`.
8. **Agreed means agreed, and red reads as red.** For every list of up to 3 test cases, each of the 7 verdicts assumed or not (2,954 lists, two stories), the terminal report, the comment (`summaryMarkdown`) and the commit status (`statusDescription`) count as agreed only the test cases that are not assumed. Each says how many are assumed and that nobody has agreed them, and the terminal and comment name `tesna agree` for each story that has one, each command in its own code span. The numbers each summary states add up to the number of test cases (agreed total, guards and assumed). Problems are named over every test case, agreed or assumed: the terminal and the status name each one that is not proven or a guard, and so does the comment when anything is assumed, so the red reason is in all three. A red run never reads as a success: the status never says "failed before, pass after", the terminal never says "failed before your change, pass with it" when anything is assumed, and the terminal always has its `Next:` advice. A green run still says "failed before, pass after" in the status. No summary says "0 of 0" while test cases are assumed, and "No agreed tests yet" appears only when no test case is agreed, guards included. Without an assumed test case no summary mentions "assumed", so an older server reads as before. Every assumed row is marked and no other row is. Harm: a pull request reads "2 of 2 agreed tests proven" when a person agreed one, or a red check reads as full success. Covers `tally`, `assumedNote`, `renderReport`, `summaryMarkdown`, `statusDescription`.
9. **Assumed does not change the verdict.** For every pair of base and head outcomes, as a guard and not, with a test key and without, `judge` gives an assumed test case the verdict, before and after of an agreed one, and keeps `assumed` on the verdict. Covers `judge`.
10. **Runs that disagree are flaky.** For every outcome pair of the first run and every set of 2 reruns per side (5 outcomes each, 625 combinations of reruns, for every first pair), `settle` keeps a proven case as proven only when every run on each side equals the first, and otherwise makes it `flaky`, which is never OK and whose head outcome never reads `passed` when a head run failed. Verdicts other than proven are never changed. `tesna prove` end to end runs the same 625 reruns through a fake server that accepts `proof: flaky` and one that refuses it with a 400, and in both the upload never carries a `passed` status for a flaky case and its exit code is 1. Harm: a test that fails or passes by luck is uploaded as proof. Covers `settle`, `proveRun` in `src/cli.ts`.

## Bounds

- Properties 1 to 4 cover every pair of base and head reports for one test case. Each run holds 0, 1 or 2 targets (`chromium`, `webkit`), and each target reports one of: passed, skipped, failed an assertion, threw an error, errored because the app did not answer, failed with `<failure type="FAILURE">` saying the connection was refused (Chromium's text, and WebKit's on Linux and on Windows), errored with WebKit's Linux or Windows text, and for e2e every code in `E2E_VERDICTS`, `E2E_BLOCKED` and `APP_UNREACHABLE`. Every pair is checked as a guard and not, with a generated key (`tes-1.pay`, matched anywhere in the name) and a hand-set key (`login`, matched by exact name), under the 10 runner commands in `RUNNERS` in the test file. That is 3,235,240 verdicts for each of the first 10 runners, plus one more command that no known runner owns (`make test`, where an `<error>` is a failed check).
- Each report also holds tests that must never match: `tes-1.pay-twice`, `tes-1.pay.declined` and `login page renders`. They fail on the base and pass on the head, so a wrong match shows as a false proof.
- Property 7 covers every pair of base and head outcomes (passed, failed, errored, skipped, missing) as a guard and not: 50 test cases in one `prove` run, the same 50 all assumed, plus small stories for the exit code, among them mixes of agreed and assumed test cases.
- Property 10 covers 5 x 5 outcome pairs, 625 sets of reruns each, as a guard and not. Property 8 covers every list of 1 to 3 test cases with 14 choices each (7 verdicts, assumed or not): 2,954 lists, the red ones (a problem verdict, agreed or assumed) among them. Property 9 covers 5 base outcomes, 5 head outcomes, guard or not, keyed or not: 100 pairs.

## Not covered

- The real runners. The check feeds `parseJUnit` XML that each runner is known to write: for Playwright 1.58.2 and 1.66.0 and pytest 9.2.0 it is real output kept in `test/fixtures/runners/`; for the others it is written by hand. It does not run Vitest, Jest, Mocha, e2e or Playwright against a browser, or pytest-xdist. The rule for Playwright 1.58 (every failure is `type="FAILURE"`, a crash is told from an expect failure by the error line) rests on 3 real fixtures. When a runner changes how it writes JUnit, add the new shape to `REPORTS`.
- Whether a rerun really ran. The check feeds `settle` the rerun reports; `test/airtight.test.ts` covers which files are rerun and `rerunFiles`.
- Three or more targets on one run, and more than one test case with the same key in one story.
- The fallback in `find` that matches a test named exactly the test case's title when no test carries the key.
- Upper-case keys, keys in a `describe` name only, and `classname`-only matches.
- Checkouts, overlays, `runTests` reading the report, `.e2e/junit.xml`, and `tamper` flags, including the workflow flag.
- The exit code for every mix of verdicts. Eight stories cover it: all pairs, all OK, proven plus no key, no key alone, all pairs assumed, all assumed and OK, one agreed and proven plus one assumed and failing, and one agreed and proven plus one assumed without a key.
- The wording of the summaries beyond the numbers and the phrases named in property 8, the `assumed`, `proven` and `total` outputs of the action (`test/cli.test.ts` covers them), and summaries of more than 3 test cases.

## When the check fails

Decide whether the code broke the promise or the check describes it wrongly.

- **A real bug.** The counterexample is a report a runner really writes, and the verdict breaks the promise in the README. Fix `src/prove.ts` or `src/cli.ts`. Never weaken the property or remove the report shape to make it pass.
- **A check that describes the code wrongly.** The XML in `REPORTS` is not what the runner writes, or the ground truth (`checked`, `errorIsCheck`, `e2e`, `E2E_VERDICTS`, `E2E_BLOCKED`) contradicts the README or the runner's docs. Fix the test file and cite the source in the pull request: the runner's reporter source or docs, or the README line.
- **An intended change to the promise.** Change the README first, then the property, and say so in the pull request.

When you add a runner to `RUNNERS` in `src/prove.ts`, add its command to `RUNNERS` in the test file with `errorIsCheck` (does its `<error>` mean a failed check?) and `e2e` (does it write e2e's codes?). Add any new JUnit shape it writes to `REPORTS`. Then run the mutation pass and add a break for the new branch.

## Coverage record

| File | Functions | Checked by |
| --- | --- | --- |
| `src/prove.ts` | `parseJUnit`, `UNREACHABLE`, `REFUSED`, `Rules`, `rulesFor`, `RUNNERS` (`errorIsNoRun`, `noVerdict`, `crashed`), `runnersIn`, `find`, `keysIn`, `judge`, `withFailures`, `isOk` | properties 1 to 6 |
| `src/cli.ts` | `proveRun`: `reportable`, `ok`, the ingest `status` and `proof`, the flaky fallback, the exit code; `proveWith`: `assumed` carried from the server | property 7 |
| `src/prove.ts` | `tally`, `assumedNote`, `summaryMarkdown` | properties 8 and 9 |
| `src/prove.ts` | `settle`, `runCounts`, `RERUNS` | property 10 |
| `src/report.ts`, `src/github.ts` | `renderReport`, `statusDescription` | property 8 |

Last confirmed on branch `proven-airtight` (0.8.1), on top of `skill-and-listings` `25dcb17`: every property holds and the mutation pass catches all 68 breaks. The full pass (about an hour) ran on the commit before the last test change and caught 63; the 5 it missed were fixed in the check (a `make test` runner and a `vitest run && cypress run` command, a pinned `RERUNS`, the `by` runs) and each was rerun alone and is caught.

At `8454263` the check found three breaks. That commit fixes them, and every property holds there:

- For a `<failure>`, only the browser's or Node's own error code or a failed `page.goto` counts as an app that did not answer (`REFUSED` in `src/prove.ts`). An assertion that mentions a refused connection is a real failed check.
- A base `<failure>` whose text says the connection was refused counted as a failed check, because `parseJUnit` tested `UNREACHABLE` only on `<error>`. Playwright 1.58 and older write every failed test as `<failure type="FAILURE">`.
- e2e's `STEP_TIMEOUT` and `APP_NOT_OPEN` were missing from the e2e `noVerdict` list. e2e's docs list both under "Blocked on" (`docs/reference/agent.mdx`: automation and test setup), meaning it reached no verdict about the product. A review asked whether a step that times out waiting for behaviour the change adds should count as a failed check. It stays "couldn't run", following e2e's own table; an exact check that times out reports `LOCATOR_NOT_FOUND` or `ACTION_FAILED`, which do count.
- A second review found that WebKit words a refused connection differently per platform: `Could not connect to the server` on macOS (run here), `Could not connect: Connection refused` on Linux and `Couldn't connect to server` on Windows (both taken from memory of Playwright's own navigation tests, not run). The Linux and Windows texts fell through and read as a failed check. `REFUSED` now takes any `page.goto: Could not connect` or `Couldn't connect`, and `UNREACHABLE` takes `Couldn't connect to server`.
- Known limit, kept on purpose: a `<failure>` whose text holds `ECONNREFUSED` counts as "couldn't run" even when it is an assertion, for example a test that expects a friendly message and receives the raw `connect ECONNREFUSED` text. The verdict is `no_baseline`, never a false proof. Telling the two apart needs each runner's assertion format, and the wrong guess there would be a false proof for an API test whose app was not started on the base.
- A story with one proven test case and one test case without a test key exited 0, because `proveWith` (now `proveRun`) left `not_automated` out of `ok`.

At `382df67` a failing assumed test case gave a red check whose status, comment headline and terminal read as full success (`2 of 2 agreed tests proven: failed before, pass after`, with no `Next:` advice), because `tally` counted problems over agreed test cases only. Property 8 now checks that every problem is named over all test cases and that a red run never says it. Each of the 8 new breaks is caught by property 8. The same review found `No agreed tests yet` printed while agreed guards exist (now tested on agreed verdicts, not on the total) and two agree commands sharing one code span.

At `b604041` the summaries counted assumed test cases as agreed; properties 8 and 9 are the fix's check, and each of its 15 scratch breaks is caught by one of them or by property 7.

`tesna demo` runs `proveRun` with the test cases supplied locally and `local: true`, which skips the upload, the CI summary and outputs, and the pull request status. Property 7 covers the upload path only for `tesna prove`; `test/demo.test.ts` covers the local path.

Move the sync commit forward only after you have rerun the check and the mutation pass at the new commit and confirmed that `REPORTS`, `RUNNERS` and the coverage record still describe the code. Update the findings list in the same edit.
