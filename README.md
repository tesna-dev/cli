# tesna

Stories and their approved test cases, from your terminal and your coding agent.

[Tesna](https://tesna.dev) keeps each story with test cases agreed before any code. This CLI lets you, your
coding agent (Claude Code, Codex, Cursor or any agent with a shell) and your CI work with them.

```sh
npx tesna init          # sign in, pick the project, write tesna.yaml, add a Tesna section to AGENTS.md
npx tesna todo          # stories ready to work on
npx tesna story TES-12  # the story, its acceptance criteria and test cases
npx tesna start TES-12  # claim it
npx tesna draft spec.json   # send a drafted breakdown; you get a review link
npx tesna prove TES-12  # each linked test must fail before your change and pass after it
```

Every command takes `--json`. Exit codes: `0` ok, `1` failed, `2` wrong usage, `3` Tesna unreachable
(your agent keeps working).

## Sign in

Create an agent token in Tesna under **Settings › Agents** ("Can update progress"), then run `npx tesna init` and
paste it. It's saved to `~/.config/tesna/config.json` (readable only by you). In CI, set `TESNA_TOKEN` instead.

## What `init` writes

- `tesna.yaml` with your project key, so commands know where to look.
- A `## Tesna` section in `AGENTS.md` (and `CLAUDE.md` if your repo has one) telling your agent to read the story
  and its test cases before coding, and to draft new work in Tesna first.

## Prove

`tesna prove` checks out the base branch and your commit in two temporary worktrees, copies the test files your
branch added or changed into the base, and runs them in both. Each linked test case gets a verdict:

- **proven**: fails without your change, passes with it
- **proves nothing**: passes even without your change
- **fails**: fails on your commit
- **no test ran** / **not automated yet**

Tests are matched to test cases by their test key, the same way CI results are. Without keys, `prove` takes the
story keys from the branch name and the commit messages since the base. It exits `0` only when every automated
test case is proven.

Add your test command to `tesna.yaml`, with `{files}` for the test files and `{junit}` for a JUnit report:

```yaml
project: TES
test: npx vitest run {files} --reporter=junit --outputFile={junit}
# test: node --test --test-reporter=junit --test-reporter-destination={junit} {files}
# tests: "**/*.test.* e2e/**"     which files count as tests (optional)
# install: pnpm install           run in each worktree (default: link node_modules)
# env: Web                        environment for uploaded results
```

Run from your agent, `prove` only reports. Run in CI with a CI key (`tsn_…`) as `TESNA_TOKEN`, it also uploads the
verdicts to Tesna, so results only ever come from CI, never from the agent's own word.

## License

MIT
