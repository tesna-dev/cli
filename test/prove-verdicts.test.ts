import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "../src/cli.ts";
import { type Case, isOk, judge, type Kind, type Outcome, parseJUnit, rulesFor, type Verdict, withFailures } from "../src/prove.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_")) delete process.env[key];

type Runner = { name: string; command: string; errorIsCheck: boolean; e2e: boolean };

const RUNNERS: Runner[] = [
  { name: "Vitest", command: "npx vitest run {files} --reporter=junit --outputFile={junit}", errorIsCheck: false, e2e: false },
  { name: "Jest", command: "npx jest {files} --reporters=default --reporters=jest-junit", errorIsCheck: false, e2e: false },
  { name: "Mocha", command: "npx mocha {files} --reporter xunit --reporter-option output={junit}", errorIsCheck: false, e2e: false },
  { name: "node:test", command: "node --test --test-reporter=junit --test-reporter-destination={junit} {files}", errorIsCheck: false, e2e: false },
  { name: "bun test", command: "bun test {files} --reporter=junit --reporter-outfile={junit}", errorIsCheck: false, e2e: false },
  { name: "e2e", command: "npx e2e run {files} --reporter junit --retries 0 --output .e2e", errorIsCheck: false, e2e: true },
  { name: "Vitest + e2e", command: "vitest run && e2e run", errorIsCheck: false, e2e: true },
  { name: "Playwright", command: "npx playwright test {files} --reporter=junit", errorIsCheck: true, e2e: false },
  { name: "pytest", command: "python -m pytest --junitxml={junit} {files}", errorIsCheck: true, e2e: false },
  { name: "Vitest + Playwright", command: "vitest run && playwright test", errorIsCheck: true, e2e: false },
];

const E2E_VERDICTS = ["ASSERTION_FAILED", "LOCATOR_NOT_FOUND", "LOCATOR_AMBIGUOUS", "ACTION_FAILED", "AUTHENTICATION_FAILED"];
const E2E_BLOCKED = ["ASSERTION_INCONCLUSIVE", "STEP_NO_CONCLUSION", "MODEL_OUTPUT_INVALID", "MODEL_REFUSED", "CONTEXT_OVERFLOW", "STEP_BUDGET_EXHAUSTED", "STEP_TIMEOUT", "AUTOMATION_UNSUPPORTED", "APP_NOT_OPEN"];

type Report = { said: string; body: string; checked: (r: Runner) => boolean; shows: "passed" | "skipped" | "failed or errored"; by?: (r: Runner) => boolean };

const REPORTS: Report[] = [
  { said: "passed", body: "", checked: () => false, shows: "passed" },
  { said: "was skipped", body: "<skipped/>", checked: () => false, shows: "skipped" },
  { said: "failed an assertion", body: `<failure message="expected 2 to be 3" type="AssertionError">expected 2 to be 3</failure>`, checked: () => true, shows: "failed or errored" },
  { said: "failed an assertion about a refused connection", body: `<failure message="expected '' to contain 'Could not connect to the server'" type="AssertionError">expected '' to contain 'Could not connect to the server'</failure>`, checked: () => true, shows: "failed or errored" },
  {
    said: "failed a check in a test named after a refused connection",
    body: `<failure message="offline.spec.ts:3:5 shows a banner when the connection refused" type="FAILURE">Error: expect(locator).toBeVisible() failed</failure>`,
    checked: () => true,
    shows: "failed or errored",
    by: (r) => !r.e2e,
  },
  { said: "threw an error", body: `<error message="o.missing is not a function" type="TypeError"/>`, checked: (r) => r.errorIsCheck, shows: "failed or errored" },
  { said: "errored because the app did not answer", body: `<error message="page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4999/" type="Error"/>`, checked: () => false, shows: "failed or errored" },
  {
    said: "failed with <failure type=\"FAILURE\"> saying net::ERR_CONNECTION_REFUSED",
    body: `<failure message="pay.spec.ts:3:5 pays with a card" type="FAILURE">Error: page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4999/</failure>`,
    checked: () => false,
    shows: "failed or errored",
    by: (r) => !r.e2e,
  },
  ...["Could not connect: Connection refused", "Couldn't connect to server"].flatMap((text): Report[] => [
    { said: `failed with <failure type="FAILURE"> saying page.goto: ${text}`, body: `<failure message="pay.spec.ts:3:5 pays with a card" type="FAILURE">Error: page.goto: ${text}</failure>`, checked: () => false, shows: "failed or errored", by: (r) => !r.e2e },
    { said: `errored with page.goto: ${text}`, body: `<error type="Error">page.goto: ${text}</error>`, checked: () => false, shows: "failed or errored" },
  ]),
  ...E2E_VERDICTS.map((code): Report => ({ said: `failed with ${code}`, body: `<failure message="the total is 0" type="${code}">${code}: the total is 0</failure>`, checked: () => true, shows: "failed or errored", by: (r) => r.e2e })),
  ...E2E_BLOCKED.map((code): Report => ({ said: `failed with ${code}`, body: `<failure message="no verdict" type="${code}">${code}: no verdict</failure>`, checked: () => false, shows: "failed or errored", by: (r) => r.e2e })),
  { said: "errored with APP_UNREACHABLE", body: `<error message="http://localhost:3000 did not answer" type="APP_UNREACHABLE">infrastructure error APP_UNREACHABLE: http://localhost:3000 did not answer</error>`, checked: () => false, shows: "failed or errored", by: (r) => r.e2e },
];

const TARGETS = ["chromium", "webkit"];
const KEYS = [
  { said: "generated key", key: "tes-1.pay", name: (target: string) => `gift cards > tes-1.pay pays with a card [${target}]` },
  { said: "hand-set key", key: "login", name: () => "login" },
];
const OTHER_TESTS = ["tes-1.pay-twice pays twice", "tes-1.pay.declined shows an error", "login page renders"];
const TITLE = "Pays with a gift card";
const OK: Kind[] = ["proven", "guard"];

const testcase = (name: string, body: string) => (body ? `<testcase classname="pay.spec.ts" name="${name}">${body}</testcase>` : `<testcase classname="pay.spec.ts" name="${name}"/>`);

function runsOf(reports: Report[], length: number) {
  let level: Report[][] = [[]];
  const all = [...level];
  for (let i = 0; i < length; i++) all.push(...(level = level.flatMap((runs) => reports.map((r) => [...runs, r]))));
  return all;
}

const describe = (runs: Report[]) => (runs.length ? runs.map((r, i) => `${TARGETS[i]} ${r.said}`).join(", ") : "no test carried the key");

type Property = "neverFalseProof" | "alwaysRealProof" | "okOnlyWhenHeadPassed" | "guardOkWhenHeadPassed";

function verdictCounterexamples() {
  const found: Record<Property, Map<string, { story: string; size: number; where: Set<string> }>> = {
    neverFalseProof: new Map(),
    alwaysRealProof: new Map(),
    okOnlyWhenHeadPassed: new Map(),
    guardOkWhenHeadPassed: new Map(),
  };
  let combinations = 0;
  for (const runner of RUNNERS) {
    const rules = rulesFor(runner.command);
    const reports = REPORTS.filter((r) => !r.by || r.by(runner));
    const all = runsOf(reports, TARGETS.length);
    for (const key of KEYS) {
      const parse = (runs: Report[], others: string) => {
        const failures = new Map<string, string>();
        const xml = `<testsuites><testsuite name="pay">${[...runs.map((r, i) => testcase(key.name(TARGETS[i]), r.body)), ...OTHER_TESTS.map((n) => testcase(n, others))].join("")}</testsuite></testsuites>`;
        return { results: parseJUnit(xml, failures, rules), failures };
      };
      const base = all.map((runs) => ({ runs, realFailure: runs.some((r) => r.checked(runner)), ...parse(runs, REPORTS[2].body) }));
      const head = all.map((runs) => ({ runs, passed: runs.some((r) => r.shows === "passed") && runs.every((r) => r.shows !== "failed or errored"), ...parse(runs, "") }));
      const cases: Case[] = [false, true].map((guard) => ({ story: "TES-1", title: TITLE, test_key: key.key, guard }));
      for (const b of base) {
        for (const h of head) {
          for (const v of withFailures(judge(cases, b.results, h.results), h.failures, b.failures)) {
            combinations++;
            const broken: Property[] = [];
            if (v.verdict === "proven" && !(b.realFailure && h.passed)) broken.push("neverFalseProof");
            if (b.realFailure && h.passed && v.verdict !== "proven") broken.push("alwaysRealProof");
            if (isOk(v) && !h.passed) broken.push("okOnlyWhenHeadPassed");
            if (v.guard && h.passed && !isOk(v)) broken.push("guardOkWhenHeadPassed");
            for (const property of broken) {
              const cause = `${[...new Set(b.runs.filter((r) => !r.checked(runner)).map((r) => r.said))].sort()} | ${v.verdict}`;
              const size = b.runs.length + h.runs.length;
              const known = found[property].get(cause);
              const story = `without the change ${describe(b.runs)}; with it ${describe(h.runs)}${v.guard ? "; the test case is a guard" : ""} -> ${v.verdict} (${v.before} -> ${v.after})`;
              const where = runner.name;
              if (!known || size < known.size) found[property].set(cause, { story, size, where: (known?.where ?? new Set()).add(where) });
              else known.where.add(where);
            }
          }
        }
      }
    }
  }
  return { combinations, found };
}

const result = verdictCounterexamples();

function assertNone(found: Map<string, { story: string; size: number; where: Set<string> }>) {
  if (!found.size) return;
  const causes = [...found.values()].sort((a, b) => a.size - b.size || a.story.localeCompare(b.story));
  assert.fail(`${causes.length} counterexamples, the smallest of each kind first:\n${causes.slice(0, 12).map((c) => `- ${c.story}\n  with ${[...c.where].join("; ")}`).join("\n")}`);
}

test(`a test case is never proven unless its test really failed a check without the change and passed with it (${result.combinations} combinations)`, () => {
  assertNone(result.found.neverFalseProof);
});

test("a test case is always proven when its test really failed a check without the change and passed with it", () => {
  assertNone(result.found.alwaysRealProof);
});

test("a test case is OK only when its test ran and passed with the change, with no failure or error on any target", () => {
  assertNone(result.found.okOnlyWhenHeadPassed);
});

test("a guard whose test passed with the change is OK", () => {
  assertNone(result.found.guardOkWhenHeadPassed);
});

test("a test case without a test key is never proven or OK, whatever the runs report", () => {
  const outcomes: (Outcome | undefined)[] = ["passed", "failed", "errored", "skipped", undefined];
  const bad: string[] = [];
  for (const before of outcomes) {
    for (const after of outcomes) {
      const map = (o?: Outcome) => new Map<string, Outcome>(o ? [[TITLE, o], ["null", o]] : []);
      const [v] = judge([{ story: "TES-1", title: TITLE, test_key: null }], map(before), map(after));
      if (v.verdict === "proven" || isOk(v)) bad.push(`${before ?? "missing"} -> ${after ?? "missing"} gives ${v.verdict}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("isOk is true for proven and guard and for nothing else", () => {
  const kinds: Kind[] = ["proven", "guard", "proves_nothing", "no_baseline", "fails", "not_run", "not_automated"];
  assert.deepEqual(kinds.filter((verdict) => isOk({ story: "TES-1", title: TITLE, test_key: "tes-1.pay", verdict })), OK);
});

const SIDES: (Outcome | "missing")[] = ["passed", "failed", "errored", "skipped", "missing"];
const ELEMENT: Record<Outcome, string> = { passed: "", failed: "<failure message=\"expected 2\"/>", errored: "<error message=\"connect ECONNREFUSED 127.0.0.1:3000\"/>", skipped: "<skipped/>" };
const EVERY_PAIR = SIDES.flatMap((before) => SIDES.flatMap((after) => [false, true].map((guard) => ({ before, after, guard }))));

const STORIES: Record<string, { before: Outcome | "missing"; after: Outcome | "missing"; guard: boolean; keyless?: boolean }[]> = {
  "TES-1": EVERY_PAIR,
  "TES-2": [{ before: "failed", after: "passed", guard: false }, { before: "passed", after: "passed", guard: true }],
  "TES-3": [{ before: "failed", after: "passed", guard: false }, { before: "missing", after: "missing", guard: false, keyless: true }],
  "TES-4": [{ before: "failed", after: "passed", guard: false, keyless: true }],
};

const caseKey = (story: string, i: number) => `${story.toLowerCase()}.c${i}`;

function report(side: "before" | "after") {
  const cases = Object.entries(STORIES).flatMap(([story, list]) =>
    list.flatMap((c, i) => (c[side] === "missing" ? [] : [testcase(`${caseKey(story, i)} case ${i}`, ELEMENT[c[side] as Outcome])])),
  );
  return `<testsuites><testsuite name="prove">${cases.join("")}</testsuite></testsuites>\n`;
}

async function capture(fn: () => Promise<number>) {
  const log = console.log;
  const write = process.stderr.write;
  let out = "";
  console.log = (...args: unknown[]) => {
    out += `${args.join(" ")}\n`;
  };
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    const code = await fn().catch((e: { code?: number }) => e.code ?? -1);
    return { code, out };
  } finally {
    console.log = log;
    process.stderr.write = write;
  }
}

test("prove uploads a passed status only for an OK verdict, and exits 0 only when every test case is proven or a guard", async () => {
  const uploads: { results: { key: string; status: string; proof: string }[] }[] = [];
  const server = createServer((req, res) => {
    let sent = "";
    req.on("data", (c) => (sent += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "POST") {
        uploads.push(JSON.parse(sent));
        return res.end(JSON.stringify({ matched: uploads.at(-1)!.results.length }));
      }
      const story = decodeURIComponent(req.url!.split("/")[4]);
      const test_cases = STORIES[story].map((c, i) => ({ title: `${story} case ${i}`, test_key: c.keyless ? null : caseKey(story, i), guard: c.guard }));
      res.end(JSON.stringify({ title: story, test_cases }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const dir = await mkdtemp(join(tmpdir(), "tesna-verdicts-"));
  const cwd = process.cwd();
  const env = { ...process.env };
  Object.assign(process.env, { TESNA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, TESNA_TOKEN: "tsn_test", XDG_CONFIG_HOME: join(dir, ".config") });
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
    await writeFile(join(dir, "tesna.yaml"), "project: TES\ntest: cp report.xml {junit}\n");
    await writeFile(join(dir, "report.xml"), report("before"));
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    git("checkout", "-q", "-b", "tes-1-verdicts");
    await writeFile(join(dir, "report.xml"), report("after"));
    git("commit", "-q", "-am", "TES-1");
    process.chdir(dir);
    const wrong: string[] = [];
    for (const story of Object.keys(STORIES)) {
      const sent = uploads.length;
      const { code, out } = await capture(() => run(["prove", story, "--json"]));
      const verdicts: Verdict[] = JSON.parse(out).verdicts;
      const shouldPass = verdicts.every((v) => OK.includes(v.verdict));
      if ((code === EXIT.ok) !== shouldPass) wrong.push(`${story}: the verdicts are ${verdicts.map((v) => v.verdict).join(", ")} and prove exited ${code}`);
      const verdictOf = new Map(verdicts.map((v) => [v.test_key, v]));
      for (const r of uploads.slice(sent).flatMap((u) => u.results)) {
        const v = verdictOf.get(r.key)!;
        if (r.status === "passed" && !OK.includes(v.verdict)) wrong.push(`${story}: ${v.before} -> ${v.after}${v.guard ? " (guard)" : ""} is ${v.verdict} but was uploaded as passed`);
        if (r.proof !== v.verdict) wrong.push(`${story}: ${r.key} was uploaded with proof ${r.proof}, its verdict is ${v.verdict}`);
      }
    }
    if (wrong.length) assert.fail(`${wrong.length} counterexamples:\n${wrong.map((w) => `- ${w}`).join("\n")}`);
  } finally {
    process.chdir(cwd);
    process.env = env;
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
