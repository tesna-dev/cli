import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Case, judge, parseJUnit, rulesFor } from "../src/prove.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/runners/${name}.xml`, import.meta.url), "utf8");

const PLAYWRIGHT = "npx playwright test {files} --reporter=junit";
const PYTEST = "python -m pytest --junitxml={junit} {files}";
const VERSIONS = ["1.66.0", "1.58.2"];

const outcomes = (name: string, command: string) => parseJUnit(fixture(name), undefined, rulesFor(command));

const verdictOf = (name: string, command: string, key: string) => {
  const before = outcomes(name, command);
  const after = new Map([[key, "passed" as const]]);
  const c: Case = { story: "TES-1", title: key, test_key: key };
  return judge([c], before, after)[0];
};

const read = (name: string, command: string, keys: string[], want: "failed" | "errored") => {
  for (const key of keys) {
    assert.equal(outcomes(name, command).get(key), want, `${name}: ${key}`);
    assert.equal(verdictOf(name, command, key).verdict, want === "failed" ? "proven" : "no_baseline", `${name}: ${key}`);
  }
};

const BODY_CHECKS = [
  "tes-1.b1 click timeout",
  "tes-1.b2 fill timeout",
  "tes-1.b3 textContent timeout",
  "tes-1.b4 test timeout",
  "tes-1.b5 node assert",
  "tes-1.b6 chai",
  "tes-1.b7 custom matcher",
  "tes-1.b8 expect locator timeout",
  "tes-1.b11 expect toBe",
  "tes-1.b13 expect with a custom message",
  "tes-1.b14 expect split over two lines",
  "tes-1.b15 custom message and split over two lines",
];

const BEFORE_THE_BODY = [
  "tes-1.h1 beforeEach throw",
  "tes-1.h2 beforeEach click timeout",
  "tes-1.h3 beforeEach expect",
  "tes-1.h4 beforeEach node assert",
  "tes-1.h5 beforeEach test timeout",
  "tes-1.h6 beforeAll throw",
  "tes-1.h7 beforeAll click timeout",
  "tes-1.h8 beforeAll expect",
  "tes-1.f1 fixture throw",
  "tes-1.f2 fixture click timeout",
  "tes-1.f3 fixture expect",
  "tes-1.f4 fixture test timeout",
  "tes-1.f5 fixture node assert",
  "tes-1.a1 afterEach throw",
];

test("Playwright 1.66.0 and 1.58.2, real output: a timeout, an assertion or an expect inside the test body is a failed check, whichever library raised it", () => {
  for (const version of VERSIONS) read(`playwright-${version}-body`, PLAYWRIGHT, BODY_CHECKS, "failed");
});

test("Playwright 1.66.0 and 1.58.2, real output: a thrown error that is not an assertion or a timeout reads as didn't run before, even in the test body", () => {
  for (const version of VERSIONS) read(`playwright-${version}-body`, PLAYWRIGHT, ["tes-1.b9 plain throw", "tes-1.b10 type error"], "errored");
});

test("Playwright 1.66.0 and 1.58.2, real output: any error, assertion or timeout raised in a hook or fixture above the test, in the same file, is didn't run before", () => {
  for (const version of VERSIONS) {
    read(`playwright-${version}-hooks`, PLAYWRIGHT, BEFORE_THE_BODY, "errored");
    assert.equal(outcomes(`playwright-${version}-hooks`, PLAYWRIGHT).get("tes-1.h6b beforeAll throw second"), "skipped");
  }
});

test("Playwright 1.66.0 and 1.58.2, real output: the outermost frame of the stack tells a fixture in another file from a helper the test calls", () => {
  for (const version of VERSIONS) {
    read(`playwright-${version}-other_file`, PLAYWRIGHT, ["tes-1.o1 assertion in a fixture in another file", "tes-1.o4 assertion in a fixture below the test line", "tes-1.o5 click timeout in a fixture below the test line", "tes-1.o6 test timeout in a fixture below the test line"], "errored");
    read(`playwright-${version}-other_file`, PLAYWRIGHT, ["tes-1.o2 assertion in a helper in another file", "tes-1.o3 assertion in a helper above in the same file"], "failed");
  }
});

test("Playwright 1.66.0 and 1.58.2, real output: a browser that did not launch, and a hook written below the test that times out, are didn't run before", () => {
  for (const version of VERSIONS) {
    read(`playwright-${version}-other_file`, PLAYWRIGHT, ["tes-1.o7 browser launch timeout in the body"], "errored");
    read(`playwright-${version}-hook_below`, PLAYWRIGHT, ["tes-1.h9 beforeEach test timeout declared below the test"], "errored");
  }
});

test("Playwright 1.66.0 and 1.58.2, real output: a file that cannot load reports no test at all, so nothing on the base can be proven", () => {
  for (const name of ["playwright-1.66.0-missing_module", "playwright-1.66.0-syntax", "playwright-1.66.0-load_throw", "playwright-1.58.2-load_throw"]) assert.equal(outcomes(name, PLAYWRIGHT).size, 0, name);
  assert.equal(verdictOf("playwright-1.66.0-missing_module", PLAYWRIGHT, "tes-1.a import crash").verdict, "no_baseline");
  assert.equal(verdictOf("playwright-1.58.2-load_throw", PLAYWRIGHT, "tes-1.l1 load throw").verdict, "no_baseline");
});

test("Playwright 1.66.0, real output: a thrown error is a crash, an expect failure is a failed check", () => {
  assert.equal(outcomes("playwright-1.66.0-missing_export", PLAYWRIGHT).get("tes-1.c missing export"), "errored");
  assert.equal(outcomes("playwright-1.66.0-hook", PLAYWRIGHT).get("tes-1.g hook crash"), "errored");
  assert.equal(outcomes("playwright-1.66.0-assertion", PLAYWRIGHT).get("tes-1.d assertion"), "failed");
  assert.equal(outcomes("playwright-1.66.0-assertion", PLAYWRIGHT).get("tes-1.e passes"), "passed");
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
  assert.equal(parseJUnit(fixture("playwright-1.58.2-hooks"), undefined, rulesFor("npx vitest run")).get("tes-1.h3 beforeEach expect"), "failed");
});

test("Playwright 1.66.0 and 1.58.2, real output: with retries on, a test that fails and then passes is written as a plain pass, and with --retries=0 it is a failure", () => {
  for (const version of VERSIONS) {
    assert.equal(outcomes(`playwright-${version}-retries_default`, PLAYWRIGHT).get("tes-1.r1 passes on the second attempt"), "passed", version);
    assert.equal(outcomes(`playwright-${version}-retries_zero`, PLAYWRIGHT).get("tes-1.r1 passes on the second attempt"), "failed", version);
    assert.equal(outcomes(`playwright-${version}-retries_zero`, PLAYWRIGHT).get("tes-1.r2 always passes"), "passed", version);
  }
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

test("pytest 9.2.0, real output: an error while setting up or tearing down, in a fixture, a setup method or a class, is a crash", () => {
  read("pytest-9.2.0-fixture_error", PYTEST, ["test_tes_1_g_fixture"], "errored");
  read(
    "pytest-9.2.0-phases",
    PYTEST,
    [
      "test_tes_1_p1_fixture_error",
      "test_tes_1_p2_teardown_error",
      "test_tes_1_p3_setup_method",
      "test_tes_1_p4_setup_class",
      "test_tes_1_p6_unittest_setupclass",
      "test_tes_1_p7_assertion_in_fixture",
      "test_tes_1_p8_assertion_in_setup_method",
    ],
    "errored",
  );
  assert.equal(outcomes("pytest-9.2.0-phases", PYTEST).get("test_tes_1_p9_passes"), "passed");
});

test("pytest 9.2.0, real output: pytest writes the test body as a failure, and a KeyError, a failed subprocess, bad JSON, a domain error, another exception under pytest.raises or an attribute of None are failed checks", () => {
  read(
    "pytest-9.2.0-body",
    PYTEST,
    [
      "test_tes_1_b1_key_error",
      "test_tes_1_b2_called_process_error",
      "test_tes_1_b3_json_decode_error",
      "test_tes_1_b4_validation_error",
      "test_tes_1_b5_raises_other_exception",
      "test_tes_1_b6_attribute_error_on_none",
      "test_tes_1_b10_assertion",
    ],
    "failed",
  );
  read("pytest-9.2.0-typeerror", PYTEST, ["test_tes_1_i_calls_missing_attr"], "failed");
  read("pytest-9.2.0-extra", PYTEST, ["test_tes_1_o_key_error", "test_tes_1_p_name_error"], "failed");
  assert.equal(outcomes("pytest-9.2.0-body", PYTEST).get("test_tes_1_b11_passes"), "passed");
});

test("pytest 9.2.0, real output: an import that cannot resolve inside the test, and a SyntaxError, stay didn't run before", () => {
  read("pytest-9.2.0-body", PYTEST, ["test_tes_1_b7_module_not_found_in_body", "test_tes_1_b8_import_error_in_body", "test_tes_1_b9_syntax_error_in_body"], "errored");
  read("pytest-9.2.0-import_in_body", PYTEST, ["test_tes_1_h_import_in_body"], "errored");
});

test("pytest 9.2.0, real output: a unittest setUp or tearDown that raises is written as a failure, and the traceback shows it was not the test", () => {
  read("pytest-9.2.0-phases", PYTEST, ["test_tes_1_p5_unittest_setup"], "errored");
  read("pytest-9.2.0-unit", PYTEST, ["test_tes_1_u1_unittest_teardown"], "errored");
  read("pytest-9.2.0-unit", PYTEST, ["test_tes_1_u3_unittest_body_key_error", "test_tes_1_u4_unittest_assert_equal", "test_tes_1_u5_decorated"], "failed");
});

test("pytest 9.2.0, real output: an addCleanup callback that raises cannot be told from the test, so it reads as a failed check", () => {
  read("pytest-9.2.0-unit", PYTEST, ["test_tes_1_u2_unittest_cleanup"], "failed");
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
  for (const [name, key] of checks) read(name, PYTEST, [key], "failed");
  assert.equal(outcomes("pytest-9.2.0-assertion", PYTEST).get("test_tes_1_e_passes"), "passed");
});

test("a command that runs pytest next to Vitest or Playwright still reads each runner's report its own way", () => {
  assert.equal(parseJUnit(fixture("pytest-9.2.0-import_in_body"), undefined, rulesFor(`vitest run && ${PYTEST}`)).get("test_tes_1_h_import_in_body"), "errored");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-assertion"), undefined, rulesFor(`${PLAYWRIGHT} && ${PYTEST}`)).get("test_tes_1_d_assertion"), "failed");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-body"), undefined, rulesFor(`${PLAYWRIGHT} && ${PYTEST}`)).get("test_tes_1_b1_key_error"), "failed");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-import_in_body"), undefined, rulesFor("npx vitest run")).get("test_tes_1_h_import_in_body"), "failed");
  assert.equal(parseJUnit(fixture("playwright-1.66.0-hooks"), undefined, rulesFor(`vitest run && ${PLAYWRIGHT}`)).get("tes-1.h3 beforeEach expect"), "errored");
});
