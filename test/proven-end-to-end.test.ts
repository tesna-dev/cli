import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UNSEEN } from "../src/prove.ts";
import { type Files, withRepo, xml } from "./support/prove-repo.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/runners/${name}`, import.meta.url), "utf8");

const PYTHON = `for a in "$@"; do case "$a" in --junitxml=*) out="\${a#--junitxml=}" ;; esac; done
echo "addopts=$PYTEST_ADDOPTS" >> "$TESNA_LOG"
side=before; [ -f after.flag ] && side=after
cp "report.$side.xml" "$out"
`;

const PLAYWRIGHT = `side=before; [ -f after.flag ] && side=after
cp "report.$side.xml" "$PLAYWRIGHT_JUNIT_OUTPUT_NAME"
[ -n "$TESNA_PLAYWRIGHT_FACTS" ] && [ -f "facts.$side.json" ] && cp "facts.$side.json" "$TESNA_PLAYWRIGHT_FACTS"
echo "reporter=$(basename "$PW_TEST_REPORTER")" >> "$TESNA_LOG"
exit 0
`;

const spec = (name: string) => `import { test } from "node:test";\ntest("${name}", () => {});\n`;

const pytestRepo = (key: string, report: string, extra: Files = {}) => ({
  base: { "tesna.yaml": "project: TES\ntest: python -m pytest --junitxml={junit} {files}\n", "bin/python": PYTHON, "report.before.xml": report, "report.after.xml": xml({ [key]: "passed" }), ...extra },
  head: { "after.flag": "", "tests/test_p.py": "def test_p():\n    pass\n" },
  cases: [{ title: "The discount is applied", test_key: key }],
  path: true,
});

const playwrightRepo = (version: string, group: string, title: string, keep?: { facts?: boolean }) => ({
  base: {
    "tesna.yaml": "project: TES\ntest: npx playwright test {files} --reporter=junit\n",
    "bin/npx": `shift; exec sh "$(dirname "$0")/playwright" "$@"\n`,
    "bin/playwright": PLAYWRIGHT,
    "report.before.xml": fixture(`playwright-${version}-${group}.xml`),
    ...(keep?.facts === false ? {} : { "facts.before.json": fixture(`playwright-${version}-${group}.facts.json`) }),
    "report.after.xml": xml({ [title]: "passed" }),
  },
  head: { "after.flag": "", "tests/a.spec.ts": spec(title) },
  cases: [{ title: "The discount is applied", test_key: title.split(" ")[0] }],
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

for (const [key, why] of [
  ["test_tes_1_p5_unittest_setup", "a unittest setUp that raises"],
  ["test_tes_1_u13_body_passes_cleanup_raises", "a body that passes and a cleanup that raises"],
  ["test_tes_1_u1_unittest_teardown", "a tearDown that raises"],
] as const) {
  test(`pytest end to end, real report: ${why} on the base is never proven, with the traceback style forced for Tesna's own runs`, async () => {
    const report = fixture(key === "test_tes_1_p5_unittest_setup" ? "pytest-9.2.0-phases.xml" : "pytest-9.2.0-unit.xml");
    await withRepo(pytestRepo(key, report), async ({ prove, uploads, log }) => {
      const { code, stdout } = await prove();
      neverProven(code, stdout, uploads);
      assert.match(stdout, /✗ didn't run before/);
      assert.ok((await log()).every((l) => /^addopts=(?:.* )?--tb=short$/.test(l)));
    });
  });
}

test("pytest end to end, real report: a body that raises on the base is proven when it passes with the change", async () => {
  await withRepo(pytestRepo("test_tes_1_u3_unittest_body_key_error", fixture("pytest-9.2.0-unit.xml")), async ({ prove, uploads }) => {
    const { code, stdout } = await prove();
    assert.equal(code, 0);
    assert.match(stdout, /✓ proven/);
    assert.deepEqual(uploads[0].results.map((r) => [r.status, r.proof]), [["passed", "proven"]]);
  });
});

test("pytest end to end: a traceback style the user's own options keep is never proven, and the line says why", async () => {
  await withRepo(pytestRepo("test_tes_1_u3_unittest_body_key_error", fixture("pytest-9.2.0-unit-tb_long.xml")), async ({ prove, uploads }) => {
    const { code, stdout } = await prove(["--json"]);
    assert.equal(code, 1);
    assert.equal(JSON.parse(stdout).verdicts[0].verdict, "no_baseline");
    assert.ok(JSON.parse(stdout).verdicts[0].message.endsWith(UNSEEN.pytest));
    assert.notEqual(uploads[0].results[0].status, "passed");
  });
});

test("pytest end to end: the pytest options already in the environment are kept, and a --tb in the command is replaced", async () => {
  const base = pytestRepo("test_tes_1_u3_unittest_body_key_error", fixture("pytest-9.2.0-unit.xml"), { "tesna.yaml": "project: TES\ntest: python -m pytest --tb=long --junitxml={junit} {files}\n" });
  const before = process.env.PYTEST_ADDOPTS;
  process.env.PYTEST_ADDOPTS = "-q --tb=no";
  try {
    await withRepo(base, async ({ prove, log }) => {
      const { code } = await prove();
      assert.equal(code, 0);
      assert.ok((await log()).every((l) => l === "addopts=-q --tb=no --tb=short"));
    });
  } finally {
    if (before === undefined) delete process.env.PYTEST_ADDOPTS;
    else process.env.PYTEST_ADDOPTS = before;
  }
});

for (const version of ["1.66.0", "1.58.2"]) {
  test(`Playwright ${version} end to end, real run: a beforeEach above the test fails and an afterEach below it also fails, so the body never ran and nothing is proven`, async () => {
    const title = "tes-1.c1 beforeEach and afterEach both fail";
    await withRepo(playwrightRepo(version, "hooks", title), async ({ prove, uploads, log }) => {
      const { code, stdout } = await prove();
      neverProven(code, stdout, uploads);
      assert.match(stdout, /✗ didn't run before/);
      assert.ok((await log()).every((l) => l === "reporter=reporter.mjs"));
    });
  });

  test(`Playwright ${version} end to end, real run: a body that passes and an afterEach that fails is never proven`, async () => {
    await withRepo(playwrightRepo(version, "below", "tes-1.d2 body passes and afterEach below fails"), async ({ prove, uploads }) => {
      const { code, stdout } = await prove();
      neverProven(code, stdout, uploads);
    });
  });

  test(`Playwright ${version} end to end, real run: a body that fails its own check on the base is proven when it passes with the change`, async () => {
    await withRepo(playwrightRepo(version, "other_file", "tes-1.o3 assertion in a helper above in the same file"), async ({ prove, uploads }) => {
      const { code, stdout } = await prove();
      assert.equal(code, 0);
      assert.match(stdout, /✓ proven/);
      assert.deepEqual(uploads[0].results.map((r) => [r.status, r.proof]), [["passed", "proven"]]);
    });
  });

  test(`Playwright ${version} end to end, real run: with no facts the same body failure is never proven, and the way to let Tesna see it is in the message`, async () => {
    await withRepo(playwrightRepo(version, "other_file", "tes-1.o3 assertion in a helper above in the same file", { facts: false }), async ({ prove, uploads }) => {
      const { code, stdout } = await prove(["--json"]);
      assert.equal(code, 1);
      const result = JSON.parse(stdout);
      assert.equal(result.verdicts[0].verdict, "no_baseline");
      assert.ok(result.verdicts[0].message.endsWith(UNSEEN.playwright));
      assert.notEqual(uploads[0].results[0].status, "passed");
    });
  });
}
