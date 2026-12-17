import assert from "node:assert/strict";
import { test } from "node:test";
import { ADVICE } from "../src/prove.ts";
import { type Files, withRepo, xml } from "./support/prove-repo.ts";

const RUNNER = `for a in "$@"; do case "$a" in --junitxml=*) out="\${a#--junitxml=}" ;; esac; done
side=before; [ -f after.flag ] && side=after
echo "addopts=$PYTEST_ADDOPTS" >> "$TESNA_LOG"
echo "reporter=$(basename "$PW_TEST_REPORTER") preload=$NODE_OPTIONS notes=$TESNA_PLAYWRIGHT_UNHANDLED" >> "$TESNA_LOG"
cp "report.$side.xml" "\${out:-$PLAYWRIGHT_JUNIT_OUTPUT_NAME}"
[ -n "$TESNA_PLAYWRIGHT_FACTS" ] && [ -f "facts.$side.json" ] && cp "facts.$side.json" "$TESNA_PLAYWRIGHT_FACTS"
exit 0
`;

const pytest = (cases: string) => `<testsuites name="pytest tests"><testsuite name="pytest">${cases}</testsuite></testsuites>`;
const failure = (name: string, where: string) => pytest(`<testcase classname="tests.test_p" name="${name}"><failure message="boom">tests/test_p.py:5: in ${where}\n    raise KeyError('x')\nE   KeyError: 'x'</failure></testcase>`);
const longStyle = (name: string) => pytest(`<testcase classname="tests.test_p" name="${name}"><failure message="assert 100 == 90">def ${name}():\n&gt;       assert 100 == 90\nE       assert 100 == 90\n\ntests/test_p.py:5: AssertionError</failure></testcase>`);

const repo = (command: string, before: string, extra: Files = {}, after = xml({ test_p: "passed" })) => ({
  base: { "tesna.yaml": `project: TES\ntest: ${command}\n`, "bin/run-tests": RUNNER, "bin/make": RUNNER, "bin/python": RUNNER, "bin/npx": `shift; exec sh "$(dirname "$0")/run-tests" "$@"\n`, "report.before.xml": before, "report.after.xml": after, ...extra },
  head: { "after.flag": "", "tests/test_p.py": "def test_p():\n    pass\n", "tests/a.spec.ts": "export {};\n" },
  cases: [{ title: "The discount is applied", test_key: "test_p" }],
  path: true,
});

const neverProven = (code: number, stdout: string, uploads: { results: { status: string; proof?: string }[] }[]) => {
  assert.equal(code, 1);
  assert.doesNotMatch(stdout, /✓ proven/);
  assert.equal(uploads.length, 1);
  for (const r of uploads[0].results) {
    assert.notEqual(r.status, "passed");
    assert.notEqual(r.proof, "proven");
  }
};

for (const command of ["python -m pytest --junitxml={junit} {files}", "run-tests --junitxml={junit} {files}", "make test --junitxml={junit} {files}"]) {
  test(`pytest end to end, ${command.split(" ")[0]}: a setUp that raises on the base is never proven, and the traceback style is short whatever the command is called`, async () => {
    await withRepo(repo(command, failure("test_p", "setUp")), async ({ prove, uploads, log }) => {
      const { code, stdout } = await prove();
      neverProven(code, stdout, uploads);
      assert.match(stdout, /✗ didn't run before/);
      assert.ok((await log()).filter((l) => l.startsWith("addopts=")).every((l) => /^addopts=(?:.* )?--tb=short$/.test(l)));
    });
  });

  test(`pytest end to end, ${command.split(" ")[0]}: a body that raises on the base is proven when it passes with the change`, async () => {
    await withRepo(repo(command, failure("test_p", "test_p")), async ({ prove, uploads }) => {
      const { code, stdout } = await prove();
      assert.equal(code, 0);
      assert.match(stdout, /✓ proven/);
      assert.deepEqual(uploads[0].results.map((r) => [r.status, r.proof]), [["passed", "proven"]]);
    });
  });
}

test("pytest end to end: the pytest options already in the environment are kept, and a --tb in the command is replaced", async () => {
  const before = process.env.PYTEST_ADDOPTS;
  process.env.PYTEST_ADDOPTS = "-q --tb=no";
  try {
    await withRepo(repo("python -m pytest --tb=long --junitxml={junit} {files}", failure("test_p", "test_p")), async ({ prove, log }) => {
      const { code } = await prove();
      assert.equal(code, 0);
      assert.ok((await log()).filter((l) => l.startsWith("addopts=")).every((l) => l === "addopts=-q --tb=no --tb=short"));
    });
  } finally {
    if (before === undefined) delete process.env.PYTEST_ADDOPTS;
    else process.env.PYTEST_ADDOPTS = before;
  }
});

test("pytest end to end: a failure Tesna cannot read the start of is never proven, and its row says one true thing and one action, whole at 80 columns", async () => {
  await withRepo(repo("run-tests --junitxml={junit} {files}", longStyle("test_p")), async ({ prove, uploads }) => {
    const { code, stdout } = await prove([], 80);
    neverProven(code, stdout, uploads);
    assert.match(stdout, /Without your change the test failed:/);
    assert.doesNotMatch(stdout, /errored before it could check anything/);
    assert.doesNotMatch(stdout, /…/);
    const row = stdout.slice(stdout.indexOf("  ✗"), stdout.indexOf("\n\n", stdout.indexOf("  ✗")));
    assert.equal(row.split("\n").filter((l) => l.length > 80).length, 0);
    assert.ok(stdout.replace(/\s+/g, " ").includes(ADVICE.pytest));
    const json = JSON.parse((await prove(["--json"])).stdout);
    assert.equal(json.verdicts[0].advice, ADVICE.pytest);
  });
});

const PLAYWRIGHT_FAILURE = `<testsuites><testsuite name="a.spec.ts" hostname="chromium"><testcase name="tes-1.p one" classname="a.spec.ts"><failure message="a.spec.ts:3:5 tes-1.p one" type="FAILURE">a.spec.ts:3:5 › tes-1.p one\n\n Error: boom</failure></testcase></testsuite></testsuites>`;
const FACTS = (...attempt: boolean[]) => JSON.stringify({ "chromium\u0001a.spec.ts\u0001tes-1.p one": [attempt] });
const playwright = (extra: Files) => ({
  ...repo("npx playwright test {files} --reporter=junit", PLAYWRIGHT_FAILURE, extra, xml({ "tes-1.p one": "passed" })),
  cases: [{ title: "The discount is applied", test_key: "tes-1.p" }],
});

test("Playwright end to end: a failure whose facts say the body ran and raised is proven, and Tesna asks for the facts with a CommonJS reporter and a preload", async () => {
  await withRepo(playwright({ "facts.before.json": FACTS(true, true, true) }), async ({ prove, uploads, log }) => {
    const { code, stdout } = await prove();
    assert.equal(code, 0);
    assert.match(stdout, /✓ proven/);
    assert.deepEqual(uploads[0].results.map((r) => [r.status, r.proof]), [["passed", "proven"]]);
    const seen = (await log()).filter((l) => l.startsWith("reporter="));
    assert.ok(seen.every((l) => /^reporter=reporter\.cjs preload=(?:.* )?--require ".*preload\.cjs" notes=.*unhandled\.log$/.test(l)));
  });
});

test("Playwright end to end: a failure whose facts say a hook, a fixture or an unattributed error was involved is never proven", async () => {
  for (const attempt of [[false, true, true], [true, false, true], [false, false, true]]) {
    await withRepo(playwright({ "facts.before.json": FACTS(...attempt) }), async ({ prove, uploads }) => {
      const { code, stdout } = await prove(["--json"]);
      neverProven(code, stdout, uploads);
      const verdict = JSON.parse(stdout).verdicts[0];
      assert.equal(verdict.verdict, "no_baseline");
      assert.equal(verdict.advice, ADVICE.playwright);
    });
  }
});

test("Playwright end to end: a failure from a worker that never loaded Tesna's script is never proven, and the row names NODE_OPTIONS and says to append to it", async () => {
  await withRepo(playwright({ "facts.before.json": FACTS(true, true, false) }), async ({ prove, uploads }) => {
    const { code, stdout } = await prove(["--json"]);
    neverProven(code, stdout, uploads);
    const verdict = JSON.parse(stdout).verdicts[0];
    assert.equal(verdict.verdict, "no_baseline");
    assert.equal(verdict.advice, ADVICE.preload);
    assert.match(verdict.advice, /NODE_OPTIONS="\$NODE_OPTIONS --max-old-space-size=4096"/);
  });
});

test("Playwright end to end: with no facts at all a failure is never proven, and the way to let Tesna see is in the row", async () => {
  await withRepo(playwright({}), async ({ prove, uploads }) => {
    const { code, stdout } = await prove(["--json"]);
    neverProven(code, stdout, uploads);
    assert.equal(JSON.parse(stdout).verdicts[0].advice, ADVICE.blind);
  });
});
