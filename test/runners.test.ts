import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Case, judge, parseJUnit, rulesFor } from "../src/prove.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/runners/${name}.xml`, import.meta.url), "utf8");

const PLAYWRIGHT = "npx playwright test {files} --reporter=junit";
const PYTEST = "python -m pytest --junitxml={junit} {files}";

const outcomes = (name: string, command: string) => parseJUnit(fixture(name), undefined, rulesFor(command));

const verdictOf = (name: string, command: string, key: string) => {
  const before = outcomes(name, command);
  const after = new Map([[key, "passed" as const]]);
  const c: Case = { story: "TES-1", title: key, test_key: key };
  return judge([c], before, after)[0];
};

test("Playwright 1.66.0, real output: a thrown error is a crash, an expect failure is a failed check", () => {
  const command = PLAYWRIGHT;
  assert.equal(outcomes("playwright-1.66.0-missing_export", command).get("tes-1.c missing export"), "errored");
  assert.equal(outcomes("playwright-1.66.0-hook", command).get("tes-1.g hook crash"), "errored");
  assert.equal(outcomes("playwright-1.66.0-assertion", command).get("tes-1.d assertion"), "failed");
  assert.equal(outcomes("playwright-1.66.0-assertion", command).get("tes-1.e passes"), "passed");
});

test("Playwright 1.66.0, real output: a file that cannot load reports no test at all, so nothing on the base can be proven", () => {
  for (const name of ["playwright-1.66.0-missing_module", "playwright-1.66.0-syntax"]) assert.equal(outcomes(name, PLAYWRIGHT).size, 0, name);
  assert.equal(verdictOf("playwright-1.66.0-missing_module", PLAYWRIGHT, "tes-1.a import crash").verdict, "no_baseline");
});

test("Playwright 1.58.2, real output: every failure is <failure type=\"FAILURE\">, and the error line tells a crash from an assertion", () => {
  assert.equal(outcomes("playwright-1.58.2-missing_export", PLAYWRIGHT).get("tes-1.c missing export"), "errored");
  assert.equal(outcomes("playwright-1.58.2-hook", PLAYWRIGHT).get("tes-1.g hook crash"), "errored");
  assert.equal(outcomes("playwright-1.58.2-assertion", PLAYWRIGHT).get("tes-1.d assertion"), "failed");
  assert.equal(outcomes("playwright-1.58.2-assertion", PLAYWRIGHT).get("tes-1.e passes"), "passed");
});

test("Playwright: a crash on the base is didn't run before, an assertion failure on the base is proven", () => {
  for (const name of ["playwright-1.66.0-missing_export", "playwright-1.58.2-missing_export"]) {
    const v = verdictOf(name, PLAYWRIGHT, "tes-1.c missing export");
    assert.deepEqual([v.verdict, v.before], ["no_baseline", "errored"], name);
  }
  for (const [name, key] of [["playwright-1.66.0-hook", "tes-1.g hook crash"], ["playwright-1.58.2-hook", "tes-1.g hook crash"]]) assert.equal(verdictOf(name, PLAYWRIGHT, key).verdict, "no_baseline", name);
  for (const name of ["playwright-1.66.0-assertion", "playwright-1.58.2-assertion"]) assert.equal(verdictOf(name, PLAYWRIGHT, "tes-1.d assertion").verdict, "proven", name);
});

test("Playwright files read by another runner's rules keep their old meaning", () => {
  assert.equal(parseJUnit(fixture("playwright-1.58.2-missing_export")).get("tes-1.c missing export"), "failed");
  assert.equal(parseJUnit(fixture("playwright-1.66.0-missing_export"), undefined, rulesFor("npx cypress run")).get("tes-1.c missing export"), "failed");
});

test("pytest 9.2.0, real output: a collection error carries the module's name, never a test's, so the base reports the test as missing", () => {
  for (const name of ["pytest-9.2.0-collect_import", "pytest-9.2.0-missing_name", "pytest-9.2.0-syntax"]) {
    const results = outcomes(name, PYTEST);
    assert.deepEqual([...results.values()], ["errored"], name);
    assert.equal([...results.keys()].some((k) => k.includes("tes_1")), false, name);
  }
  assert.equal(verdictOf("pytest-9.2.0-collect_import", PYTEST, "test_tes_1_a_import_crash").verdict, "no_baseline");
  assert.equal(verdictOf("pytest-9.2.0-missing_name", PYTEST, "test_tes_1_c_missing_name").verdict, "no_baseline");
});

test("pytest 9.2.0, real output: an error while setting up is a crash", () => {
  assert.equal(outcomes("pytest-9.2.0-fixture_error", PYTEST).get("test_tes_1_g_fixture"), "errored");
  assert.equal(verdictOf("pytest-9.2.0-fixture_error", PYTEST, "test_tes_1_g_fixture").verdict, "no_baseline");
});

test("pytest 9.2.0, real output: an exception other than an assertion is written as a failure, and counts as a crash", () => {
  const crashes = [
    ["pytest-9.2.0-import_in_body", "test_tes_1_h_import_in_body"],
    ["pytest-9.2.0-typeerror", "test_tes_1_i_calls_missing_attr"],
    ["pytest-9.2.0-extra", "test_tes_1_o_key_error"],
    ["pytest-9.2.0-extra", "test_tes_1_p_name_error"],
  ];
  for (const [name, key] of crashes) {
    assert.equal(outcomes(name, PYTEST).get(key), "errored", key);
    assert.equal(verdictOf(name, PYTEST, key).verdict, "no_baseline", key);
  }
});

test("pytest 9.2.0, real output: an assertion, however it is written, is a failed check", () => {
  const checks = [
    ["pytest-9.2.0-assertion", "test_tes_1_d_assertion"],
    ["pytest-9.2.0-raises", "test_tes_1_j_raises_assertion_error_explicit"],
    ["pytest-9.2.0-unittest_style", "test_tes_1_k_assert_equal"],
    ["pytest-9.2.0-extra", "test_tes_1_l_pytest_fail"],
    ["pytest-9.2.0-extra", "test_tes_1_m_did_not_raise"],
    ["pytest-9.2.0-extra", "test_tes_1_n_custom_message"],
    ["pytest-9.2.0-extra", "test_tes_1_q_approx"],
  ];
  for (const [name, key] of checks) {
    assert.equal(outcomes(name, PYTEST).get(key), "failed", key);
    assert.equal(verdictOf(name, PYTEST, key).verdict, "proven", key);
  }
  assert.equal(outcomes("pytest-9.2.0-assertion", PYTEST).get("test_tes_1_e_passes"), "passed");
});

test("a command that runs pytest next to Vitest or Playwright still reads each runner's report its own way", () => {
  assert.equal(parseJUnit(fixture("pytest-9.2.0-import_in_body"), undefined, rulesFor(`vitest run && ${PYTEST}`)).get("test_tes_1_h_import_in_body"), "errored");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-assertion"), undefined, rulesFor(`${PLAYWRIGHT} && ${PYTEST}`)).get("test_tes_1_d_assertion"), "failed");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-import_in_body"), undefined, rulesFor("npx vitest run")).get("test_tes_1_h_import_in_body"), "failed");
});
