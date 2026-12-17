import assert from "node:assert/strict";
import { test } from "node:test";
import { ADVICE, type Case, find, judge, type Outcome, parseFacts, parseJUnit, pytestCommand, rulesFor, summaryMarkdown, withFailures } from "../src/prove.ts";

const PLAYWRIGHT = "npx playwright test {files} --reporter=junit";
const WRAPPER = "npm run e2e -- {files}";
const SEP = "\u0001";

const pytest = (cases: string) => `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="0" failures="1" tests="1">${cases}</testsuite></testsuites>`;
const failure = (name: string, text: string, tag = "failure") => pytest(`<testcase classname="tests.test_x" name="${name}"><${tag} message="boom">${text}</${tag}></testcase>`);
const playwright = (name: string, host = "chromium") =>
  `<testsuites><testsuite name="a.spec.ts" hostname="${host}"><testcase name="${name}" classname="a.spec.ts"><failure message="a.spec.ts:3:5 ${name}" type="FAILURE">a.spec.ts:3:5 › ${name}\n\n Error: boom</failure></testcase></testsuite></testsuites>`;

const read = (xml: string, command: string, facts?: string, failures?: Map<string, string>) => parseJUnit(xml, failures, rulesFor(command, facts ? parseFacts(facts) : undefined));

test("a pytest report is read as one whatever the test command is called, so a wrapper, make or tox gets the same rule", () => {
  const short = "tests/test_x.py:5: in test_a\n    raise KeyError('x')\nE   KeyError: 'x'";
  const setUp = "tests/test_x.py:3: in setUp\n    raise KeyError('x')\nE   KeyError: 'x'";
  for (const command of ["python -m pytest --junitxml={junit} {files}", "sh run-tests.sh {files}", "make test", "tox -- {files}", "npm test"]) {
    assert.equal(read(failure("test_a", short), command).get("test_a"), "failed", command);
    assert.equal(read(failure("test_a", setUp), command).get("test_a"), "errored", command);
    assert.equal(read(failure("test_a", "setup failed", "error"), command).get("test_a"), "errored", command);
  }
});

test("a pytest report whose suite was renamed by junit_suite_name is still read as pytest's", () => {
  const renamed = failure("test_a", "tests/test_x.py:3: in setUp\n    raise KeyError('x')\nE   KeyError: 'x'").replace('<testsuite name="pytest"', '<testsuite name="mine"');
  assert.equal(read(renamed, "sh run-tests.sh").get("test_a"), "errored");
});

test("a pytest failure in any other traceback style is not a failed check, and says what to change", () => {
  const long = "def test_a():\n>       raise KeyError('x')\nE       KeyError: 'x'\n\ntests/test_x.py:5: KeyError";
  const failures = new Map<string, string>();
  assert.equal(read(failure("test_a", long), "sh run-tests.sh", undefined, failures).get("test_a"), "errored");
  assert.ok(failures.get("test_a")!.endsWith(`\u0001${ADVICE.pytest}`));
  assert.match(ADVICE.pytest, /--tb=short/);
});

test("a report that is not pytest's is never read as one, even when its failure has no type", () => {
  const jest = `<testsuites><testsuite name="jest tests"><testcase classname="a" name="b"><failure>expected 1 to be 2</failure></testcase></testsuite></testsuites>`;
  assert.equal(read(jest, "npx jest {files}").get("b"), "failed");
});

test("a pytest test whose parameters are in its name is read by the function's name", () => {
  const text = "tests/test_x.py:5: in test_a\n    raise KeyError('x')\nE   KeyError: 'x'";
  assert.equal(read(failure("test_a[chromium-1]", text), "pytest {files}").get("test_a[chromium-1]"), "failed");
});

test("an import that cannot resolve inside a pytest test is not a failed check", () => {
  const body = pytest(`<testcase classname="tests.test_x" name="test_a"><failure message="ModuleNotFoundError: No module named 'x'">tests/test_x.py:5: in test_a\n    import x\nE   ModuleNotFoundError</failure></testcase>`);
  assert.equal(read(body, "pytest {files}").get("test_a"), "errored");
});

test("a Playwright failure with no facts for it is not a failed check, whatever the test command says", () => {
  for (const command of [PLAYWRIGHT, WRAPPER, "npx vitest run"]) {
    assert.equal(read(playwright("tes-1.a one"), command).get("tes-1.a one"), "errored", command);
    assert.equal(read(playwright("tes-1.a one"), command, "{}").get("tes-1.a one"), "errored", command);
  }
});

test("the advice to run `playwright test` directly is shown when the command names it or Tesna's reporter wrote a facts file, never for a report that only looks like Playwright's", () => {
  const advice = (command: string, facts?: string) => {
    const failures = new Map<string, string>();
    read(playwright("tes-1.a one"), command, facts, failures);
    return [...failures.values()][0].split("\u0001")[1];
  };
  assert.equal(advice(PLAYWRIGHT), ADVICE.blind);
  assert.equal(advice(WRAPPER, "{}"), ADVICE.blind);
  assert.equal(advice("npx vitest run", "{}"), ADVICE.blind);
  assert.equal(advice(WRAPPER), undefined);
  assert.equal(advice("npx vitest run"), undefined);
  assert.equal(advice("pytest {files}"), undefined);
});

test("a Playwright failure is a failed check only when every attempt's facts say the body ran and an error came from the body, whatever the test command says", () => {
  const key = ["chromium", "a.spec.ts", "tes-1.a one"].join(SEP);
  for (const command of [PLAYWRIGHT, WRAPPER]) {
    for (const [facts, want] of [
      [[[true, true, true]], "failed"],
      [[[true, true, true], [true, true, true]], "failed"],
      [[[true, true, true], [false, true, true]], "errored"],
      [[[false, true, true]], "errored"],
      [[[true, false, true]], "errored"],
      [[[true, true, false]], "errored"],
      [[[true, true, true], [true, true, false]], "errored"],
    ] as const) {
      assert.equal(read(playwright("tes-1.a one"), command, JSON.stringify({ [key]: facts })).get("tes-1.a one"), want, `${command} ${JSON.stringify(facts)}`);
    }
  }
});

test("when Tesna's script file is missing from the install, the row says so instead of blaming NODE_OPTIONS", () => {
  const key = ["chromium", "a.spec.ts", "tes-1.a one"].join(SEP);
  const facts = parseFacts(JSON.stringify({ [key]: [[true, true, false]] }));
  const advice = (missing: boolean) => {
    const failures = new Map<string, string>();
    parseJUnit(playwright("tes-1.a one"), failures, rulesFor(PLAYWRIGHT, facts, missing));
    return [...failures.values()][0].split("\u0001")[1];
  };
  assert.equal(advice(false), ADVICE.preload);
  assert.equal(advice(true), ADVICE.scriptMissing);
  assert.doesNotMatch(ADVICE.scriptMissing, /NODE_OPTIONS/);
  assert.match(ADVICE.scriptMissing, /Reinstall @tesna-dev\/cli/);
  assert.match(ADVICE.preload, /On Windows, append in your shell's own syntax\./);
});

test("the same name in two projects is told apart by the project, with or without the project in the test name", () => {
  const key = (project: string) => [project, "a.spec.ts", "tes-1.a one"].join(SEP);
  const facts = JSON.stringify({ [key("one")]: [[true, true, true]], [key("two")]: [[false, true, true]] });
  for (const prefixed of [false, true]) {
    const name = (p: string) => `${prefixed ? `[${p}] ` : ""}tes-1.a one`;
    assert.equal(read(playwright(name("one"), "one"), PLAYWRIGHT, facts).get(name("one")), "failed");
    assert.equal(read(playwright(name("two"), "two"), PLAYWRIGHT, facts).get(name("two")), "errored");
  }
});

test("a file Playwright cannot load reports no test at all, so nothing on the base can be proven", () => {
  const c: Case = { story: "TES-1", title: "tes-1.a one", test_key: "tes-1.a" };
  const results = read(`<testsuites id="" name="" tests="0" failures="0" skipped="0" errors="0" time="0"></testsuites>`, PLAYWRIGHT);
  assert.equal(results.size, 0);
  assert.equal(judge([c], results, new Map([["tes-1.a", "passed" as Outcome]]))[0].verdict, "no_baseline");
});

test("a row that Tesna could not read says what failed and, separately, what to change", () => {
  const c: Case = { story: "TES-1", title: "Discount", test_key: "test_a" };
  const failures = new Map<string, string>();
  const long = "def test_a():\n>       assert 1 == 2\nE   assert 1 == 2\n\ntests/test_x.py:5: AssertionError";
  const before = read(failure("test_a", long), "sh run-tests.sh", undefined, failures);
  const [v] = withFailures(judge([c], before, new Map([["test_a", "passed" as Outcome]])), new Map(), failures);
  assert.equal(v.verdict, "no_baseline");
  assert.equal(v.advice, ADVICE.pytest);
  assert.match(v.message!, /^Without your change the test failed:\n/);
  assert.doesNotMatch(v.message!, /errored before it could check anything/);
});

test("a pytest xfail(strict) test that passed is not a failed check, and is not told to change the traceback style", () => {
  const failures = new Map<string, string>();
  const xml = pytest(`<testcase classname="tests.test_x" name="test_a"><failure message="[XPASS(strict)] ">[XPASS(strict)] </failure></testcase>`);
  assert.equal(read(xml, "pytest {files}", undefined, failures).get("test_a"), "errored");
  assert.equal(failures.get("test_a"), `[XPASS(strict)]\u0001${ADVICE.xpass}`);
  assert.doesNotMatch(ADVICE.xpass, /--tb/);
});

test("a report with no rules still reads a Playwright failure as not a failed check, and a facts file that cannot be read gives no facts", () => {
  assert.equal(parseJUnit(playwright("tes-1.a one")).get("tes-1.a one"), "errored");
  assert.equal(parseFacts("not json").size, 0);
  assert.equal(parseFacts('{"a":[[true,true,true]],"b":[[1,2,3]],"c":[],"d":[[true,true]]}').size, 1);
  assert.equal(parseJUnit(`<testsuite><testcase name="x" classname="y"><failure message="boom" type="AssertionError">boom</failure></testcase></testsuite>`, undefined, rulesFor("npx vitest run")).get("x"), "failed");
  assert.equal(find(new Map([["tes-1.a one", "failed" as Outcome]]), { story: "TES-1", title: "x", test_key: "tes-1.a" }), "failed");
});

test("the traceback style is forced to short for pytest, in the command too, and left alone for everything else", () => {
  assert.equal(pytestCommand("python -m pytest --tb=long {files}"), "python -m pytest --tb=short {files}");
  assert.equal(pytestCommand("pytest --tb native {files} -q"), "pytest --tb=short {files} -q");
  assert.equal(pytestCommand("pytest --tb=no --tb=line {files}"), "pytest --tb=short --tb=short {files}");
  assert.equal(pytestCommand("pytest {files}"), "pytest {files}");
  assert.equal(pytestCommand("npx vitest run --tb=long {files}"), "npx vitest run --tb=long {files}");
});

test("the pull request comment says what to do for a row Tesna could not read, in full", () => {
  const verdicts = [{ story: "TES-1", title: "Discount", test_key: "test_a", verdict: "no_baseline" as const, before: "errored" as const, after: "passed" as const, message: "Without your change the test failed:\nassert 1 == 2", advice: ADVICE.pytest }];
  const comment = summaryMarkdown({ commit: "abcdef0123", stories: ["TES-1"], verdicts });
  assert.ok(comment.includes(`#### What to do\n\n- Discount: ${ADVICE.pytest}\n`));
  assert.doesNotMatch(summaryMarkdown({ commit: "abcdef0123", stories: ["TES-1"], verdicts: [{ ...verdicts[0], advice: undefined }] }), /What to do/);
});

test("a syntax error in a pytest test, or an import that cannot resolve, is not a failed check even when the traceback starts in the test", () => {
  const short = "tests/test_x.py:5: in test_a\n    import nothing\nE   boom";
  for (const message of ["ModuleNotFoundError: No module named 'nothing'", "ImportError: cannot import name 'x'", "  File \"x.py\", line 1\n    def (\nSyntaxError: invalid syntax", "IndentationError: unexpected indent"]) {
    const xml = failure("test_a", short).replace('message="boom"', `message="${message.replace(/"/g, "&quot;")}"`);
    assert.equal(read(xml, "pytest {files}").get("test_a"), "errored", message);
  }
  assert.equal(read(failure("test_a", short), "pytest {files}").get("test_a"), "failed");
});
