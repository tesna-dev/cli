import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ADVICE, detectRunner, find, frameworkOf, globToRegex, isOk, judge, mentions, type Outcome, parseJUnit, parseYaml, prHeadSha, rulesFor, runTests, setYamlKey, storyKeys, summaryMarkdown, tally, testCommand, type Verdict, withFailures, withPreload } from "../src/prove.ts";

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

test("keeps the first lines of each failure message, decoded and without colour codes", () => {
  const xml = `<testsuite>
    <testcase name="a.one" classname="s"><failure message="expected 1 &gt; 2&#10;at x:1" type="AssertionError"/></testcase>
    <testcase name="a.two"><failure type="Error"><![CDATA[\u001b[31mboom\u001b[0m\n${Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n")}]]></failure></testcase>
    <testcase name="a.three"><error message="crashed"/></testcase>
    <testcase name="a.four"/>
  </testsuite>`;
  const failures = new Map<string, string>();
  const results = parseJUnit(xml, failures);
  assert.equal(failures.get("a.one"), "expected 1 > 2\nat x:1");
  assert.equal(failures.get("s.a.one"), "expected 1 > 2\nat x:1");
  assert.equal(failures.get("a.three"), "crashed");
  assert.equal(failures.has("a.four"), false);
  const long = failures.get("a.two")!.split("\n");
  assert.equal(long.length, 12);
  assert.equal(long[0], "boom");
  assert.deepEqual([...parseJUnit(xml)], [...results]);
});

test("a test that errors without the change is not proof", () => {
  const xml = (tag: string) => `<testsuite><testcase name="che-9.balance shows"><${tag} message="browser closed"/></testcase></testsuite>`;
  const cases = [{ story: "CHE-9", title: "Balance shows", test_key: "che-9.balance" }];
  const passed = parseJUnit(`<testsuite><testcase name="che-9.balance shows"/></testsuite>`);
  const baseFailures = new Map<string, string>();
  const errored = parseJUnit(xml("error"), baseFailures);
  assert.equal(errored.get("che-9.balance shows"), "errored");
  const [v] = withFailures(judge(cases, errored, passed), new Map(), baseFailures);
  assert.equal(v.verdict, "no_baseline");
  assert.equal(v.before, "errored");
  assert.match(v.message!, /errored before it could check anything:\nbrowser closed/);
  assert.equal(judge(cases, parseJUnit(xml("failure")), passed)[0].verdict, "proven");
  assert.equal(judge(cases, passed, errored)[0].verdict, "fails");
  assert.equal(judge([{ ...cases[0], guard: true }], errored, passed)[0].verdict, "guard");
});

test("a failure on one target outranks an error or a pass on another", () => {
  const xml = `<testsuite>
    <testcase name="che-9.balance shows [chromium]"/>
    <testcase name="che-9.balance shows [webkit]"><error message="crashed"/></testcase>
    <testcase name="che-9.total shows [chromium]"><error message="crashed"/></testcase>
    <testcase name="che-9.total shows [webkit]"><failure message="expected 2"/></testcase>
  </testsuite>`;
  const results = parseJUnit(xml);
  const c = (key: string) => ({ story: "CHE-9", title: key, test_key: key });
  assert.equal(find(results, c("che-9.balance")), "errored");
  assert.equal(find(results, c("che-9.total")), "failed");
});

test("detects e2e by its dependency or its own command, not by the word in a script", () => {
  assert.equal(detectRunner({ devDependencies: { e2e: "0.26.1" } })?.name, "e2e");
  assert.equal(detectRunner({ scripts: { test: "e2e run" }, devDependencies: { e2e: "0.26.1", vitest: "3" } })?.name, "e2e");
  assert.equal(detectRunner({ scripts: { test: "vitest run && npm run test:e2e" }, devDependencies: { vitest: "3", e2e: "0.26.1" } })?.name, "Vitest");
  assert.equal(detectRunner({ scripts: { test: "playwright test e2e/" }, devDependencies: { "@playwright/test": "1" } })?.name, "Playwright");
  for (const script of ["pnpm --filter e2e run test", "npm --prefix e2e run test", "yarn workspace e2e run test"]) {
    assert.equal(detectRunner({ scripts: { test: script }, devDependencies: { vitest: "3" } })?.name, "Vitest", script);
    assert.equal(frameworkOf(script), undefined, script);
  }
  assert.equal(frameworkOf("npx e2e run {files} --reporter junit --retries 0 --output .e2e"), "e2e");
  for (const command of ["pnpm exec e2e run {files}", "pnpm e2e run {files}", "npx -y e2e run", "npm exec -- e2e run", "bun x e2e run", "./node_modules/.bin/e2e run", "CI=1 e2e run", "npx e2e@0.26.1 run {files}"]) {
    assert.equal(frameworkOf(command), "e2e", command);
  }
  for (const command of ["npm -w e2e run test", "yarn --cwd packages/e2e run test", "npm run test:e2e run"]) assert.equal(frameworkOf(command), undefined, command);
  assert.equal(detectRunner({ scripts: { test: "pnpm --filter e2e run test" }, devDependencies: { e2e: "workspace:*" } }), undefined);
  assert.equal(detectRunner({ devDependencies: { e2e: "file:../e2e" } }), undefined);
});

test("a runner is named by its own word in the command, the first one when there are several", () => {
  assert.equal(frameworkOf("vitest run && e2e run"), "Vitest");
  assert.equal(frameworkOf("bun test:e2e {files}"), undefined);
  assert.equal(frameworkOf("dotenv -e .env.jest -- npx playwright test"), "Playwright");
  assert.equal(frameworkOf("node vitest.mjs {junit} {files}"), undefined);
  assert.equal(frameworkOf("npx jest {files} --reporters=default --reporters=jest-junit"), "Jest");
});

test("an error means the test couldn't run only where every runner in the command says so", () => {
  for (const command of [
    "npx vitest run {files}",
    "npx jest {files}",
    "npx mocha {files}",
    "node --test {files}",
    "bun test {files}",
    "npx e2e run {files}",
    "vitest run && e2e run",
    "npx playwright test {files} --reporter=junit",
    "python -m pytest --junitxml={junit} {files}",
    "dotenv -e .env.jest -- npx playwright test",
    "vitest run && playwright test",
  ]) {
    assert.equal(rulesFor(command).error, "errored", command);
  }
  for (const command of ["npx cypress run", "vendor/bin/phpunit --log-junit {junit} {files}", "bun test:e2e {files}", "npx cypress run && npx playwright test", "vitest run && npx cypress run"]) {
    assert.equal(rulesFor(command).error, "failed", command);
  }
});

test("e2e: a step the model could not judge is not a test that failed", () => {
  const xml = (type: string) => `<testsuite><testcase name="che-9.balance shows [web]"><failure message="could not judge" type="${type}">x</failure></testcase></testsuite>`;
  const rules = rulesFor("npx e2e run {files} --reporter junit --retries 0 --output .e2e");
  for (const type of ["ASSERTION_INCONCLUSIVE", "MODEL_REFUSED", "CONTEXT_OVERFLOW"]) assert.equal(parseJUnit(xml(type), undefined, rules).get("che-9.balance shows [web]"), "errored", type);
  for (const type of ["ASSERTION_FAILED", "LOCATOR_NOT_FOUND", "ERROR"]) assert.equal(parseJUnit(xml(type), undefined, rules).get("che-9.balance shows [web]"), "failed", type);
  assert.equal(parseJUnit(xml("ASSERTION_INCONCLUSIVE"), undefined, rulesFor("npx vitest run")).get("che-9.balance shows [web]"), "failed");
});

test("Playwright: a thrown error, a timed-out action or an app that doesn't answer is a test that didn't run before, never proof", () => {
  const xml = `<testsuite>
    <testcase name="che-1.redeem clicks the button"><error message="locator.click: Timeout 500ms exceeded." type="TimeoutError"/></testcase>
    <testcase name="che-1.total throws"><error message="o.missing is not a function" type="TypeError"/><system-out><![CDATA[connect ECONNREFUSED 127.0.0.1:9229]]></system-out></testcase>
    <testcase name="che-1.opens the page [chromium]"><error message="page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4999/" type="Error"/></testcase>
    <testcase name="che-1.opens the page [firefox]"><error message="page.goto: NS_ERROR_CONNECTION_REFUSED" type="Error"/></testcase>
    <testcase name="che-1.opens the page [webkit]"><error type="Error">page.goto: Could not connect to the server.</error></testcase>
    <testcase name="che-1.matches"><failure message="expect(received).toBe(expected)" type="expect.toBe">x</failure></testcase>
  </testsuite>`;
  const before = parseJUnit(xml, undefined, rulesFor("npx playwright test {files} --reporter=junit"));
  const after = new Map<string, Outcome>([...before.keys()].map((k) => [k, "passed"]));
  const c = (key: string) => ({ story: "CHE-1", title: key, test_key: key });
  assert.deepEqual(
    judge([c("che-1.redeem"), c("che-1.total"), c("che-1.opens"), c("che-1.matches")], before, after).map((v) => [v.verdict, v.before]),
    [["no_baseline", "errored"], ["no_baseline", "errored"], ["no_baseline", "errored"], ["proven", "failed"]],
  );
});

test("reads e2e's report from .e2e beside its config, and never an old one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-e2e-"));
  try {
    const junit = join(dir, "pkg", "junit.xml");
    const report = (tag: string) => `<testsuite><testcase name="che-9.balance shows [web]">${tag}</testcase></testsuite>`;
    await mkdir(join(dir, "pkg"), { recursive: true });
    await mkdir(join(dir, ".e2e"), { recursive: true });
    await writeFile(join(dir, "e2e.config.ts"), "export default {};\n");
    await writeFile(join(dir, "fake.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], process.argv[3]);\n`);
    const write = `node ../fake.mjs ../.e2e/junit.xml '${report('<error message="nothing answered"/>')}'`;
    const known = await runTests(join(dir, "pkg"), `${write} || npx e2e run`, [], true, undefined, junit);
    assert.equal(known.get("che-9.balance shows [web]"), "errored");
    const stale = await runTests(join(dir, "pkg"), "node -e 0 || npx e2e run", [], true, undefined, junit);
    assert.equal(stale.size, 0);
    await writeFile(join(dir, ".e2e", "junit.xml"), report(""));
    const other = await runTests(join(dir, "pkg"), "node -e 0", [], true, undefined, junit);
    assert.equal(other.size, 0);
    const unknown = await runTests(join(dir, "pkg"), `node ../fake.mjs junit.xml '${report('<error message="x"/>')}'`, [], true, undefined, junit);
    assert.equal(unknown.get("che-9.balance shows [web]"), "failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a run gives Playwright its reporter, a CommonJS file in a folder of its own that is removed afterwards, and asks pytest for the short traceback whatever the command is", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-env-"));
  try {
    await writeFile(join(dir, "fake.mjs"), `import { existsSync, readFileSync, writeFileSync } from "node:fs";\nconst e = process.env;\nwriteFileSync(process.argv[2], JSON.stringify({ reporter: existsSync(e.PW_TEST_REPORTER) && readFileSync(e.PW_TEST_REPORTER, "utf8").includes("TesnaReporter"), path: e.PW_TEST_REPORTER, pytest: e.PYTEST_ADDOPTS ?? null }));\n`);
    await runTests(dir, "node fake.mjs seen.json", [], true);
    const seen = JSON.parse(await readFile(join(dir, "seen.json"), "utf8"));
    assert.equal(seen.reporter, true);
    assert.equal(seen.pytest, "--tb=short");
    assert.match(seen.path, /\.cjs$/);
    assert.equal(existsSync(seen.path), false);
    assert.equal(existsSync(join(seen.path, "..")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const ENV_PROBE = `import { writeFileSync } from "node:fs";\nconst e = process.env;\nwriteFileSync(process.argv[2], JSON.stringify({ options: e.NODE_OPTIONS ?? null, reporter: e.PW_TEST_REPORTER ?? null, facts: e.TESNA_PLAYWRIGHT_FACTS ?? null, notes: e.TESNA_PLAYWRIGHT_UNHANDLED ?? null, pytest: e.PYTEST_ADDOPTS ?? null }));\n`;

test("the script Tesna loads into a run is a file that stays where the installed CLI is, after the run and its folder are gone, next to the user's own NODE_OPTIONS", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-env-"));
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--max-old-space-size=4096";
  try {
    await writeFile(join(dir, "probe.mjs"), ENV_PROBE);
    await runTests(dir, "node probe.mjs seen.json", [], true);
    const seen = JSON.parse(await readFile(join(dir, "seen.json"), "utf8"));
    const [, own, path] = seen.options.match(/^(.*?) --require "(.*)"$/);
    assert.equal(own, "--max-old-space-size=4096");
    assert.equal(basename(path), "preload.cjs");
    assert.equal(existsSync(path), true);
    assert.equal(existsSync(dirname(seen.notes)), false);
    assert.equal(await readFile(path, "utf8"), await readFile(new URL("../src/preload.cjs", import.meta.url), "utf8"));
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a script that is missing is never put into NODE_OPTIONS, because Node stops every process that cannot load it", () => {
  assert.equal(withPreload(undefined, join(tmpdir(), "tesna-no-such-preload.cjs")), undefined);
  assert.equal(withPreload("--max-old-space-size=4096", join(tmpdir(), "tesna-no-such-preload.cjs")), "--max-old-space-size=4096");
  assert.match(withPreload("--max-old-space-size=4096")!, /^--max-old-space-size=4096 --require ".*preload\.cjs"$/);
});

test("the script's path reaches Node whole whatever it holds: a space, a single or double quote, a backslash, a dollar sign", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-path-"));
  try {
    for (const name of process.platform === "win32" ? ["a b", "it's", "$HOME"] : ["a b", "it's", 'say "hi"', "back\\slash", "$HOME", `all " ' \\ $ and a space`]) {
      await mkdir(join(dir, name));
      await writeFile(join(dir, name, "preload.cjs"), `process.stdout.write("loaded");`);
      const done = spawnSync(process.execPath, ["-e", ""], { env: { ...process.env, NODE_OPTIONS: withPreload("--max-old-space-size=4096", join(dir, name, "preload.cjs")) }, encoding: "utf8" });
      assert.equal(done.status, 0, `${name}: ${done.stderr}`);
      assert.equal(done.stdout, "loaded", name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a run whose script file is missing says so on a Playwright failure nobody saw start, and does not blame NODE_OPTIONS", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-missing-"));
  try {
    const name = "tes-1.a one";
    const report = `<testsuites><testsuite name="a.spec.ts" hostname="chromium"><testcase name="${name}" classname="a.spec.ts"><failure message="a.spec.ts:3:5 ${name}" type="FAILURE">a.spec.ts:3:5 › ${name}\n\n Error: boom</failure></testcase></testsuite></testsuites>`;
    await writeFile(join(dir, "probe.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.TESNA_JUNIT, ${JSON.stringify(report)});\nwriteFileSync(process.env.TESNA_PLAYWRIGHT_FACTS, ${JSON.stringify(JSON.stringify({ [`chromium\u0001a.spec.ts\u0001${name}`]: [[true, true, false]] }))});\nwriteFileSync("options.txt", process.env.NODE_OPTIONS ?? "");\n`);
    for (const preload of [join(dir, "missing.cjs"), undefined]) {
      const failures = new Map<string, string>();
      const results = await runTests(dir, "node probe.mjs", [], true, failures, join(dir, "junit.xml"), { preload });
      assert.equal(results.get(name), "errored");
      assert.equal(failures.get(name)!.split("\u0001")[1], preload ? ADVICE.scriptMissing : ADVICE.preload);
      assert.equal((await readFile(join(dir, "options.txt"), "utf8")).includes("--require"), !preload);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Stop hook's run changes nothing in the environment of the test command: no reporter, no script in NODE_OPTIONS, no pytest option", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-env-"));
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--max-old-space-size=4096";
  try {
    await writeFile(join(dir, "probe.mjs"), ENV_PROBE);
    await runTests(dir, "node probe.mjs seen.json", [], true, undefined, undefined, { classify: false });
    assert.deepEqual(JSON.parse(await readFile(join(dir, "seen.json"), "utf8")), { options: "--max-old-space-size=4096", reporter: null, facts: null, notes: null, pytest: null });
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a node:test test that starts a process with --unhandled-rejections=warn and expects exit 0 passes under a run, as it does without one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-nt-"));
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    await writeFile(
      join(dir, "warn.test.mjs"),
      `import assert from "node:assert/strict";\nimport { spawnSync } from "node:child_process";\nimport { test } from "node:test";\ntest("tes-1.warn exits 0", () => {\n  const r = spawnSync(process.execPath, ["--unhandled-rejections=warn", "-e", "Promise.reject(new Error('x')); setTimeout(() => {}, 50)"]);\n  assert.equal(r.status, 0);\n});\n`,
    );
    const results = await runTests(dir, "node --test --test-reporter=junit --test-reporter-destination={junit} {files}", ["warn.test.mjs"], true, undefined, join(dir, "junit.xml"));
    assert.equal(results.get("tes-1.warn exits 0"), "passed");
  } finally {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing test case carries the message of the test that failed", () => {
  const cases = [
    { story: "TES-2", title: "Refund", test_key: "tes-2.refund" },
    { story: "TES-2", title: "Pay", test_key: "tes-2.pay" },
  ];
  const after = new Map<string, Outcome>([["gift > tes-2.refund full", "failed"], ["tes-2.pay", "failed"]]);
  const failures = new Map([["gift > tes-2.refund full", "wrong total"]]);
  const verdicts = withFailures(judge(cases, new Map(), after), failures);
  assert.equal(verdicts[0].message, "wrong total");
  assert.equal(verdicts[1].message, undefined);
});

test("a guard is OK and counted apart from the proven test cases", () => {
  const v = (verdict: Verdict["verdict"]): Verdict => ({ story: "A-1", title: verdict, test_key: "k", verdict });
  assert.equal(isOk(v("guard")), true);
  assert.equal(isOk(v("proves_nothing")), false);
  const t = tally([v("proven"), v("proven"), v("guard"), v("fails"), v("fails")]);
  assert.deepEqual([t.proven, t.total, t.guard], [2, 4, "1 guard still passes"]);
  assert.deepEqual(t.problems.map((p) => p.text), ["2 fail"]);
  const md = summaryMarkdown({ commit: "abc1234def", stories: ["A-1"], verdicts: [v("proven"), v("guard")] });
  assert.match(md, /1 of 1 test cases proven · 1 guard still passes/);
  assert.match(md, /\| ✅ \| A-1 \| guard \| guard: still passes/);
});

test("changed-test flags get their own section, and only when there are some", () => {
  const base = { commit: "abc1234def", stories: ["A-1"], verdicts: [] };
  assert.doesNotMatch(summaryMarkdown({ ...base, flags: [] }), /worth a look/);
  assert.doesNotMatch(summaryMarkdown(base), /worth a look/);
  const md = summaryMarkdown({ ...base, flags: [{ kind: "assertion removed", file: "e2e/pay.spec.ts", detail: "2 expect() calls were deleted" }] });
  assert.match(md, /#### Changed tests worth a look\n\n- `e2e\/pay\.spec\.ts`: 2 expect\(\) calls were deleted/);
});

test("a > inside a test name does not hide that test or the next one", () => {
  const xml = `<testsuite name="s">
    <testcase name="tes-1.a maps a -> b" time="1" classname="test"/>
    <testcase name="tes-1.b total > 0" classname="test"><failure type="x" message="total > 0 expected">boom</failure></testcase>
    <testcase name='tes-1.c single "quoted" > name'/>
  </testsuite>`;
  const failures = new Map<string, string>();
  const r = parseJUnit(xml, failures);
  assert.equal(r.get("tes-1.a maps a -> b"), "passed");
  assert.equal(r.get("tes-1.b total > 0"), "failed");
  assert.equal(failures.get("tes-1.b total > 0"), "total > 0 expected");
  assert.equal(r.size, 5);
});

test("a test named exactly the key does not hide a failing test that also carries it", () => {
  const cases = [{ story: "TES-1", title: "Pay", test_key: "tes-1.pay" }];
  const after = new Map<string, Outcome>([
    ["tes-1.pay", "passed"],
    ["tes-1.pay with an expired card", "failed"],
  ]);
  assert.equal(judge(cases, new Map([["tes-1.pay", "failed"]]), after)[0].verdict, "fails");
});

test("a key followed by more key characters is another key, and a hand-set key matches by exact name only", () => {
  assert.equal(mentions("tes-1.pay.declined shows an error", "tes-1.pay"), false);
  assert.equal(mentions("tes-1.pay_later waits", "tes-1.pay"), false);
  assert.equal(mentions("(tes-1.pay): pays", "tes-1.pay"), true);
  const cases = [{ story: "TES-1", title: "Sign in", test_key: "login" }];
  const verdict = (results: [string, Outcome][]) => judge(cases, new Map([["login", "failed"]]), new Map(results))[0].verdict;
  assert.equal(verdict([["login", "passed"], ["admin login is rejected", "failed"]]), "proven");
  assert.equal(verdict([["login page renders", "passed"]]), "not_run");
});

test("the runner named first in the test script wins, and a unit runner wins when the script names none", () => {
  const both = { vitest: "3", "@playwright/test": "1" };
  assert.equal(detectRunner({ scripts: { test: "vitest run && playwright test" }, devDependencies: both })?.name, "Vitest");
  assert.equal(detectRunner({ scripts: { test: "playwright test && vitest run" }, devDependencies: both })?.name, "Playwright");
  assert.equal(detectRunner({ scripts: { test: "turbo run test" }, devDependencies: both })?.name, "Vitest");
});
