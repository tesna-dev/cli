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

## Coming next

`tesna prove`: runs the tests linked to each test case before and after your change. They must fail before and
pass after, and the results are tied to the commit.

## License

MIT
