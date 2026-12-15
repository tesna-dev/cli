import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { type Case, type Facts, find, judge, type Outcome, parseFacts, parseJUnit, pytestCommand, rulesFor, UNSEEN } from "../src/prove.ts";

const read = (name: string, ext: string) => readFileSync(new URL(`./fixtures/runners/${name}.${ext}`, import.meta.url), "utf8");
const fixture = (name: string) => read(name, "xml");
const factsOf = (name: string) => (existsSync(new URL(`./fixtures/runners/${name}.facts.json`, import.meta.url)) ? parseFacts(read(name, "facts.json")) : undefined);

const PLAYWRIGHT = "npx playwright test {files} --reporter=junit";
const WRAPPER = "npm run e2e -- {files}";
const PYTEST = "python -m pytest --junitxml={junit} {files}";
const VERSIONS = ["1.66.0", "1.58.2"];

const outcomes = (name: string, command: string, facts: Facts | null = factsOf(name) ?? null, failures?: Map<string, string>) => parseJUnit(fixture(name), failures, rulesFor(command, facts ?? undefined));

const keyOf = (title: string) => (title.startsWith("tes-1.") ? title.split(" ")[0] : title);

const outcomeOf = (results: Map<string, Outcome>, title: string) => find(results, { story: "TES-1", title, test_key: keyOf(title) });

const verdictOf = (name: string, command: string, title: string) => {
  const c: Case = { story: "TES-1", title, test_key: keyOf(title) };
  return judge([c], outcomes(name, command), new Map([[c.test_key!, "passed" as const]]))[0];
};

const expectAll = (name: string, command: string, keys: string[], want: "failed" | "errored") => {
  for (const key of keys) {
    assert.equal(outcomeOf(outcomes(name, command), key), want, `${name}: ${key}`);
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
  "tes-1.b9 plain throw",
  "tes-1.b10 type error",
  "tes-1.b11 expect toBe",
  "tes-1.b13 expect with a custom message",
  "tes-1.b14 expect split over two lines",
  "tes-1.b15 custom message and split over two lines",
  "tes-1.b16 multi-line toEqual",
  "tes-1.b17 expect over textContent split",
  "tes-1.b18 step with failing expect",
  "tes-1.b19 step with throw",
  "tes-1.b20 soft expect",
  "tes-1.b21 two soft expects",
  "tes-1.b22 expect poll",
  "tes-1.b23 launch timeout in the body",
  "tes-1.b24 test.setTimeout then hang",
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
  "tes-1.f7 hoisted fixture function",
  "tes-1.c1 beforeEach and afterEach both fail",
  "tes-1.c5 beforeEach fails and afterEach below fails",
  "tes-1.c6 beforeEach throws and afterEach asserts",
  "tes-1.c7 two beforeEach",
];

const AFTER_THE_BODY_ONLY = [
  "tes-1.a1 afterEach throw",
  "tes-1.a3 afterAll throw",
  "tes-1.a4 fixture teardown throw",
  "tes-1.a5 afterEach timeout",
  "tes-1.a6 afterEach expect",
  "tes-1.c4 body passes and afterEach fails",
];

for (const version of VERSIONS) {
  const name = (group: string) => `playwright-${version}-${group}`;

  test(`Playwright ${version}, real run: a timeout, an assertion, an expect or a plain throw inside the test body is a failed check, however it is written and whichever library raised it`, () => {
    expectAll(name("body"), PLAYWRIGHT, BODY_CHECKS, "failed");
    assert.equal(outcomeOf(outcomes(name("body"), PLAYWRIGHT), "tes-1.b12 passes"), "passed");
  });

  test(`Playwright ${version}, real run: any error raised in a hook or fixture above the test, wherever it is written, is didn't run before`, () => {
    expectAll(name("hooks"), PLAYWRIGHT, BEFORE_THE_BODY, "errored");
    expectAll(name("hook_below"), PLAYWRIGHT, ["tes-1.h9 beforeEach test timeout declared below the test"], "errored");
    expectAll(name("below"), PLAYWRIGHT, ["tes-1.d1 beforeEach below the test, top level", "tes-1.d3 hoisted fixture function below the test"], "errored");
    expectAll(name("hook"), PLAYWRIGHT, ["tes-1.g hook crash"], "errored");
    expectAll(name("other_file"), PLAYWRIGHT, ["tes-1.o1 assertion in a fixture in another file", "tes-1.o4 timeout in a fixture in another file"], "errored");
    expectAll(name("misc"), PLAYWRIGHT, ["tes-1.u1 auto fixture asserts", "tes-1.w1 worker fixture throws", "tes-1.k1 beforeEach exits the worker"], "errored");
    assert.equal(outcomeOf(outcomes(name("hooks"), PLAYWRIGHT), "tes-1.h6b beforeAll throw second"), "skipped");
  });

  test(`Playwright ${version}, real run: a hook or fixture that fails after a body that passed is not a failed check, wherever the hook is written`, () => {
    expectAll(name("hooks"), PLAYWRIGHT, AFTER_THE_BODY_ONLY, "errored");
    expectAll(name("below"), PLAYWRIGHT, ["tes-1.d2 body passes and afterEach below fails"], "errored");
    expectAll(name("other_file"), PLAYWRIGHT, ["tes-1.o5 teardown throw in a fixture in another file"], "errored");
    expectAll(name("misc"), PLAYWRIGHT, ["tes-1.x3 body passes and fixture teardown fails", "tes-1.w5 last with file-level afterAll"], "errored");
  });

  test(`Playwright ${version}, real run: a failing body is a failed check even when a hook or fixture also fails after it`, () => {
    expectAll(name("hooks"), PLAYWRIGHT, ["tes-1.c3 body fails and afterEach fails"], "failed");
    expectAll(name("misc"), PLAYWRIGHT, ["tes-1.x1 body fails and fixture teardown fails", "tes-1.x2 body times out and fixture teardown fails", "tes-1.k2 body exits the worker", "tes-1.s1 serial first fails in body"], "failed");
  });

  test(`Playwright ${version}, real run: a helper, a page object, a named callback or a step the body calls is the body, wherever it is written`, () => {
    expectAll(
      name("other_file"),
      PLAYWRIGHT,
      ["tes-1.o2 assertion in a helper in another file", "tes-1.o3 assertion in a helper above in the same file", "tes-1.o6 page object in another file", "tes-1.o8 named callback above the test", "tes-1.o9 named function declaration"],
      "failed",
    );
  });

  test(`Playwright ${version}, real run: the same facts decide when the test command is a wrapper that does not name Playwright`, () => {
    expectAll(name("body"), WRAPPER, BODY_CHECKS, "failed");
    expectAll(name("hooks"), WRAPPER, [...BEFORE_THE_BODY, ...AFTER_THE_BODY_ONLY], "errored");
  });

  test(`Playwright ${version}, real run: the same name in two projects is told apart by the project, with or without the project in the test name`, () => {
    for (const group of ["multi", "multi_prefixed"]) {
      const facts = factsOf(name(group));
      const [one, two] = fixture(name(group)).match(/<testsuite [\s\S]*?<\/testsuite>/g)!.map((s) => parseJUnit(s, undefined, rulesFor(PLAYWRIGHT, facts)));
      const at = (map: Map<string, Outcome>, key: string) => [...map].find(([k]) => k.includes(key) && !k.includes(".spec"))?.[1];
      assert.equal(at(one, "tes-1.m1"), "failed", group);
      assert.equal(at(two, "tes-1.m1"), "failed", group);
      assert.equal(at(one, "tes-1.m2"), "failed", group);
      assert.equal(at(two, "tes-1.m2"), "errored", group);
    }
  });

  test(`Playwright ${version}, real run: with retries on, a test that fails and then passes is a plain pass; with --retries=0 it is a failed check; attempts that fail in different places are never a failed check`, () => {
    assert.equal(outcomeOf(outcomes(name("retries_default"), PLAYWRIGHT), "tes-1.r1 passes on the second attempt"), "passed");
    assert.equal(outcomeOf(outcomes(name("retries_zero"), PLAYWRIGHT), "tes-1.r1 passes on the second attempt"), "failed");
    assert.equal(outcomeOf(outcomes(name("retries_zero"), PLAYWRIGHT), "tes-1.r2 always passes"), "passed");
    for (const group of ["retries_default", "retries_zero"]) assert.equal(outcomeOf(outcomes(name(group), PLAYWRIGHT), "tes-1.r3 hook fails first and body fails later"), "errored", group);
  });

  test(`Playwright ${version}, real run: a failing test without the facts is didn't run before, never a failed check, and says how to let Tesna see it`, () => {
    for (const group of ["body", "hooks", "other_file", "below", "misc", "assertion", "missing_export"]) {
      for (const command of [PLAYWRIGHT, WRAPPER, "npx vitest run"]) {
        const failures = new Map<string, string>();
        const results = outcomes(name(group), command, null, failures);
        assert.deepEqual([...results].filter(([, o]) => o === "failed"), [], `${group}: ${command}`);
        for (const [key, o] of results) if (o === "errored") assert.equal(failures.get(key)!.endsWith(UNSEEN.playwright), true, `${group}: ${key}`);
      }
    }
    const c: Case = { story: "TES-1", title: "tes-1.d assertion", test_key: "tes-1.d" };
    const without = judge([c], parseJUnit(fixture(name("assertion")), undefined, rulesFor(PLAYWRIGHT)), new Map([[c.test_key!, "passed" as const]]));
    assert.equal(without[0].verdict, "no_baseline");
    assert.equal(verdictOf(name("assertion"), PLAYWRIGHT, "tes-1.d assertion").verdict, "proven");
  });

  test(`Playwright ${version}, real run: a missing export called in the body and an assertion are failed checks`, () => {
    expectAll(name("missing_export"), PLAYWRIGHT, ["tes-1.c missing export"], "failed");
    expectAll(name("assertion"), PLAYWRIGHT, ["tes-1.d assertion"], "failed");
    assert.equal(outcomeOf(outcomes(name("assertion"), PLAYWRIGHT), "tes-1.e passes"), "passed");
  });
}

test("Playwright 1.66.0 and 1.58.2, real run: a file that cannot load reports no test at all, so nothing on the base can be proven", () => {
  for (const name of ["playwright-1.66.0-missing_module", "playwright-1.66.0-syntax", "playwright-1.66.0-load_throw", "playwright-1.58.2-load_throw"]) assert.equal(outcomes(name, PLAYWRIGHT).size, 0, name);
  assert.equal(verdictOf("playwright-1.66.0-missing_module", PLAYWRIGHT, "tes-1.a import crash").verdict, "no_baseline");
  assert.equal(verdictOf("playwright-1.58.2-load_throw", PLAYWRIGHT, "tes-1.l1 load throw").verdict, "no_baseline");
});

test("a report with no rules, a facts file that cannot be read, and a failure from another runner read as before", () => {
  assert.equal(parseJUnit(fixture("playwright-1.58.2-missing_export")).get("tes-1.c missing export"), "failed");
  assert.equal(parseFacts("not json").size, 0);
  assert.equal(parseFacts('{"a":[[true,true]],"b":[[1,2]],"c":[]}').size, 1);
  assert.equal(parseJUnit(`<testsuite><testcase name="x" classname="y"><failure message="boom" type="AssertionError">boom</failure></testcase></testsuite>`, undefined, rulesFor("npx vitest run")).get("x"), "failed");
});

for (const style of ["long", "line", "native", "no", "auto"]) {
  test(`pytest 9.2.0, real run with --tb=${style} left in place by the user's command: nothing reads as a failed check`, () => {
    const results = outcomes(`pytest-9.2.0-unit-tb_${style}`, PYTEST);
    assert.deepEqual([...results].filter(([, o]) => o === "failed"), []);
    for (const key of ["test_tes_1_u1_unittest_teardown", "test_tes_1_u13_body_passes_cleanup_raises"]) assert.equal(results.get(key) ?? "errored", "errored", key);
  });
}

test("pytest 9.2.0, real run with no forced traceback style: a failure whose first line is not a traceback entry says why it is not a failed check", () => {
  const failures = new Map<string, string>();
  const results = outcomes("pytest-9.2.0-unit-default", PYTEST, null, failures);
  assert.equal(results.get("test_tes_1_u3_unittest_body_key_error"), "errored");
  assert.equal(failures.get("test_tes_1_u3_unittest_body_key_error")!.endsWith(UNSEEN.pytest), true);
});

test("pytest 9.2.0, real run: a collection error carries the module's name, never a test's, so the base reports the test as missing", () => {
  for (const name of ["pytest-9.2.0-collect_import", "pytest-9.2.0-missing_name", "pytest-9.2.0-syntax"]) {
    const results = outcomes(name, PYTEST);
    assert.deepEqual([...results.values()], ["errored"], name);
    assert.equal([...results.keys()].some((k) => k.includes("tes_1")), false, name);
  }
  assert.equal(verdictOf("pytest-9.2.0-collect_import", PYTEST, "test_tes_1_a_import_crash").verdict, "no_baseline");
  assert.equal(verdictOf("pytest-9.2.0-missing_name", PYTEST, "test_tes_1_c_missing_name").verdict, "no_baseline");
});

test("pytest 9.2.0, real run: an error while setting up or tearing down, in a fixture, a setup method or a class, is didn't run before", () => {
  expectAll("pytest-9.2.0-fixture_error", PYTEST, ["test_tes_1_g_fixture"], "errored");
  expectAll(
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
      "test_tes_1_p10_teardown_method_body_passes",
    ],
    "errored",
  );
  assert.equal(outcomes("pytest-9.2.0-phases", PYTEST).get("test_tes_1_p9_passes"), "passed");
});

test("pytest 9.2.0, real run: a traceback that starts in the test function is a failed check, whatever raised and however the test is written", () => {
  expectAll(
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
      "test_tes_1_b12_runtime_error",
      "test_tes_1_b13_parametrized[1]",
      "test_tes_1_b13_parametrized[2]",
      "test_tes_1_b14_helper",
      "test_tes_1_b15_pytest_fail",
      "test_tes_1_b16_did_not_raise",
      "test_tes_1_b17_custom_message",
      "test_tes_1_b18_approx",
      "test_tes_1_b19_name_error",
      "test_tes_1_b20_calls_missing_attr",
      "test_tes_1_b21_method_assert",
      "test_tes_1_b22_method_parametrized[a]",
      "test_tes_1_b22_method_parametrized[b]",
    ],
    "failed",
  );
  expectAll(
    "pytest-9.2.0-unit",
    PYTEST,
    [
      "test_tes_1_u3_unittest_body_key_error",
      "test_tes_1_u4_unittest_assert_equal",
      "test_tes_1_u5_decorated",
      "test_tes_1_u7_body_fails_and_cleanup_fails",
      "test_tes_1_u9_async_body",
      "test_tes_1_u11_mock_patch_decorated",
      "test_tes_1_u12_subtest",
    ],
    "failed",
  );
  for (const [name, key] of [
    ["pytest-9.2.0-assertion", "test_tes_1_d_assertion"],
    ["pytest-9.2.0-raises", "test_tes_1_j_raises_assertion_error_explicit"],
    ["pytest-9.2.0-unittest_style", "test_tes_1_k_assert_equal"],
  ]) expectAll(name, PYTEST, [key], "failed");
  assert.equal(outcomes("pytest-9.2.0-body", PYTEST).get("test_tes_1_b11_passes"), "passed");
  assert.equal(outcomes("pytest-9.2.0-assertion", PYTEST).get("test_tes_1_e_passes"), "passed");
});

test("pytest 9.2.0, real run: a unittest setUp, tearDown, asyncSetUp, asyncTearDown or cleanup callback that raises is didn't run before, whether or not the body passed", () => {
  expectAll(
    "pytest-9.2.0-unit",
    PYTEST,
    [
      "test_tes_1_u1_unittest_teardown",
      "test_tes_1_u2_unittest_cleanup",
      "test_tes_1_u6_setup_and_teardown_both",
      "test_tes_1_u8_async_setup",
      "test_tes_1_u10_async_teardown",
      "test_tes_1_u13_body_passes_cleanup_raises",
      "test_tes_1_u14_setup_calls_helper",
      "test_tes_1_u15_x",
    ],
    "errored",
  );
  expectAll("pytest-9.2.0-phases", PYTEST, ["test_tes_1_p5_unittest_setup"], "errored");
});

test("pytest 9.2.0, real run: an import that cannot resolve inside the test, and a SyntaxError, stay didn't run before", () => {
  expectAll("pytest-9.2.0-body", PYTEST, ["test_tes_1_b7_module_not_found_in_body", "test_tes_1_b8_import_error_in_body", "test_tes_1_b9_syntax_error_in_body"], "errored");
  expectAll("pytest-9.2.0-import_in_body", PYTEST, ["test_tes_1_h_import_in_body"], "errored");
});

test("pytest-xdist with 2 workers, real run: the same reports read the same way", () => {
  const results = outcomes("pytest-9.2.0-xdist", PYTEST);
  assert.equal(results.get("test_tes_1_u3_unittest_body_key_error"), "failed");
  assert.equal(results.get("test_tes_1_b13_parametrized[2]"), "failed");
  for (const key of ["test_tes_1_u1_unittest_teardown", "test_tes_1_u2_unittest_cleanup", "test_tes_1_u13_body_passes_cleanup_raises", "test_tes_1_b7_module_not_found_in_body"]) assert.equal(results.get(key), "errored", key);
});

test("a command that runs pytest next to Vitest or Playwright still reads each runner's report its own way", () => {
  assert.equal(parseJUnit(fixture("pytest-9.2.0-import_in_body"), undefined, rulesFor(`vitest run && ${PYTEST}`)).get("test_tes_1_h_import_in_body"), "errored");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-assertion"), undefined, rulesFor(`${PLAYWRIGHT} && ${PYTEST}`)).get("test_tes_1_d_assertion"), "failed");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-body"), undefined, rulesFor(`${PLAYWRIGHT} && ${PYTEST}`)).get("test_tes_1_b1_key_error"), "failed");
  assert.equal(parseJUnit(fixture("pytest-9.2.0-import_in_body"), undefined, rulesFor("npx vitest run")).get("test_tes_1_h_import_in_body"), "failed");
  assert.equal(outcomeOf(outcomes("playwright-1.66.0-hooks", `vitest run && ${PLAYWRIGHT}`), "tes-1.h3 beforeEach expect"), "errored");
});

test("the traceback style is forced to short for pytest, in the command too, and left alone for everything else", () => {
  assert.equal(pytestCommand("python -m pytest --tb=long {files}"), "python -m pytest --tb=short {files}");
  assert.equal(pytestCommand("pytest --tb native {files} -q"), "pytest --tb=short {files} -q");
  assert.equal(pytestCommand("pytest --tb=no --tb=line {files}"), "pytest --tb=short --tb=short {files}");
  assert.equal(pytestCommand("pytest {files}"), "pytest {files}");
  assert.equal(pytestCommand("npx vitest run --tb=long {files}"), "npx vitest run --tb=long {files}");
});
