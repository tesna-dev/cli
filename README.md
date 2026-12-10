# @tesna-dev/cli

Stories and their approved test cases, from your terminal and your coding agent.

[Tesna](https://tesna.dev) keeps each story with test cases agreed before any code. This CLI lets you, your
coding agent (Claude Code, Codex, Cursor or any agent with a shell) and your CI work with them.

```sh
npm install -g @tesna-dev/cli   # or use npx @tesna-dev/cli <command>

npx @tesna-dev/cli init          # sign in, pick the project, write tesna.yaml (project and test command), add a Tesna section to AGENTS.md
npx @tesna-dev/cli todo          # stories ready to work on
npx @tesna-dev/cli story TES-12  # the story, its acceptance criteria and test cases
npx @tesna-dev/cli start TES-12  # claim it
npx @tesna-dev/cli draft spec.json   # send a drafted breakdown; you get a review link
npx @tesna-dev/cli link tes-12.shows-the-balance e2e/gift.spec.ts   # mark the test case Automated
npx @tesna-dev/cli prove TES-12  # each linked test must fail before your change and pass after it
```

Every command takes `--json`. Exit codes: `0` ok, `1` failed, `2` wrong usage, `3` Tesna unreachable
(your agent keeps working).

## Sign in

`npx @tesna-dev/cli init` (or `tesna login`) opens your browser. Enter the code your terminal shows, pick the workspace
and approve; the CLI gets its own token and goes on. It works from agents and remote machines too: open
the link it prints anywhere you're signed in to Tesna. To use a token you already have: `tesna login tsp_…`. It's saved to `~/.config/tesna/config.json` (readable only by you), together with `TESNA_URL` if you set one.
In CI, set `TESNA_TOKEN` instead.

## What `init` writes

- `tesna.yaml` with your project key, so commands know where to look, and the test command for the runner it finds
  in `package.json` (Vitest, Jest, Playwright, Mocha, node:test or bun test). A test command that is already there
  is kept.
- A `## Tesna` section in `AGENTS.md` (and `CLAUDE.md` if your repo has one) telling your agent to read the story
  and its test cases before coding, and to draft new work in Tesna first.

## Prove

`tesna prove` checks out the base branch and your commit in two temporary worktrees, copies the test files your
branch added or changed into the base, and runs them in both. Each linked test case gets a verdict:

- **proven**: fails without your change, passes with it
- **proves nothing**: passes even without your change
- **fails**: fails on your commit
- **no test ran** / **not automated yet**

A test counts for a test case when the test key is in the test's name, on its own or inside a `describe` block:
`test("tes-12.shows-the-balance shows the balance", ...)`. `tesna story TES-12` lists the keys. When several tests
carry one key, a failing one decides. Without story keys on the command line, `prove` takes them from the branch
name and the commit messages since the base. It exits `0` only when every automated test case is proven.

`init` writes the test command to `tesna.yaml`. To change it, use `{files}` for the test files and `{junit}` for a
JUnit report (Jest and Playwright get the report path through their own environment variables, and Jest needs the
`jest-junit` package):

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
ever come from CI, never from the agent's own word.

```yaml
# .github/workflows/tesna.yml
on: pull_request
jobs:
  prove:
    runs-on: ubuntu-latest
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

The action fetches the history it needs, proves the stories named in the branch and commits (or pass
`stories: TES-12 TES-14`), uploads the results for the pull request's head commit and writes a table of verdicts
to the job summary. The step fails unless every automated test case is proven. Other inputs: `working-directory`
(where `tesna.yaml` is), `base`, `env` and `url`. Outputs: `proven`, `total`, `uploaded`, `commit`.

When every test case of a story is proven on a commit, Tesna moves the story to In QA, or to Done once that
commit is merged into your default branch.

In a monorepo, put `tesna.yaml` in the package; `prove` runs the test command there and matches test files
relative to it.

## License

MIT
