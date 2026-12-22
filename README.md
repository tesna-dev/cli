# @tesna-dev/cli

Agree on the tests first. Then prove each one fails before the change and passes after it.

[Tesna](https://tesna.dev) keeps each story with test cases agreed before any code. This CLI lets you, your
coding agent (Claude Code, Codex, Cursor or any agent with a shell) and your CI work with them.

See a proof in a few seconds. No account, no sign-in, no network:

```sh
npx @tesna-dev/cli demo
```

It makes a tiny repository in a temp folder with one change and three agreed test cases, runs the real `prove` on it
and deletes the folder. One test failed before the change and passes after it (proven). One is a guard that must keep
passing. One passes even without the change, so it proves nothing. `--keep` leaves the folder to look at, `--json`
gives the verdicts as data. The demo exits 0 even though one row proves nothing: that row is the point.

```sh
npm install -g @tesna-dev/cli   # or use npx @tesna-dev/cli <command>

npx @tesna-dev/cli demo          # see a proof on a throwaway repository: no account
npx @tesna-dev/cli init          # sign in, pick (or create) the project, write tesna.yaml (project and test command), add a Tesna section to AGENTS.md
npx @tesna-dev/cli todo          # stories ready to work on
npx @tesna-dev/cli story TES-12  # the story, its acceptance criteria and test cases
npx @tesna-dev/cli start TES-12  # claim it
npx @tesna-dev/cli draft spec.json   # send a drafted breakdown; you get a review link
npx @tesna-dev/cli agree         # you agreed the draft in chat: publish it
npx @tesna-dev/cli agree TES-12 1 3   # you agreed test cases 1 and 3 of a story (or give their test keys)
npx @tesna-dev/cli link tes-12.shows-the-balance e2e/gift.spec.ts   # mark the test case Automated
npx @tesna-dev/cli check TES-12  # quick check while you work: which test cases have a passing test
npx @tesna-dev/cli prove TES-12  # each linked test must fail before your change and pass after it
```

Every command takes `--json`. Exit codes: `0` ok, `1` failed, `2` wrong usage, `3` Tesna unreachable
(your agent keeps working).

## Sign in

`npx @tesna-dev/cli init` (or `tesna login`) opens your browser. Enter the code your terminal shows, pick the workspace
and approve; the CLI gets its own token and goes on. It works from agents and remote machines too: open
the link it prints anywhere you're signed in to Tesna. To use a token you already have: `tesna login tsp_…`. It's saved to `~/.config/tesna/config.json` (readable only by you), together with `TESNA_URL` if you set one.
In CI, a CI key as `TESNA_TOKEN` works, and a GitHub Actions job can do without it (see "Keyless CI" below).

## What `init` writes

If the workspace has no project yet, `init` creates the first one (workspace admins only): with `--name <text>`, or
the name you type on a terminal (the repository name is the default), or the repository name when there is no
terminal. The repository name comes from the `origin` remote (`acme/gift-shop.git` gives `gift-shop`), else from the
folder that holds the shared git directory (so a git worktree is named after its repository, not its own folder),
else from the current folder. If tesna.yaml already names a project and the workspace has none, `init` stops and says
so (you are probably signed in to another workspace) instead of creating one. `tesna init --dry-run` says which project it would create and creates nothing. When Tesna refuses (you are not
an admin, or it is an older Tesna), `init` shows the reason and points to the web app.

- `tesna.yaml` with your project key, so commands know where to look, and the test command for the runner it finds
  in `package.json` (Vitest, Jest, Playwright, Mocha, node:test, bun test or e2e). A test command that is already there
  is kept.
- A `## Tesna` section in `AGENTS.md` (and `CLAUDE.md` if your repo has one) telling your agent to read the story
  and its test cases before coding, and to draft new work in Tesna first.
- With `--ci`, `.github/workflows/tesna.yml`, which runs `prove` on every pull request (see below), after asking
  Tesna to trust the repository so the workflow needs no CI key. A workflow that already uses the action is left
  alone.

`init` only writes what changed, and says which files. The `AGENTS.md` section also tells your agent to record
agreements from the chat with `agree`, and only after you said so; a repository that already has the section keeps
its old text. `tesna init --dry-run` lists them and writes nothing.

## Agree from your agent's chat

When you settle the test cases with your agent in the chat, say so and it records it with `agree`, so you don't
need to open the review page:

```sh
tesna agree                  # publish the pending draft (--spec "<title or id>" picks one when several are pending)
tesna agree TES-12           # agree every assumed test case of the story
tesna agree TES-12 1 3       # agree only test cases 1 and 3, as numbered by `tesna story TES-12`
tesna agree TES-12 tes-12.shows-the-balance   # or by test key (numbers and keys can be mixed)
```

Publishing prints Tesna's message, the stories it created and `Next: tesna start <first key>`. Numbers are turned
into test keys by the CLI (it reads the story's test cases in the order `tesna story` prints them and sends
`test_keys`), so the cases agreed are the ones you named even if their positions change. A number outside the story's
test cases is refused with the range, and a test case without a test key is refused: run `tesna story TES-12` first.
Anything that is not a whole number is sent as a test key. Tesna refuses when agreeing from the chat is off for the
project, when you are not an admin, when a test key isn't in the story, and when no draft or several are pending;
the CLI shows its message as is. Only the server's exact "Unknown tool: agree" answer means an older Tesna, which
the CLI reports as "This Tesna doesn't support agreeing from the chat yet." A person has to ask for it: agents
should only run `agree` after the person said so in the conversation.

`tesna story TES-12` shows, under each test case, `Agreed by Ana in Tesna on 2026-12-10`, `Agreed by Ana in the
agent's chat on 2026-12-10`, or `Assumed: nobody has agreed it yet`. An older Tesna sends none of that, so nothing
is shown.

## Check the setup

`tesna doctor` checks everything `check` and `prove` need and says what to do about each problem: the sign-in, the
project in `tesna.yaml`, the test command, the base branch, the workflow (keyless or key-based, and what it lacks: `id-token: write` or the binding code), its
`TESNA_TOKEN` secret when it uses a key (through the `gh` CLI, when the repository is on GitHub), and the agent files. It also warns when Playwright or e2e does not
start your app itself, because `prove` runs the tests in two checkouts and each needs its own app. It exits 1 when
something has to be fixed; warnings do not fail it.

## Prove

`tesna prove` checks out the base branch and your commit in two temporary worktrees, copies the test files your
branch added or changed into the base, and runs them in both. Each test case of the story gets a verdict:

- **proven**: fails without your change, passes with it
- **proves nothing**: passes even without your change
- **flaky**: it gave different results when run again, so it is not proven
- **no rerun result**: a run again wrote no report for it, so it was not compared and is not proven (`flaky` in `--json`)
- **fails**: fails on your commit
- **didn't run**: no test with its key ran
- **guard**: a test case a person marked in Tesna as protecting behaviour that already works; it passes before and
  after, and counts as OK

A test case an agent added that nobody has agreed yet is **assumed**. `prove` still judges it like any other and
still exits `1` when it is not proven, but the "agreed tests proven" counts leave it out, the report marks its row
`(assumed)`, and the summary says how many are assumed and that nobody has agreed them. One that is not proven is
still named as a problem, with its advice, so a red check never reads as full success. A person agrees them in
Tesna, or tells their agent to run `tesna agree TES-12`. `--json` marks those verdicts with `"assumed": true`.

Assumed test cases are never enough to pass. A story that has any also needs at least one agreed test case that is
proven; an agreed guard is not enough, because it only shows that nothing broke. Until then `prove` exits `1`, and
the report and the comment say which story to agree. The commit status says it too, unless a test case is red: then it
names that first. Agree it, then run `prove` again (in CI, run the job again).

Before it calls a test case proven, `prove` runs the test files that hold that case two more times on each side, in
the same checkouts. It runs again the test files your branch changed, the ones the first run used, or, when the branch
changed no test file, the files among those your `tests:` glob matches that hold the test key or title. A proven row shows the counts (`failed 3/3 → passed 3/3`). If
any run differs, the row reads `flaky` (`failed 1/3 → passed 3/3`), shows the failure of the run that failed with your
change, is not proven and makes `prove` exit `1`. A run that writes no report also counts as a run that differs, and
its row says that (`no rerun result`) instead of "flaky". `prove` never runs your whole suite again: when no file holding
the case is found, or the test command has no `{files}`, the case is not run again, its row shows the one run it had,
and one line says why. On the runs again Playwright's retries are off (`--retries=0`), so a test that only passes on a
retry is flaky; the run with your config keeps its retries. `tesna demo` does not run them again.

Put the test key in the name of the test itself: `test("tes-12.shows-the-balance shows the balance", ...)`. The test
may sit inside a `describe` block, but a key that is only in the `describe` name is not read by every runner.
`tesna story TES-12` lists the keys. Every test that carries the key counts, and a failing one decides. A key you
typed by hand in Tesna that does not look like `tes-12.some-words` matches only a test named exactly that. Without
story keys on the command line, `prove` takes them from the branch name and the commit messages since the base. It
exits `0` only when every test case is proven or is a guard that still passes, and no story rests on assumed test
cases alone; a test case with no test counts as not proven.

Known limits: `prove` runs the test files your branch changed, so a test case whose test lives in a file the branch
did not touch (a story split over several pull requests, for example) is reported as "didn't run". Test runners read
file arguments as patterns, so a test file under a folder such as `app/[id]/` may not be picked up.

The terminal shows the phase that is running, then the results grouped by story: one row per test case with
its verdict and what it did without and with your change (`failed → passed`). A test case that fails on your
commit shows the first lines of its failure message.

A test that crashed before its body could check anything without your change is "didn't run before", not proven: a
file that cannot load, a collection or import error, a hook or fixture that errors. That is an error in the report of
Vitest, Jest, Mocha, node:test, bun test, Playwright, pytest or e2e. A timeout or an assertion inside the test body is
a failed check, whatever library raised it. With e2e, a step its model could not judge (`ASSERTION_INCONCLUSIVE`,
`MODEL_REFUSED` and the like) counts as "didn't run before". Other runners report a thrown error as a failure, except
when it says the app did not answer (connection refused). Playwright and pytest write more detail, and `prove` uses it:

- **pytest** writes a test that raises as a failure, and a collection, setup or fixture error as an error. Tesna reads
  any report that pytest wrote as pytest's, whatever the test command is called (`pytest`, `python -m pytest`,
  `make test`, `tox`, a shell script), and for every run it adds `--tb=short` to `PYTEST_ADDOPTS` (and puts it in place of
  any `--tb` in a command that names pytest), then reads where the traceback starts. A failure whose traceback starts in
  the test function is a failed check: a `KeyError`, a failed subprocess, bad JSON, a domain error, another exception
  under `pytest.raises`, or an error in a helper the test calls. A failure whose traceback starts anywhere else (a
  `unittest` `setUp`, `tearDown`, `asyncSetUp`, `asyncTearDown` or an `addCleanup` callback) reads "didn't run before",
  even when the test body passed. An import that cannot resolve inside the test (`ImportError`,
  `ModuleNotFoundError`) and a `SyntaxError` stay "didn't run before". When the option does not reach pytest (a script
  that clears `PYTEST_ADDOPTS`, or a plugin that changes the traceback), Tesna cannot read where a failure started: the
  row reads "didn't run before", says the test failed, and asks for `--tb=short` in the `test:` command.
- **Playwright**: Tesna does not read the report's text to tell the test body from a hook. For its own runs it adds a
  small reporter through the `PW_TEST_REPORTER` environment variable, which Playwright runs next to the reporters you
  already use, and a small script through `NODE_OPTIONS`. The script writes a line to a file when Playwright says a test
  started, and a line for every error no test code caught (a timer that throws, a promise nobody awaited that rejects).
  Both write to a folder Tesna removes afterwards. The reporter matches a line to a test by the order of the lines
  alone, never by a clock: the script reads no time, and no environment variable after it loads, so a test that fakes
  `Date`, `performance.now` or `process.hrtime`, replaces `process.env`, or replaces a built-in the script uses
  (`fs.openSync`, `fs.writeSync`, `process.on`, `process.emit`) cannot move an error out of its own test. A test that
  fakes the clock for a good reason (`page.clock.install()`, `@sinonjs/fake-timers`) and fails its check still reads
  "failed". The script only watches: in a process that has an IPC channel (a Playwright worker, a `child_process.fork`
  child) it wraps `process.send` to see a test start, adds a monitor for uncaught exceptions, which changes nothing about
  how they end, and a listener for unhandled rejections only once your code or Playwright has added one of its own, so
  nothing is swallowed and no exit code changes. In every other process it does nothing. A test in this repository
  starts Node under every `--unhandled-rejections` mode, with and without an `unhandledRejection` and an
  `uncaughtException` handler, for a rejection with an error, a rejection with no value and a throw in a timer, in a
  process and in a process that process started, and requires the same exit code, the same stderr and the same handler
  calls with the same origin with the script loaded as without it. The script is a file (`dist/preload.cjs`) that stays
  where the CLI is installed, and Tesna leaves `NODE_OPTIONS` alone when the file is missing, with a line of its own that
  says the file is missing. A test is a failed check only when all of these hold for every attempt: the script saw the
  test start in the worker; every hook and fixture before the body finished without an error; no hook or fixture
  anywhere in the test (an `afterEach`, an `afterAll`, a fixture's teardown) was left unfinished; no error was thrown
  outside test code while the test ran; and every error that does not belong to a hook or fixture has a stack or a
  location, or is the test timeout. That is an assertion, an action that timed out, a plain `throw` or a `TypeError` in the
  test or in a helper, page object or callback it calls. A statement in the test body that fails before the assertion (a
  failing `test.step`, a `TypeError`, a helper that raises) reads "failed check" like a failing assertion, because it is
  a failure in the test's own code. Everything else reads "didn't run before": an error in a `beforeEach`, `beforeAll`
  or fixture, an error with no value (`throw undefined`, `Promise.reject()`), a hook that never finished, and a body that
  passed while an `afterEach` failed. Reruns, `--retries` and several projects are covered; a test whose attempts fail in
  different places is never a failed check. The `test:` command does not need to name `playwright test`: a script such as
  `npm run e2e -- {files}` works, because the reporter and the script travel in the environment. When the command sets
  `NODE_OPTIONS` itself (`NODE_OPTIONS=--max-old-space-size=4096 npx playwright test`), Tesna's value is replaced, the
  script is not loaded in the workers, and a failing test reads "didn't run before" with a line that names
  `NODE_OPTIONS` and says to append to it: `NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=4096"`; on Windows, append in
  your shell's own syntax. When the command clears the whole environment, the reporter is gone too: the test reads
  "didn't run before", and one line says to run `playwright test` directly as `test:` in `tesna.yaml` when the command
  names `playwright test` or the reporter wrote anything. It never reads as a failed check.
  What is not covered: a test that fails in the body with no value, or exits the process, reads "didn't run before"
  although it did fail its check. A test that deliberately sabotages the process can still hide an error from the
  script, for example by removing every listener from `process`, and then a test whose check passed on the base commit
  can read as failing it. The shapes listed above do not hide an error from it; Tesna cannot rule out others. Every `prove` run,
  whatever the runner, gets the script in `NODE_OPTIONS`. In a Node process with an IPC channel the script adds a
  listener for each of `uncaughtExceptionMonitor`, `newListener` and `removeListener`, and one for `unhandledRejection`
  when one exists already, so code that counts listeners (`process.listenerCount`) sees these, Node's warning for more
  than ten listeners appears when your code adds the tenth, and `process.removeAllListeners()` with no argument removes
  the script's listeners too. `process.send` is a wrapper there: it passes every argument and `this` through and
  returns what Node returns, but `process.send.toString()` shows the wrapper, and a `method` getter on the message is
  read one extra time, and an error `process.send` throws has one more stack frame. A process that outlives the installed CLI (a daemon or a watch server the test command
  started, still running after the CLI was upgraded or removed) cannot load the file when it starts a child, and that
  child stops with `Cannot find module`. The matrix test ran on Node 22 and 24; other Node versions and other runtimes
  that read `NODE_OPTIONS` are not checked. The Stop hook's `check` does not use any of this: it runs your test command
  as written.

Flags, not blocks: when the branch changes the workflow that runs Tesna, or the `test`, `tests` or `install` key in
`tesna.yaml`, the report adds a note to read that change first. The note never changes the exit code, and a whole-line
comment that mentions `tesna prove` does not make a workflow a Tesna workflow (a `#` inside a command does not hide one). Reusable workflows, npm scripts that wrap
`tesna prove` and composite actions are not covered.

The test runner's own output is hidden; add `--verbose` to stream it for the run with your change. Colour is used only
on a terminal and never when `NO_COLOR` is set.

`init` writes the test command to `tesna.yaml`. To change it, use `{files}` for the test files and `{junit}` for a
JUnit report (Jest and Playwright get the report path through their own environment variables, Jest needs the
`jest-junit` package, and e2e's report is read from `.e2e/junit.xml` beside its config). The path is also in `TESNA_JUNIT`
for a runner that takes it from its config:

```yaml
project: TES
test: npx vitest run {files} --reporter=junit --outputFile={junit}
# test: node --test --test-reporter=junit --test-reporter-destination={junit} {files}
# tests: "**/*.test.* e2e/**"     which files count as tests (optional)
# install: pnpm install           run in each worktree (default: link node_modules)
# env: Web                        environment for uploaded results
```

`prove` tests commits: commit your work first. Run it from your agent and it only reports. Run it in CI with a CI
key (`tsn_…`) as `TESNA_TOKEN` and it also uploads the results for the pull request's head commit, so results only
ever come from CI, never from the agent's own word. Each result carries its verdict, so Tesna shows on the story which
test cases are proven and which prove nothing.

`tesna init --ci` writes this workflow for you, with your package manager's install step and, for Playwright or
e2e, the step that installs their browsers. It first asks Tesna to trust the repository, then writes the key-free
workflow shown below. When Tesna can't offer keyless CI to you (see "Keyless CI"), it says why and writes the
key-based one, and you create a CI key and store it with `gh secret set TESNA_TOKEN`. `init --ci` and `doctor` print the link that opens Settings >
API keys with the dialog ready (`<your workspace>/settings/api-keys?new=ci&name=<repository name>`); an older Tesna
gets the two plain steps instead.

The key-based workflow:

```yaml
# .github/workflows/tesna.yml
on: pull_request
jobs:
  prove:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      statuses: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: tesna-dev/cli@v0
        with:
          token: ${{ secrets.TESNA_TOKEN }}   # a CI key from Tesna, Settings > API keys
```

### Keyless CI

With keyless CI there is no CI key to create in the browser and no secret to set: each Actions job proves who it is
with a short-lived token that GitHub signs, after a workspace owner or admin has approved the repository once.
`tesna init --ci` asks for that approval for the repository named by your `origin` remote (it shows the name first;
pass `--repository owner/name` when GitHub calls it something else now, for example after an organization rename,
or when the remote is a host alias such as `git@work:acme/shop.git` that the CLI can't read),
prints an approval link, waits up to ten minutes on a terminal, and then writes the workflow with
`permissions: id-token: write`. With `--json`, or without a terminal, it never waits: it prints the link, exits 1,
and a second `tesna init --ci` after approving collects the code and writes the workflow. If nobody approves in
time, the link has expired: run it again for a new one. A rerun never asks again while a saved request is waiting,
from any checkout or worktree of the repository.

`init --ci` writes the key-based workflow only when keyless CI isn't available to you: this Tesna doesn't offer it,
you aren't a workspace owner or admin, or your saved sign-in can't ask (run `tesna login` again). Every other
refusal (a rate limit, the limit on trusted repositories and pending requests, another request made at the same
moment, a request declined or expired, a repository another project already trusts, or a name it can't read) is
"not finished": it exits 1, writes no workflow, and says what to do next.

On a keyless workflow that already exists, someone who can't ask Tesna for trust (not a workspace owner or admin, a
sign-in that can only read, or a Tesna without keyless CI) gets exit 0 and one line saying `init` left the file as it is
and that an owner or admin renews the binding code with `tesna init --ci` when a run is refused.

On a GitHub Enterprise Server remote keyless CI is not offered (Tesna trusts tokens issued by github.com), so use the
key-based workflow there: `init --ci` stops at that remote, and `--repository` would not make Enterprise Server's tokens trusted.

The binding code in the workflow works for one day after Tesna issues it. If the first pull request comes later, the run
is refused as not trusted. Run `tesna init --ci` again in the repository: on a keyless workflow it asks Tesna
again, you approve the new link, and it rewrites only the `binding:` value in that file (or adds it under the
action when the file has none). Commit the file. Tesna drops an approval that nobody used within the day, so this asks
for a new one on its own. Two cases need a workspace owner or admin first:

- Tesna answers that the repository is already trusted and bound (it was deleted and re-created, or moved to
  another owner, so GitHub's identity for it changed): `init --ci` changes nothing and says so. Revoke the entry in
  Settings > API keys, then run it again.
- The approval was used for a repository with a different name, so Tesna cancelled it: run `init --ci --repository
  owner/name` with the name GitHub shows now.

An existing key-based workflow is left alone, with one line on how to switch: delete it, then run `tesna init --ci`.

```yaml
# .github/workflows/tesna.yml (the lines that differ from the key-based one)
    permissions:
      id-token: write
    steps:
      - uses: tesna-dev/cli@v0
        with:
          binding: "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA"
```

The binding code in the workflow file is a plain value on purpose: Tesna hands it out once, accepts it for one day
and ties the trust to your repository on the first run, after which it is ignored, and on its own it lets nobody in,
because a run also needs a token GitHub signs for a repository with exactly the approved name. Keep the file as
`init` wrote it; once Tesna has bound the repository on its first run, the code is ignored and a workflow without one
is fine (`tesna doctor` says so). Pull requests from forks get no identity token from GitHub, so keyless CI cannot run on them.

When you run `tesna prove` yourself instead of through the action, give the job `id-token: write` and set
`TESNA_BINDING` to the code. A CI key in `TESNA_TOKEN` always wins when it is set. A refused run says what to do
next in one sentence, for each reason Tesna gives.

Only `tesna prove` and `tesna doctor` use the job's identity token. The agent commands (`story`, `start`, `todo`, `link`,
`draft`, `agree`, `check`) never ask GitHub for one: without a Tesna sign-in or a `TESNA_TOKEN` they say so. `prove`
checks its credentials with one request before the tests run, so a missing or refused credential fails at once instead
of after both test runs. A request that carries the identity token or the binding code never follows a redirect to another
address, and keyless CI refuses plain http to any host but this machine.

The action fetches the history it needs, proves the stories named in the branch and commits (or pass
`stories: TES-12 TES-14`), uploads the results for the pull request's head commit and writes a table of verdicts
to the job summary. The step fails unless every test case is proven or is a guard that still passes, and when a story
has only assumed test cases to prove. Other inputs:
`token` (a CI key; leave it out for keyless CI), `binding`, `working-directory` (where `tesna.yaml` is), `base`, `env` and `url`. Outputs: `proven`, `total` (test cases that
have to be proven), `assumed` (how many of the test cases nobody has agreed yet), `guards`, `uploaded`, `commit`.

On a pull request the action also:

- sets a commit status named `Tesna prove` on the head commit (success or failure, for example
  `3 of 5 agreed tests proven · 1 proves nothing · 1 fails`) that links to the workflow run, so you can require it in
  branch protection. A run that stops before it has verdicts (no story named in the branch or commits, a story Tesna
  does not know, Tesna out of reach, an `install:` command in `tesna.yaml` that fails) sets it to error with the
  reason. Any address in the reason reads `[address]`, because a status is as public as the repository;
- writes one pull request comment with the same table as the job summary, and updates that comment in place on
  later runs instead of adding new ones.

Both use the `github-token` input (default `${{ github.token }}`), which needs `statuses: write` and
`pull-requests: write` as in the example above. Turn either off with `status: false` or `comment: false`. If the
token lacks a permission (pull requests from forks only get a read-only token), the step prints a warning and
carries on: posting to GitHub never changes whether the step passes.

When a story passes by the same rule on a commit, Tesna moves the story to In QA, or to Done once that commit is
merged into your default branch.

In a monorepo, put `tesna.yaml` in the package; `prove` runs the test command there and matches test files
relative to it. Each package gets its own status (`Tesna prove (packages/web)`) and its own comment.

## Check

`tesna check [KEY...]` is the quick version of `prove`, meant to run while you or your agent work. It runs the test
command from `tesna.yaml` once, in your working tree, on the test files changed since the base branch (committed,
staged, unstaged and untracked ones, filtered by `tests:`) and on any test file that already carries one of the
story's test keys, and writes the JUnit report to a temporary folder outside the repo. Without keys it uses the stories named in the branch and commits, like `prove`. Each test case is
**passing**, **failing** or **no test yet**; the text output lists only the last two, then a summary and the next
command. `--json` lists every case. It exits `0` only when every test case has a passing test, `1` otherwise, and
`3` when Tesna is unreachable. A guard test case is checked like any other. It does not need a clean tree and it
does not prove that a test failed before your change: that is what `prove` is for.

## Use it inside your agent

The point is that an agent agrees the test cases with you before it writes code, and says what is proven before it
says "done". There are four ways in, from lightest to most automatic. None of them is the gate: the pull request
check (`tesna prove`) is.

**The skill.** `skills/tesna/SKILL.md` is a short loop. When you name a story or describe a change, the agent reads
the story (or drafts one) and sends you one message: the story's test cases, numbered and worded as `tesna story`
prints them. It then waits for you to agree all of them, name the numbers you agree, or ask for a change. Only after
that does it record your answer with `tesna agree`; a change to a draft means a new draft and a new message first, and
a change to a story's test cases is made in Tesna (or proposed with the MCP tool `propose_test_changes`). Then it
writes the tests with the test key in each name, runs `tesna check` while it works, commits and runs `tesna prove`.
It ends with the verdict `prove` printed for each test case and which are still assumed. A guard is marked by a person
in Tesna, never by the agent. If `tesna agree` is refused, it tells you what Tesna said. Agreeing from the chat has to be on for the project
(`tesna init` says whether it is). It follows the open [Agent Skills](https://agentskills.io/specification) format,
so the skills CLI installs it in agents that support skills:

```sh
npx skills add tesna-dev/cli
```

Commit what it adds (`.claude/skills/tesna` and `skills-lock.json`): `tesna prove` refuses to run while the working
tree has changes that are not committed, untracked files included.

**The Claude Code plugin.** This repository is also a Claude Code plugin and a one-plugin marketplace. The plugin
carries the same skill and a `Stop` hook that runs the CLI's `check --hook` from npm:

```sh
claude plugin marketplace add tesna-dev/cli
claude plugin install tesna@tesna
```

**`tesna init --hooks`.** For a repository where every contributor's Claude Code should be sent back up to three times, whether
they have the plugin or not, `tesna init --hooks` also adds the same `Stop` hook to `.claude/settings.json` in the
repository (it creates the file or merges into it, and does nothing the second time). Commit it so your team gets it.
Without `--hooks`, `init` never touches that file.

**The hosted MCP endpoint.** An agent that speaks MCP can read stories and draft breakdowns without the CLI. Create
an agent token in Tesna under Settings > Agents, then for Claude Code:

```sh
claude mcp add --transport http tesna https://app.tesna.dev/api/v1/mcp --header "Authorization: Bearer $TESNA_AGENT_TOKEN"
```

`check` and `prove` run your tests, so they stay in the CLI.

Listings: the plugin marketplace file (`.claude-plugin/marketplace.json`) and the skill are read straight from this
repository, so the lines above work today. A skills.sh page, an MCP Registry entry (`dev.tesna/tesna`) and a GitHub
Marketplace page for the action only exist once each is submitted; `docs/listings.md` has the steps.

The hook's command asks `npx` for any version from 0.5.0 up, to use what npm has cached before asking npm, to skip npm's
security audit (a version range makes `npx` run one on every start, and with dropped packets it waits about 75 seconds),
to stop waiting on a slow answer after 5 seconds, and to stay silent:

```sh
npx -y --prefer-offline --no-audit --fetch-retries=0 --fetch-timeout=5000 "@tesna-dev/cli@>=0.5.0" check --hook 2>/dev/null || true
```

It is one fixed string, the same in the plugin, in `init --hooks` and here, with no version number that changes per
release. The first run on a machine downloads the CLI (about 2 seconds); later runs take about a second plus the time
your tests take. With the CLI cached, the hook does not wait on npm: if npm refuses connections it runs the cached CLI,
and with nothing cached it ends in under a second and does nothing. One case is still slow: when packets to npm are
dropped rather than refused and nothing is cached, `npx` waits about 75 seconds, once per Stop, until a run reaches
npm.

While the CLI is cached, the hook does not ask npm for a newer release. It moves to a new one after something else
refreshes npm's package list: any other `npx @tesna-dev/cli ...` run (your agent makes one whenever it runs `check` or
`prove`), or `npm cache clean --force`. If that cached list has only versions below 0.5.0, the hook does nothing, with
no message, until another `npx @tesna-dev/cli ...` run refreshes it.

Earlier versions wrote `npx -y "@tesna-dev/cli@>=0.5.0" check --hook`, which asks npm for the newest version on every
run and can wait over a minute and print an error when npm cannot be reached. Run `tesna init --hooks` again to replace
Tesna's own earlier commands in `.claude/settings.json` with the current one; it rewrites the file as formatted JSON,
keeps its indentation, and changes no other setting. A Tesna hook you wrote yourself is left alone. When it runs the CLI
through `npx` (for example `cd app && npx ...`), `init` and `tesna doctor` print the line to replace it with; any other
form, such as `tesna check --hook` after `npm install -g`, counts as installed. The hook prints nothing when something
goes wrong, on purpose. If it seems to do nothing, run `npx @tesna-dev/cli doctor`: it checks the Node version (20 or
newer) and the hook's command.

How the hook behaves. When Claude Code is about to stop, the hook receives its JSON on stdin and runs `check`. If a
test case has no passing test, it prints `{"decision": "block", "reason": "..."}`, which sends Claude Code back to
work. It does this up to three times per Claude Code session and set of stories, then lets the stop through. The
reason names each failing or missing test case by key, says which try it is ("This is try 2 of 3."), and says to run
`check` again. The third reason says plainly that Tesna will let the next stop through, that the pull request check
still decides, and asks the agent to tell you which agreed test case still has no passing test and why. The pull request check
is the gate; the hook only asks the agent to look again. The hook does not read the conversation. If you told the agent
to stop or not to write tests, the agent decides: every reason lets it say so and stop.

The count is kept per `session_id` in one small file under `~/.config/tesna/holds/` (or `$XDG_CONFIG_HOME/tesna/holds/`),
outside your repository, so it is never committed, and two sessions in the same repository count separately. Files not
touched for 7 days are deleted. Before the third try, a stop with fewer open test cases than any earlier stop in that
session starts the count again at 1, because the agent made progress; a stop with the same number or more uses up a try.
Once the third reason has been given, every later stop in that session is let through, however many test cases are
still open. A stop where every test case passes forgets the count. If there is no absolute folder to keep the count
in (`XDG_CONFIG_HOME` is relative, or `HOME` is empty or relative), nothing is written and the hook sends the agent back
once, as an older version did. Claude Code itself also overrides a Stop hook that blocks eight times in a
row without a tool call in between ([hooks](https://code.claude.com/docs/en/hooks)); three is below that.

It lets Claude Code stop, without counting a try, when:

- `stop_hook_active` is `true` and the input has no usable `session_id` (or the count cannot be saved), so it never blocks
  twice in a row (an older CLI version sends the agent back once, this way)
- its input is not a Stop event it knows (no boolean `stop_hook_active`), so an agent with another hook format is
  never held
- there is no `tesna.yaml` (looked up to the git root; from the root of a monorepo it uses the packages that have
  one), no story in the branch or commits, or nothing has changed since the base branch; these exit without calling
  Tesna
- Tesna is unreachable, you are not signed in, or anything else goes wrong

A story key in a commit message that is not a story in Tesna is ignored.

Which agents read it, as far as the official documentation says: Claude Code reads hooks from
`.claude/settings.json` and a `Stop` hook that returns `decision: "block"` keeps it working
([hooks](https://code.claude.com/docs/en/hooks), [settings](https://code.claude.com/docs/en/settings)). GitHub
Copilot CLI documents that it also reads `.claude/settings.json` files in the repository, without saying how a
`Stop` entry there is handled
([hooks configuration](https://docs.github.com/en/copilot/reference/hooks-configuration)), and Grok Build's
documentation says the same, but it lists only `PreToolUse` and `UserPromptSubmit` as hooks that can block, so the
hook cannot send the agent back there ([hooks](https://docs.grok.com/build/features/hooks.md)). The hook follows Claude Code's documented
contract and has not been run inside each of these agents; the skill and `check` work in any agent with a shell.

## License

MIT
