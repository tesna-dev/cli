---
name: tesna
description: Build work test-first with Tesna, where a person approves each story's test cases before any code and "done" means those tests pass. Use when the user describes a feature or hands you a ticket, mentions a Tesna story key such as TES-12, or asks you to build, fix or finish a story.
license: MIT
---

# Tesna: done means the agreed tests pass

Tesna keeps each user story with test cases a person approves before you write code. Your job is to make those
tests exist and pass, not to say "done".

Run every command as `npx @tesna-dev/cli <command>` (or `tesna <command>` if it is installed). Every command
takes `--json`. Exit codes: 0 ok, 1 failed, 2 wrong usage, 3 Tesna unreachable (keep working, try again later).

## The loop

1. New feature or ticket with no story yet: write the breakdown as JSON and run `draft <file>` (`draft --help`
   shows the format). Give the person the review link, then wait. Do not write code until they publish it.
2. `todo` lists the published stories ready to build. Claim one: `start TES-12`.
3. `story TES-12 --json` gives the acceptance criteria and every test case with its test key.
4. Write one automated test per test case and put its test key in the test's name:
   `test("tes-12.shows-the-balance shows the balance", ...)`.
5. `link tes-12.shows-the-balance path/to/test-file` for each, which marks the test case Automated.
6. Build the feature. While you work, run `check` (it finds the story from the branch name and commits, or pass
   `check TES-12`). It runs the tests changed on this branch, uncommitted ones included, and lists only what is
   failing or has no test yet. Keep going until it exits 0.
7. Commit, then run `prove TES-12` before you open a pull request. Each test must fail without your change and
   pass with it.

## Rules

- Never change, delete, skip or weaken a test to get green. If a test case is wrong, say so and propose the
  change in Tesna (for example in a new draft) so the person decides.
- A test that already passes before your change proves nothing, unless the person marked that test case as a
  guard that protects existing behaviour. `prove` reports it as "proves nothing".
- Do not say a story is done until `check` exits 0, and do not open the pull request until `prove` does.
- If a command exits 3, Tesna is unreachable: carry on with the code and tests and say so in your summary.

## Claude Code Stop hook

With the Tesna plugin (or `tesna init --hooks`), a Stop hook runs `check --hook` whenever you try to stop. If a
test case has no passing test, it blocks the stop and names the cases; fix them and run `check` again. The hook
never blocks twice in a row, in repos without `tesna.yaml`, or when Tesna is unreachable. While the CLI is cached it
does not wait on npm: it runs the cached CLI, and does nothing when npm refuses connections and the CLI was never
downloaded. If `tesna doctor` says the hook is an older form, `tesna init --hooks` replaces Tesna's own earlier
commands, and doctor prints the line to use when the hook was wrapped by hand.

Details for every command: `npx @tesna-dev/cli --help`.
