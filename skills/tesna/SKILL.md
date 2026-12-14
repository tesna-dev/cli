---
name: tesna
description: Agree the test cases with the person before coding a Tesna story, then prove each one before the pull request. Use when the person names a story key such as TES-12, hands you a ticket, or describes a change to build in a repository that has tesna.yaml, and again before you say a story is done. Not for questions, refactors or fixes with no story.
license: MIT
---

# Tesna: agree the tests, then prove them

Run commands as `npx @tesna-dev/cli <command>` (or `tesna <command>`). Exit code 3 means Tesna is unreachable.

1. Read the story: `story TES-12`. No story yet: write the breakdown as JSON and run `draft <file>` (`draft --help` shows the format).
2. Send ONE message, then stop and wait. Do not write code or tests yet.

   ```
   Before I start TES-12, here's what I'll prove. Each test must fail today and pass after my change:
     1. <one-line test case>
     2. <one-line test case>
     3. (guard) <behaviour that already works and must keep working>
   Reply "agree", or edit any line.
   ```

   Three to six lines. Mark a case `(guard)` only when it should pass both before and after.
3. When the person answers in the chat, record it: `agree TES-12 1 2 3` with the numbers they agreed (for a draft with no story yet, `agree` alone). Run `agree` only after the person said so in this conversation, never to unblock yourself. If they edited or dropped a line, agree only the lines left as written: the CLI cannot change a case on the story, so offer a new `draft` with the edit. Whatever they did not agree stays assumed.
4. `start TES-12`. Write one test per case with its test key in the name: `test("tes-12.shows-the-balance shows the balance", ...)`. The keys are in `story TES-12`. Then `link tes-12.shows-the-balance path/to/test-file`. Run the new tests before you change the code: each case except a guard must fail.
5. While you work, run `check` until it exits 0. Commit, then run `prove TES-12`.
6. Report from what `prove` printed, naming each case: proven (failed before, passes after), guards still passing, proves nothing (passed without your change, or did not run), and still assumed (nobody agreed it). Say "done" only when `prove` exits 0.

## When something goes wrong

- `agree` is refused: tell the person exactly what it says. Do not retry or work around it. Carry on only if they tell you to, and say the cases are still assumed.
- A test passes before your change: it proves nothing. Do not rewrite it to fail. Say so and ask whether the case is a guard or the test is wrong.
- `prove` refuses because the tree is not committed: run `git status`, commit what belongs to your change, and ask the person about any other untracked file. Do not push.
- Exit 3: say Tesna is unreachable, still send the message and write the tests, and call nothing proven until `prove` has run.
- Never change, delete, skip or weaken a test to get green. If a case is wrong, say so and let the person decide.

`npx @tesna-dev/cli --help` lists every command.
