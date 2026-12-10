import assert from "node:assert/strict";
import { test } from "node:test";
import { detectRunner, frameworkOf, globToRegex, judge, mentions, type Outcome, parseJUnit, parseYaml, prHeadSha, setYamlKey, storyKeys, summaryMarkdown, testCommand } from "../src/prove.ts";

test("reads outcomes from JUnit by name and by classname.name", () => {
  const xml = `<testsuites><testsuite name="s">
    <testcase classname="gift" name="che-1.partial" time="0.1"/>
    <testcase name="che-1.wrong-code"><failure message="boom">x</failure></testcase>
    <testcase name="che-1.later"><skipped/></testcase>
  </testsuite></testsuites>`;
  const r = parseJUnit(xml);
  assert.equal(r.get("che-1.partial"), "passed");
  assert.equal(r.get("gift.che-1.partial"), "passed");
  assert.equal(r.get("che-1.wrong-code"), "failed");
  assert.equal(r.get("che-1.later"), "skipped");
});

test("a test case is proven only when it fails before and passes after", () => {
  const cases = [
    { story: "CHE-1", title: "Partial", test_key: "k1" },
    { story: "CHE-1", title: "Always green", test_key: "k2" },
    { story: "CHE-1", title: "Broken", test_key: "k3" },
    { story: "CHE-1", title: "Never ran", test_key: "k4" },
    { story: "CHE-1", title: "Manual", test_key: null },
    { story: "CHE-1", title: "No baseline", test_key: "k5" },
    { story: "CHE-1", title: "Skipped before", test_key: "k6" },
  ];
  const before = new Map([["k1", "failed"], ["k2", "passed"], ["k3", "failed"], ["k6", "skipped"]] as const);
  const after = new Map([["k1", "passed"], ["k2", "passed"], ["k3", "failed"], ["k5", "passed"], ["k6", "passed"]] as const);
  assert.deepEqual(
    judge(cases, new Map(before), new Map(after)).map((v) => v.verdict),
    ["proven", "proves_nothing", "fails", "not_run", "not_automated", "no_baseline", "no_baseline"],
  );
});

test("finds story keys in branch names and commit messages", () => {
  assert.deepEqual(storyKeys("che-12-gift-cards\nFix CHE-12 and CHE-3, not CHEX-4", "CHE"), ["CHE-12", "CHE-3"]);
  assert.deepEqual(storyKeys("A+B-1", "A+B"), ["A+B-1"]);
});

test("test file globs and command placeholders", () => {
  const re = globToRegex("**/*.test.* tests/**");
  assert.ok(re.test("src/gift.test.ts"));
  assert.ok(re.test("gift.test.js"));
  assert.ok(re.test("tests/e2e/pay.ts"));
  assert.ok(!re.test("src/gift.ts"));
  assert.equal(testCommand("run {files} --out={junit}", ["a b.ts", "c.ts"], "/tmp/j.xml", "darwin"), "run 'a b.ts' 'c.ts' --out='/tmp/j.xml'");
  assert.equal(testCommand("run {files}", ["a b.ts"], "j", "win32"), 'run "a b.ts"');
});

test("tesna.yaml comments are not part of values, and init keeps other keys", () => {
  assert.deepEqual(parseYaml('project: TES # main app\ntests: "**/*.test.*" # globs\n'), { project: "TES", tests: "**/*.test.*" });
  assert.equal(setYamlKey("project: OLD\ntest: npm test\n", "project", "NEW"), "project: NEW\ntest: npm test\n");
  assert.equal(setYamlKey("test: npm test\n", "project", "NEW"), "project: NEW\ntest: npm test\n");
});

test("uploads use the pull request's head commit, not GitHub's merge commit", () => {
  const env = { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: "/e.json" };
  assert.equal(prHeadSha(env, () => JSON.stringify({ pull_request: { head: { sha: "abc1234def" } } })), "abc1234def");
  assert.equal(prHeadSha({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "/e.json" }, () => "{}"), undefined);
});

test("reads tesna.yaml keys", () => {
  assert.deepEqual(parseYaml('project: CHE\ntest: "npx vitest run {files}"\nenv: Web\n'), {
    project: "CHE",
    test: "npx vitest run {files}",
    env: "Web",
  });
});

test("the CI summary lists every test case with its verdict", () => {
  const md = summaryMarkdown({
    commit: "abc1234def",
    stories: ["CHE-1"],
    uploaded: 2,
    verdicts: [
      { story: "CHE-1", title: "Covers | part", test_key: "k1", verdict: "proven" },
      { story: "CHE-1", title: "Always green", test_key: "k2", verdict: "proves_nothing" },
      { story: "CHE-1", title: "Manual", test_key: null, verdict: "not_automated" },
    ],
  });
  assert.match(md, /1 of 3 test cases proven/);
  assert.match(md, /`abc1234`/);
  assert.match(md, /\| ✅ \| CHE-1 \| Covers \\\| part \| proven/);
  assert.match(md, /\| ❌ \| CHE-1 \| Always green \| proves nothing/);
  assert.match(md, /Uploaded 2 results/);
});

test("guesses the framework from the test command", () => {
  assert.equal(frameworkOf("npx playwright test {files} --reporter=junit"), "Playwright");
  assert.equal(frameworkOf("npx vitest run {files} --reporter=junit --outputFile={junit}"), "Vitest");
  assert.equal(frameworkOf("node --test --test-reporter=junit {files}"), "node:test");
  assert.equal(frameworkOf("make check"), undefined);
});

test("a test is matched by the key anywhere in its name, never by a shorter key", () => {
  const cases = [
    { story: "TES-1", title: "Pay", test_key: "tes-1.pay" },
    { story: "TES-1", title: "Pay twice", test_key: "tes-1.pay-twice" },
    { story: "TES-12", title: "Shows the balance", test_key: "tes-12.shows-the-balance" },
  ];
  const before = new Map<string, Outcome>([
    ["gift cards > tes-12.shows-the-balance shows the balance", "failed"],
    ["tes-1.pay-twice", "failed"],
  ]);
  const after = new Map<string, Outcome>([
    ["gift cards > tes-12.shows-the-balance shows the balance", "passed"],
    ["tes-1.pay-twice", "passed"],
  ]);
  const verdicts = judge(cases, before, after);
  assert.deepEqual(verdicts.map((v) => v.verdict), ["not_run", "proven", "proven"]);
  assert.equal(mentions("Checkout: TES-1.PAY.", "tes-1.pay"), true);
  assert.equal(mentions("xtes-1.pay", "tes-1.pay"), false);
});

test("one failing test among several that carry the key fails the test case", () => {
  const cases = [{ story: "TES-2", title: "Refund", test_key: "tes-2.refund" }];
  const after = new Map<string, Outcome>([
    ["tes-2.refund full", "passed"],
    ["tes-2.refund partial", "failed"],
  ]);
  assert.equal(judge(cases, new Map(), after)[0].verdict, "fails");
});

test("picks the runner from the test script first, then from what is installed", () => {
  assert.equal(detectRunner({ scripts: { test: "vitest run" }, devDependencies: { vitest: "1", "@playwright/test": "1" } })?.name, "Vitest");
  assert.equal(detectRunner({ devDependencies: { "@playwright/test": "1" } })?.test, "npx playwright test {files} --reporter=junit");
  assert.equal(detectRunner({ scripts: { test: "node --test" } })?.name, "node:test");
  assert.equal(detectRunner({ scripts: { test: "echo no tests" } }), undefined);
  assert.equal(detectRunner({ devDependencies: { cypress: "1" } }), undefined);
  assert.equal(detectRunner(null), undefined);
});

test("says when Jest needs jest-junit for its report", () => {
  assert.equal(detectRunner({ devDependencies: { jest: "29" } })?.needs, "jest-junit");
  assert.equal(detectRunner({ devDependencies: { jest: "29", "jest-junit": "16" } })?.needs, undefined);
});
