import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, labelOf, type Outcome, rerunCommand, rerunSilent, runsTesna, settle, summaryMarkdown } from "../src/prove.ts";
import { configFlags, workflowFlags } from "../src/tamper.ts";
import { renderReport } from "../src/report.ts";
import { type Files, withRepo, xml } from "./support/prove-repo.ts";

const RUNNER = `side=before; [ -f after.flag ] && side=after
out=$1; shift
echo "$side $*" >> "$TESNA_LOG"
n=$(cat .count 2>/dev/null || echo 0); echo $((n+1)) > .count
if [ "$n" -gt 0 ] && [ -f silent.flag ]; then exit 1; fi
cp "report.$side.xml" "$out"
`;

const SAVE = { title: "SAVE10 takes 10% off the price", test_key: "tes-1.save" };
const DYNAMIC = { title: "Expired codes are rejected", test_key: "tes-1.dynamic" };

const spec = (...names: string[]) => `import { test } from "node:test";\n${names.map((n) => `test("${n}", () => {});`).join("\n")}\n`;

const files = (extra: Files = {}, yaml = "project: TES\ntest: sh run.sh {junit} {files}\n"): Files => ({
  "tesna.yaml": yaml,
  "run.sh": RUNNER,
  "report.before.xml": xml({ "tes-1.save SAVE10": "failed", "tes-1.dynamic expired": "failed" }),
  "report.after.xml": xml({ "tes-1.save SAVE10": "passed", "tes-1.dynamic expired": "passed" }),
  "lib.js": "export const rate = () => 0;\n",
  ...extra,
});

const headOf = (extra: Files = {}): Files => ({ "after.flag": "", "lib.js": "export const rate = () => 10;\n", ...extra });

test("a run again that writes no report is never agreement: the first run's report is not read a second time", async () => {
  await withRepo({ base: files({ "silent.flag": "" }), head: headOf({ "a.test.js": spec("tes-1.save SAVE10") }), cases: [SAVE] }, async ({ prove, uploads }) => {
    const { code, stdout } = await prove();
    assert.equal(code, 1);
    assert.match(stdout, /~ no rerun result +SAVE10 takes 10% off the price +failed 1\/3 → passed 1\/3 +not proven\n/);
    assert.doesNotMatch(stdout, /proven +SAVE10/);
    assert.equal(uploads[0].results[0].proof, "flaky");
    assert.notEqual(uploads[0].results[0].status, "passed");
  });
});

test("a run again that reported nothing gets its own words, not the ones for a test that gave different results", async () => {
  await withRepo({ base: files({ "silent.flag": "" }), head: headOf({ "a.test.js": spec("tes-1.save SAVE10") }), cases: [SAVE] }, async ({ prove, uploads }) => {
    const { stdout } = await prove();
    assert.match(stdout, /\nNext:\n {2}1 gave no result when run again: the run wrote no report, so check the test command for a crash, a failing step before the tests or too little memory, then run prove again\n/);
    assert.doesNotMatch(stdout, /same result every time|different results/);
    assert.equal(uploads[0].results[0].message, "tesna prove: not proven: a run again reported nothing for it, so it was not compared (failed 1/3 → passed 1/3)");
    const { stdout: json } = await prove(["--json"]);
    assert.equal(JSON.parse(json).verdicts[0].message, "A run again reported nothing for this test, so it could not be compared with the first.");
  });
});

test("when no test file changed, the proven cases are rerun in the files that hold them, not in the whole suite", async () => {
  const base = files({ "a.test.js": spec("tes-1.save SAVE10"), "b.test.js": spec("other things") });
  await withRepo({ base, head: headOf(), cases: [SAVE] }, async ({ prove, log }) => {
    const { code, stdout } = await prove();
    assert.equal(code, 0);
    assert.match(stdout, /✓ proven +SAVE10 takes 10% off the price +failed 3\/3 → passed 3\/3\n/);
    assert.doesNotMatch(stdout, /ran once/);
    const lines = await log();
    assert.deepEqual(lines.slice(0, 2), ["before ", "after "]);
    assert.deepEqual(lines.slice(2), ["before a.test.js", "after a.test.js", "before a.test.js", "after a.test.js"]);
  });
});

test("when no test file holds a proven case, nothing is rerun, the row shows one run, and one line says why", async () => {
  const base = files({ "a.test.js": spec("other things") });
  await withRepo({ base, head: headOf(), cases: [SAVE] }, async ({ prove, log }) => {
    const { code, stdout, stderr } = await prove();
    assert.equal(code, 0);
    assert.match(stdout, /✓ proven +SAVE10 takes 10% off the price +failed → passed\n/);
    assert.doesNotMatch(stdout, /\d\/3/);
    assert.match(stdout, /\nThe proven test case ran once and was not run again to check it is stable: no test file holding the key or title was found\.\n/);
    assert.doesNotMatch(stderr, /again to check they are stable/);
    assert.equal((await log()).length, 2);
    const { stdout: json } = await prove(["--json"]);
    assert.deepEqual(JSON.parse(json).notes, ["The proven test case ran once and was not run again to check it is stable: no test file holding the key or title was found."]);
    assert.equal("runs" in JSON.parse(json).verdicts[0], false);
  });
});

test("a test command without {files} is never rerun, because a rerun would run every test", async () => {
  const base = files({}, "project: TES\ntest: sh run.sh {junit}\n");
  await withRepo({ base, head: headOf({ "a.test.js": spec("tes-1.save SAVE10") }), cases: [SAVE] }, async ({ prove, log }) => {
    const { stdout } = await prove();
    assert.match(stdout, /failed → passed\n/);
    assert.match(stdout, /\nThe proven test case ran once and was not run again to check it is stable: the test command in tesna\.yaml has no \{files\}, so another run would run every test\.\n/);
    assert.equal((await log()).length, 2);
  });
});

test("a case whose file cannot be found keeps one run while the others are rerun, and the note names it", async () => {
  const base = files({ "a.test.js": spec("tes-1.save SAVE10") });
  await withRepo({ base, head: headOf(), cases: [SAVE, DYNAMIC] }, async ({ prove, log }) => {
    const { stdout } = await prove();
    assert.match(stdout, /✓ proven +SAVE10 takes 10% off the price +failed 3\/3 → passed 3\/3\n/);
    assert.match(stdout, /✓ proven +Expired codes are rejected +failed → passed\n/);
    assert.match(stdout, /\ntes-1\.dynamic ran once and was not run again to check it is stable: no test file holding the key or title was found\.\n/);
    assert.deepEqual((await log()).slice(2, 4), ["before a.test.js", "after a.test.js"]);
  });
});

test("a case whose key is in no changed file is rerun with the changed files, which are what ran the first time", async () => {
  await withRepo({ base: files(), head: headOf({ "a.test.js": spec("other things") }), cases: [SAVE] }, async ({ prove, log }) => {
    const { stdout } = await prove();
    assert.match(stdout, /✓ proven +SAVE10 takes 10% off the price +failed 3\/3 → passed 3\/3\n/);
    assert.doesNotMatch(stdout, /ran once/);
    assert.deepEqual((await log()).slice(2, 4), ["before a.test.js", "after a.test.js"]);
  });
});

test("when test files changed, the runs again use those files, never only a helper that holds the key", async () => {
  const head = headOf({ "tests/keys.ts": 'export const SAVE = "tes-1.save SAVE10";\n', "tests/a.spec.ts": 'import { test } from "node:test";\nimport { SAVE } from "./keys";\ntest(SAVE, () => {});\n' });
  await withRepo({ base: files(), head, cases: [SAVE] }, async ({ prove, log }) => {
    const { code, stdout } = await prove();
    assert.equal(code, 0);
    assert.match(stdout, /✓ proven +SAVE10 takes 10% off the price +failed 3\/3 → passed 3\/3\n/);
    assert.doesNotMatch(stdout, /ran once/);
    const lines = await log();
    assert.deepEqual(lines.slice(0, 2), ["before tests/a.spec.ts tests/keys.ts", "after tests/a.spec.ts tests/keys.ts"]);
    for (const line of lines.slice(2)) assert.match(line, /^(?:before|after) tests\/a\.spec\.ts tests\/keys\.ts$/);
  });
});

const PLAYWRIGHT = `echo "$*" >> "$TESNA_LOG"
case " $* " in *" --retries=0 "*) mode=strict ;; *) mode=retry ;; esac
side=before; [ -f after.flag ] && side=after
cp "report.$side.$mode.xml" "$PLAYWRIGHT_JUNIT_OUTPUT_FILE"
`;

test("Playwright retries are off on the runs again, so a test that fails and then passes on a retry is flaky, and the first run is left alone", async () => {
  const base = {
    "tesna.yaml": "project: TES\ntest: playwright test {files} --reporter=junit\n",
    "bin/playwright": PLAYWRIGHT,
    "report.before.retry.xml": xml({ "tes-1.save SAVE10": "failed" }),
    "report.before.strict.xml": xml({ "tes-1.save SAVE10": "failed" }),
    "report.after.retry.xml": xml({ "tes-1.save SAVE10": "passed" }),
    "report.after.strict.xml": xml({ "tes-1.save SAVE10": "failed" }),
  };
  await withRepo({ base, head: headOf({ "a.spec.ts": spec("tes-1.save SAVE10") }), cases: [SAVE], path: true }, async ({ prove, log }) => {
    const { code, stdout } = await prove();
    assert.equal(code, 1);
    assert.match(stdout, /~ flaky +SAVE10 takes 10% off the price +failed 3\/3 → passed 1\/3 +not proven\n {6}Run 2 of 3 with your change failed:\n {6}expected 10, got 0\n/);
    const lines = await log();
    assert.deepEqual(lines.map((l) => l.includes("--retries=0")), [false, false, true, true, true, true]);
    assert.equal(lines[0], "test a.spec.ts --reporter=junit");
  });
});

test("the retries flag goes after the Playwright command, replaces one the command already has, and leaves other runners alone", () => {
  assert.equal(rerunCommand("npx playwright test {files} --reporter=junit"), "npx playwright test --retries=0 {files} --reporter=junit");
  assert.equal(rerunCommand("npx playwright test {files} --retries=2 --reporter=junit"), "npx playwright test --retries=0 {files} --reporter=junit");
  assert.equal(rerunCommand("vitest run {files} && playwright test {files}"), "vitest run {files} && playwright test --retries=0 {files}");
  assert.equal(rerunCommand("npx playwright test {files} --reporter=junit --retries=$RETRIES"), "npx playwright test --retries=0 {files} --reporter=junit");
  assert.equal(rerunCommand('npx playwright test {files} --retries "$RETRIES" --reporter=junit'), "npx playwright test --retries=0 {files} --reporter=junit");
  assert.equal(rerunCommand("npx playwright test {files} --retries 3 --reporter=junit"), "npx playwright test --retries=0 {files} --reporter=junit");
  assert.equal(rerunCommand("npx playwright@1.58.2 test {files} --reporter=junit"), "npx playwright@1.58.2 test --retries=0 {files} --reporter=junit");
  assert.equal(rerunCommand("npx --yes playwright@latest test {files}"), "npx --yes playwright@latest test --retries=0 {files}");
  for (const command of ["npx vitest run {files}", "python -m pytest {files}", "node --test {files}", "npm run e2e {files}"]) assert.equal(rerunCommand(command), command);
});

test("a whole-line comment that mentions tesna prove does not make a file a Tesna workflow, and a # inside a command never hides one", () => {
  assert.equal(runsTesna("steps:\n  # run tesna prove here later\n  - run: npm test"), false);
  assert.equal(runsTesna("steps:\n  - run: |\n      # tesna prove\n      npm test"), false);
  assert.equal(runsTesna('steps:\n  - run: echo "build #1" && npx tesna prove'), true);
  assert.equal(runsTesna("steps:\n  - run: echo build #1 && tesna prove"), true);
  assert.equal(runsTesna("steps:\n  - uses: tesna-dev/cli@v0 # on every pull request"), true);
  assert.equal(runsTesna("steps:\n  - run: tesna prove # on every pull request"), true);
  assert.equal(runsTesna("steps:\n  # the step below checks things\n  - uses: tesna-dev/cli@v0"), true);
});

const WORKFLOW = (extra: string) => `name: CI\non: pull_request\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n${extra}`;

test("a branch that only adds a comment about tesna prove to a workflow is not flagged", async () => {
  const base = files({ ".github/workflows/ci.yml": WORKFLOW("") });
  await withRepo({ base, head: headOf({ "a.test.js": spec("tes-1.save SAVE10"), ".github/workflows/ci.yml": WORKFLOW("      # tesna prove goes here later\n") }), cases: [SAVE] }, async ({ prove }) => {
    const { stdout } = await prove(["--json"]);
    assert.equal("flags" in JSON.parse(stdout), false);
  });
});

const CONFIG = (lines: string) => `project: TES\ntest: sh run.sh {junit} {files}\n${lines}`;

for (const [key, was, now] of [
  ["test", "project: TES\ntest: sh run.sh {junit} {files}\n", "project: TES\ntest: sh run.sh {junit} {files} --also\n"],
  ["tests", CONFIG(""), CONFIG('tests: "**/*.test.js **/*.check.js"\n')],
  ["install", CONFIG("install: true\n"), CONFIG("install: 'true && true'\n")],
] as const) {
  test(`a branch that changes ${key} in tesna.yaml is flagged for tesna.yaml, and the exit code stays what the verdicts say`, async () => {
    await withRepo({ base: files({}, was), head: headOf({ "tesna.yaml": now, "a.test.js": spec("tes-1.save SAVE10") }), cases: [SAVE] }, async ({ prove }) => {
      const { code, stdout } = await prove(["--json"]);
      assert.equal(code, 0);
      assert.deepEqual(JSON.parse(stdout).flags, [{ kind: "config_changed", file: "tesna.yaml", detail: `${key} changed here: read it before you trust this result` }]);
    });
  });
}

test("a branch that changes other keys in tesna.yaml, or only a comment, is not flagged", async () => {
  const was = CONFIG("env: Web\n");
  const now = "project: TES\ntest: sh run.sh {junit} {files} # the runner\nenv: Staging\n";
  await withRepo({ base: files({}, was), head: headOf({ "tesna.yaml": now, "a.test.js": spec("tes-1.save SAVE10") }), cases: [SAVE] }, async ({ prove }) => {
    const { stdout } = await prove(["--json"]);
    assert.equal("flags" in JSON.parse(stdout), false);
  });
});

test("at 80 columns the flags for a workflow and for tesna.yaml keep their whole sentence", () => {
  const flags = [...workflowFlags([".github/workflows/tesna.yml"]), ...configFlags([{ file: "tesna.yaml", keys: ["test", "tests", "install"] }])];
  const verdict = { story: "TES-1", title: "SAVE10", test_key: "tes-1.save", verdict: "proven" as const, before: "failed" as const, after: "passed" as const };
  const text = renderReport({ commit: "abc1234def", stories: ["TES-1"], verdicts: [verdict], flags }, { color: false, width: 80 });
  assert.equal(text.split("\n").filter((l) => /^ {6}\S/.test(l) && l.includes("trust")).every((l) => l.endsWith("before you trust this result")), true);
  assert.equal(text.split("\n").filter((l) => l.endsWith("before you trust this result")).length, 2);
  for (const f of flags) assert.ok(f.detail.length <= 74, f.detail);
});

const provenCase = () => judge([{ story: "TES-1", story_title: "Discount codes", title: "SAVE10 takes 10% off the price", test_key: "tes-1.save" }], new Map([["tes-1.save", "failed" as const]]), new Map([["tes-1.save", "passed" as const]]));
const reran = (before: (Outcome | "missing")[], after: (Outcome | "missing")[]) => {
  const side = (os: (Outcome | "missing")[]) => os.map((o) => new Map<string, Outcome>(o === "missing" ? [] : [["tes-1.save", o]]));
  return settle(provenCase(), { before: side(before), after: side(after) });
};

test("a case is silent only when every run that reported agreed with the first and another reported nothing", () => {
  const silent = (before: (Outcome | "missing")[], after: (Outcome | "missing")[]) => rerunSilent(reran(before, after)[0]);
  assert.equal(silent(["missing", "missing"], ["missing", "missing"]), true);
  assert.equal(silent(["failed", "missing"], ["passed", "passed"]), true);
  assert.equal(silent(["failed", "failed"], ["passed", "passed"]), false);
  assert.equal(silent(["passed", "missing"], ["passed", "passed"]), false);
  assert.equal(silent(["failed", "failed"], ["failed", "missing"]), false);
});

test("the comment and the upload message say a silent run again was not compared, and a run that differs still says flaky", () => {
  const [silent] = reran(["missing", "missing"], ["passed", "missing"]);
  const [differs] = reran(["passed", "failed"], ["passed", "passed"]);
  const markdown = summaryMarkdown({ commit: "abc1234def", stories: ["TES-1"], verdicts: [silent], notes: ["The proven test case ran once and was not run again to check it is stable: no test file holding the key or title was found."] });
  assert.match(markdown, /\| ❌ \| TES-1 Discount codes \| SAVE10 takes 10% off the price \| not proven: a run again reported nothing for it, so it was not compared \(failed 1\/3 → passed 2\/3\) \|\n/);
  assert.match(markdown, /\n\nThe proven test case ran once and was not run again to check it is stable: no test file holding the key or title was found\.\n\n/);
  assert.equal(labelOf(differs), "flaky: it gave different results when run again, so it is not proven");
  assert.equal(differs.message, undefined);
  assert.equal(silent.message, "A run again reported nothing for this test, so it could not be compared with the first.");
});

test("a run with your change that failed on a run again shows that run's failure on the flaky row", () => {
  const afterFailures = [new Map<string, string>(), new Map([["tes-1.save", "expected 10, got 0"]])];
  const side = (os: Outcome[]) => os.map((o) => new Map<string, Outcome>([["tes-1.save", o]]));
  const [v] = settle(provenCase(), { before: side(["failed", "failed"]), after: side(["passed", "failed"]), afterFailures });
  assert.equal(v.verdict, "flaky");
  assert.equal(v.message, "Run 3 of 3 with your change failed:\nexpected 10, got 0");
});
