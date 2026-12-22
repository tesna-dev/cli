---
name: tesna
description: Agree the test cases with the person before coding a Tesna story, then prove each one before the pull request. Use when the person names a story key such as TES-12, hands you a ticket, or describes a change to build in a repository that has tesna.yaml, and again before you say a story is done. Not for questions, refactors or fixes with no story.
license: MIT
---

# Tesna: agree the tests, then prove them

Run commands as `npx @tesna-dev/cli <command>` (or `tesna <command>`). Exit code 3 means Tesna is unreachable.

1. Read the story: `story TES-12`. No story yet: write the breakdown as JSON, run `draft <file>` (`draft --help` shows the format) and give the person the review link.
2. Send ONE message, then stop and wait. Do not write code or tests yet.

   ```
   Before I start TES-12, here are its test cases. I'll prove each one: its test fails before my change and passes after it, or passes both times if you marked the case as a guard.
     1. <test case 1, worded and numbered as `story TES-12` prints it>
     2. <test case 2>
   Reply "agree", give the numbers you agree, or say what to change.
   ```

   Keep the first line as written, guard clause included. List every test case of the story in that order and wording, never cases of your own. For a draft, list each story's title with its test cases, say that agreeing publishes the whole draft as shown at the review link, stories, descriptions and tasks included, and end with: Reply "agree", or say what to change.
3. Record only what the person agreed in this conversation, never to unblock yourself. Whatever they did not agree stays assumed.
   - Story: give the test keys of the cases you listed that they agreed, also when they answered with numbers or "agree": `agree TES-12 tes-12.shows-the-balance tes-12.rejects-an-expired-card`. Never `agree TES-12` alone or with numbers: those count the cases as they are when it runs, including any added since your message.
   - Draft: `agree` publishes the whole draft. To change it, add `"spec": "<the title draft printed in quotes>"` to the JSON and run `draft` again: that replaces the draft, while without `spec` you make a second one and `agree` is refused. Show the new list and wait again. Run `agree` only after a plain "agree" to the list you showed last.
   - They want a story's case reworded, removed or added, or it has none: the CLI cannot change a story's cases, and a `draft` would make a second story. Ask them to change it in Tesna, or propose it with the `propose_test_changes` tool if the Tesna MCP server is connected. Then run `story TES-12` again and send the new list.
4. `start TES-12`. Write one test per case with its test key in the name: `test("tes-12.shows-the-balance shows the balance", ...)`. The keys are in `story TES-12`. Then `link tes-12.shows-the-balance path/to/test-file`. Run the new tests before you change the code: each case must fail, except a guard.
5. While you work, run `check` until it exits 0. Commit, then run `prove TES-12`.
6. Report each case with the word `prove` printed for it (proven, guard: still passes, proves nothing, flaky, fails, didn't run, didn't run before, not automated) and say which are `(assumed)`. Quote its count line and its "assumed" line, but run the `tesna agree` it suggests only if the person says so. Say "done" only when `prove` exits 0. If it says the story has no agreed test case to prove, send the person the list from step 2 again and wait.

## When something goes wrong

- A guard is a case that already works and must keep passing. Only a person marks one, in Tesna (on the draft's review page or on the story); you cannot. If a case's test passes before your change, `prove` says "proves nothing": do not rewrite it to fail. Ask whether the case is a guard (they mark it, then you run `prove` again) or the test is wrong.
- `agree` is refused: tell the person exactly what it says. Do not retry or work around it. Carry on only if they tell you to, and say the cases are still assumed.
- `prove` refuses because the tree is not committed: run `git status`, commit what belongs to your change, and ask the person about any other untracked file. Do not push.
- Exit 3 before the person agreed: say Tesna is unreachable and wait, without listing or drafting cases of your own. Send the list and run `agree` only after `story` or `draft` works. Exit 3 later: keep working, and call nothing proven until `prove` has run.
- Never change, delete, skip or weaken a test to get green. If a case is wrong, say so and let the person decide.

`npx @tesna-dev/cli --help` lists every command.
