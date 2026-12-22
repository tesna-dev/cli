import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "../src/cli.ts";
import { statusDescription } from "../src/github.ts";
import { type Case, type Facts, isOk, judge, type Kind, type Outcome, parseJUnit, passes, RERUNS, rulesFor, settle, summaryMarkdown, type Verdict, withFailures } from "../src/prove.ts";
import { renderReport } from "../src/report.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_")) delete process.env[key];

type Runner = { name: string; command: string; e2e: boolean; playwright?: boolean; pytest?: boolean; unknown?: boolean };

const RUNNERS: Runner[] = [
  { name: "Vitest", command: "npx vitest run {files} --reporter=junit --outputFile={junit}", e2e: false },
  { name: "Jest", command: "npx jest {files} --reporters=default --reporters=jest-junit", e2e: false },
  { name: "Mocha", command: "npx mocha {files} --reporter xunit --reporter-option output={junit}", e2e: false },
  { name: "node:test", command: "node --test --test-reporter=junit --test-reporter-destination={junit} {files}", e2e: false },
  { name: "bun test", command: "bun test {files} --reporter=junit --reporter-outfile={junit}", e2e: false },
  { name: "e2e", command: "npx e2e run {files} --reporter junit --retries 0 --output .e2e", e2e: true },
  { name: "Vitest + e2e", command: "vitest run && e2e run", e2e: true },
  { name: "Playwright", command: "npx playwright test {files} --reporter=junit", e2e: false, playwright: true },
  { name: "pytest", command: "python -m pytest --junitxml={junit} {files}", e2e: false, pytest: true },
  { name: "an unknown runner", command: "make test", e2e: false, unknown: true },
  { name: "Vitest + Cypress", command: "vitest run && cypress run", e2e: false, unknown: true },
  { name: "Vitest + Playwright", command: "vitest run && playwright test", e2e: false, playwright: true },
];

const SEP = "\u0001";

const PW = (text: string, detail = "") => `<failure message="pay.spec.ts:3:5 pays with a card" type="FAILURE">pay.spec.ts:3:5 › pays with a card\n\n Error: ${text}\n${detail}</failure>`;

const E2E_VERDICTS = ["ASSERTION_FAILED", "LOCATOR_NOT_FOUND", "LOCATOR_AMBIGUOUS", "ACTION_FAILED", "AUTHENTICATION_FAILED"];
const E2E_BLOCKED = ["ASSERTION_INCONCLUSIVE", "STEP_NO_CONCLUSION", "MODEL_OUTPUT_INVALID", "MODEL_REFUSED", "CONTEXT_OVERFLOW", "STEP_BUDGET_EXHAUSTED", "STEP_TIMEOUT", "AUTOMATION_UNSUPPORTED", "APP_NOT_OPEN"];

type Report = { said: string; body: string; checked: (r: Runner) => boolean; shows: "passed" | "skipped" | "failed or errored"; by?: (r: Runner) => boolean; facts?: [boolean, boolean, boolean][]; fn?: string; suite?: string };

const REPORTS: Report[] = [
  { said: "passed", body: "", checked: () => false, shows: "passed" },
  { said: "was skipped", body: "<skipped/>", checked: () => false, shows: "skipped" },
  { said: "failed an assertion", body: `<failure message="expected 2 to be 3" type="AssertionError">expected 2 to be 3</failure>`, checked: () => true, shows: "failed or errored" },
  { said: "failed an assertion about a refused connection", body: `<failure message="expected '' to contain 'Could not connect to the server'" type="AssertionError">expected '' to contain 'Could not connect to the server'</failure>`, checked: () => true, shows: "failed or errored" },
  {
    said: "failed a check in a test named after a refused connection",
    body: PW("expect(received).toBe(expected)", "Expected: 1\n Received: 2"),
    facts: [[true, true, true]],
    checked: () => true,
    shows: "failed or errored",
    by: (r) => !r.e2e,
  },
  { said: "threw an error", body: `<error message="o.missing is not a function" type="TypeError"/>`, checked: (r) => Boolean(r.unknown), shows: "failed or errored" },
  ...(
    [
      ["failed in the test body", [[true, true, true]], true],
      ["failed in a hook or fixture before the body", [[false, false, true]], false],
      ["failed in a hook or fixture before the body and something else raised too", [[false, true, true]], false],
      ["passed the body and failed in a hook or fixture after it", [[true, false, true]], false],
      ["failed the body on one attempt and in a hook on another", [[true, true, true], [false, true, true]], false],
      ["failed in the body on every attempt", [[true, true, true], [true, true, true]], true],
      ["failed in the test body with Tesna's script not loaded in the worker", [[true, true, false]], false],
      ["failed in the body on one attempt and the script was not loaded on another", [[true, true, true], [true, true, false]], false],
    ] as [string, [boolean, boolean, boolean][], boolean][]
  ).map(([said, facts, check]): Report => ({ said: `${said} (Playwright)`, body: PW("page.click: Timeout 300ms exceeded."), facts, checked: () => check, shows: "failed or errored", by: (r) => Boolean(r.playwright) })),
  { said: "failed in the test body, with no facts from Playwright", body: PW("page.click: Timeout 300ms exceeded."), checked: () => false, shows: "failed or errored", by: (r) => Boolean(r.playwright) },
  ...(
    [
      ["raised in the test", `tests/test_pay.py:5: in FN\n    raise KeyError("x")\nE   KeyError: 'x'`, true],
      ["raised in a helper the test calls", `tests/test_pay.py:5: in FN\n    helper()\ntests/test_pay.py:2: in helper\n    raise KeyError("x")\nE   KeyError: 'x'`, true],
      ["raised in a unittest setUp", `tests/test_pay.py:3: in setUp\n    raise KeyError("x")\nE   KeyError: 'x'`, false],
      ["raised in a fixture", `tests/conftest.py:3: in fx\n    raise KeyError("x")\nE   KeyError: 'x'`, false],
    ] as [string, string, boolean][]
  ).map(([said, text, check]): Report => ({ said: `${said} (pytest, short traceback)`, suite: "pytest", body: `<failure message="KeyError: 'x'">${text}</failure>`, fn: "FN", checked: () => check, shows: "failed or errored", by: (r) => Boolean(r.pytest) })),
  { said: "failed with an ImportError inside the test (pytest)", body: `<failure message="ImportError: no module named x">tests/test_pay.py:5: in FN\n    import x\nE   ImportError: no module named x</failure>`, fn: "FN", suite: "pytest", checked: () => false, shows: "failed or errored", by: (r) => Boolean(r.pytest) },
  { said: "failed in a test that pytest wrote with another traceback style", body: `<failure message="KeyError: 'x'">def FN():\n>       raise KeyError("x")\nE       KeyError: 'x'\n\ntests/test_pay.py:5: KeyError</failure>`, fn: "FN", suite: "pytest", checked: () => false, shows: "failed or errored", by: (r) => Boolean(r.pytest) },
  { said: "errored in a pytest fixture", suite: "pytest", body: `<error message="failed on setup with &quot;KeyError: 'x'&quot;">tests/conftest.py:3: in fx\n    raise KeyError("x")\nE   KeyError: 'x'</error>`, checked: () => false, shows: "failed or errored", by: (r) => Boolean(r.pytest) },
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
  { said: "generated key", key: "tes-1.pay", name: (target: string, pytest: boolean) => (pytest ? `tes-1.pay[${target}]` : `gift cards > tes-1.pay pays with a card [${target}]`) },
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
    const reports = REPORTS.filter((r) => !r.by || r.by(runner));
    const all = runsOf(reports, TARGETS.length);
    for (const key of KEYS) {
      const parse = (runs: Report[], others: string) => {
        const failures = new Map<string, string>();
        const seen: Facts = new Map();
        const suites = runs.map((r, i) => {
          const name = key.name(TARGETS[i], Boolean(runner.pytest));
          if (r.facts) seen.set([TARGETS[i], "pay.spec.ts", name].join(SEP), r.facts);
          return `<testsuite name="${r.suite ?? "pay"}" hostname="${TARGETS[i]}">${testcase(name, r.fn ? r.body.replaceAll(r.fn, name.replace(/\[[\s\S]*$/, "")) : r.body)}</testsuite>`;
        });
        const xml = `<testsuites>${suites.join("")}<testsuite name="pay">${OTHER_TESTS.map((n) => testcase(n, others)).join("")}</testsuite></testsuites>`;
        return { results: parseJUnit(xml, failures, rulesFor(runner.command, seen.size ? seen : undefined)), failures };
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
  const kinds: Kind[] = ["proven", "guard", "proves_nothing", "no_baseline", "flaky", "fails", "not_run", "not_automated"];
  assert.deepEqual(kinds.filter((verdict) => isOk({ story: "TES-1", title: TITLE, test_key: "tes-1.pay", verdict })), OK);
});

test("a test case whose runs disagree on either side is flaky, never proven or OK, and one whose runs all agree stays as judged", () => {
  if (RERUNS !== 2) assert.fail(`1 counterexample:\n- a proven case is run ${RERUNS + 1} times on each side, the README says 3`);
  const key = "tes-1.pay";
  const outcomes: Side[] = SIDES;
  const bad: string[] = [];
  const cases = [false, true].map((guard): Case => ({ story: "TES-1", title: TITLE, test_key: key, guard }));
  const map = (o: Side) => new Map<string, Outcome>(o === "missing" ? [] : [[key, o]]);
  for (const first of outcomes) {
    for (const last of outcomes) {
      const judged = judge(cases, map(first), map(last));
      for (const again of everyRerun()) {
        const settled = settle(judged, { before: again.before.map(map), after: again.after.map(map) });
        settled.forEach((v, i) => {
          const at = `${first} -> ${last}, then ${again.before.join(", ")} on the base and ${again.after.join(", ")} on the head`;
          if (judged[i].verdict !== "proven") {
            if (JSON.stringify(v) !== JSON.stringify(judged[i])) bad.push(`${at}: ${judged[i].verdict} became ${v.verdict}`);
            return;
          }
          const agree = again.before.every((o) => o === first) && again.after.every((o) => o === last);
          if (agree !== (v.verdict === "proven")) bad.push(`${at}: ${agree ? "every run agrees" : "the runs disagree"} and the verdict is ${v.verdict}`);
          if (v.verdict !== "proven" && (v.verdict !== "flaky" || isOk(v))) bad.push(`${at}: ${v.verdict} is not flaky or is OK`);
          if (v.verdict === "flaky" && v.after === "passed" && again.after.some((o) => o === "failed" || o === "errored")) bad.push(`${at}: a failed head run reads as passed`);
        });
      }
    }
  }
  if (bad.length) assert.fail(`${bad.length} counterexamples:\n${bad.slice(0, 12).map((c) => `- ${c}`).join("\n")}`);
});

const ASSUMED_PAIRS = (["proven", "guard", "proves_nothing", "no_baseline", "flaky", "fails", "not_run", "not_automated"] as Kind[]).flatMap((verdict) => [false, true].map((assumed) => ({ verdict, assumed })));

function summariesOf(cases: { verdict: Kind; assumed: boolean }[]) {
  const flaky = { before: "failed", after: "passed", runs: { before: ["failed", "passed", "passed"], after: ["passed", "passed", "passed"] } } as const;
  const verdicts: Verdict[] = cases.map((c, i) => ({ story: i % 2 ? "TES-2" : "TES-1", title: `Case ${i}`, test_key: `tes-1.c${i}`, ...c, ...(c.verdict === "flaky" ? flaky : {}), assumed: c.assumed || undefined }));
  const result = { commit: "abc1234def", stories: ["TES-1", "TES-2"], ok: false, verdicts };
  return { verdicts, terminal: renderReport(result, { color: false, width: 120 }), markdown: summaryMarkdown(result), status: statusDescription(result) };
}

function assumedCounterexamples() {
  const found: string[] = [];
  const count = (text: string, re: RegExp) => Number(text.match(re)?.[1] ?? 0);
  let level: (typeof ASSUMED_PAIRS)[] = [[]];
  const every: (typeof ASSUMED_PAIRS)[] = [];
  for (let n = 0; n < 3; n++) every.push(...(level = level.flatMap((cases) => ASSUMED_PAIRS.map((p) => [...cases, p]))));
  for (const cases of every) {
    const at = cases.map((c) => `${c.verdict}${c.assumed ? " (assumed)" : ""}`).join(", ");
    const agreed = cases.filter((c) => !c.assumed);
    const proven = agreed.filter((c) => c.verdict === "proven").length;
    const total = agreed.filter((c) => c.verdict !== "guard").length;
    const assumed = cases.length - agreed.length;
    const guards = agreed.filter((c) => c.verdict === "guard").length;
    const red = cases.filter((c) => !["proven", "guard"].includes(c.verdict)).length;
    const waiting = ["TES-1", "TES-2"].filter((_, s) => {
      const own = cases.filter((_, i) => i % 2 === s);
      return own.some((c) => c.assumed) && !own.some((c) => !c.assumed && c.verdict !== "guard");
    });
    const { verdicts, terminal, markdown, status } = summariesOf(cases);
    const out = (what: string) => found.push(`${at}: ${what}`);
    for (const [name, text, lists] of [["terminal", terminal, true], ["comment", markdown, Boolean(assumed)], ["status", status, true]] as const) {
      const said = { proven: count(text, /(\d+) of \d+ /), total: count(text, /\d+ of (\d+) /), assumed: count(text, /(\d+) (?:test cases? (?:is|are) )?assumed/), guards: count(text, /(\d+) guards? still pass/) };
      const nothing = [...text.matchAll(/(\d+) (?:proves? nothing|flaky|fails?|tests? didn't run(?: before)?|not automated)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
      if (said.proven !== proven || said.total !== total) out(`the ${name} says ${said.proven} of ${said.total} agreed proven, it is ${proven} of ${total}`);
      if (said.assumed !== assumed) out(`the ${name} says ${said.assumed} assumed, it is ${assumed}`);
      if (said.guards !== guards) out(`the ${name} says ${said.guards} guards, it is ${guards}`);
      if (said.total + said.guards + said.assumed !== cases.length) out(`the ${name} counts add up to ${said.total + said.guards + said.assumed} of ${cases.length} test cases`);
      if (lists && nothing !== red) out(`the ${name} names ${nothing} test cases that are not proven or a guard, ${red} are`);
      if (assumed && !total && /\b0 of 0\b/.test(text)) out(`the ${name} says 0 of 0 when every test case is assumed or a guard`);
      if (assumed && !/nobody has agreed|not agreed yet/.test(text)) out(`the ${name} never says nobody has agreed it`);
      if (!assumed && /assumed/.test(text)) out(`the ${name} says assumed when none is`);
    }
    const head = markdown.split("\n")[0];
    if (passes(verdicts) !== (!red && !waiting.length)) out(`the run ${red || waiting.length ? "passes" : "does not pass"}, with ${red} test cases that are red and ${waiting.length} stories that rest on assumed test cases alone`);
    if (red || waiting.length) {
      if (/failed before, pass after/.test(status)) out("the status says failed before, pass after on a run that is red");
      if (assumed && /failed before your change, pass with it/.test(terminal)) out("the terminal says failed before your change, pass with it on a run that is red");
    }
    for (const [name, text] of [["terminal", terminal], ["comment", markdown]] as const) {
      const named = text.match(/yet\. (.*) ha(?:s|ve) no agreed test case to prove, so prove does not pass\./)?.[1].split(" and ").sort().join() ?? "";
      if (named !== waiting.join()) out(`the ${name} names "${named}" as resting on assumed test cases alone, it is "${waiting.join()}"`);
    }
    const toAgree = status.match(/agree (.*) in Tesna, then run this again/)?.[1].split(", ").sort().join() ?? "";
    if (toAgree !== (red ? "" : waiting.join())) out(`the status says to agree "${toAgree}", it is "${red ? "" : waiting.join()}"`);
    if (red) {
      if (!/\nNext:\n/.test(terminal)) out("the terminal has no Next: advice on a run that is red");
      const inHead = [...head.matchAll(/(\d+) (?:proves? nothing|flaky|fails?|tests? didn't run(?: before)?|not automated)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
      if (assumed && inHead !== red) out(`the comment's headline names ${inHead} of the ${red} test cases that are red`);
    } else if (total && !waiting.length && !/failed before, pass after/.test(status)) out("the status does not say failed before, pass after on a run that is green");
    for (const [name, text] of [["comment", markdown], ["status", status]] as const) if (/No agreed test(?:s| cases) yet/.test(text) !== Boolean(assumed && !agreed.length)) out(`the ${name} ${agreed.length ? "says no test case is agreed" : "does not say no test case is agreed"} when ${agreed.length} are`);
    for (const span of markdown.match(/`[^`]*`/g) ?? []) if ((span.match(/tesna agree/g) ?? []).length > 1) out(`the comment puts two agree commands in one code span: ${span}`);
    const stories = [...new Set(cases.flatMap((c, i) => (c.assumed ? [i % 2 ? "TES-2" : "TES-1"] : [])))];
    for (const story of ["TES-1", "TES-2"]) if (terminal.includes(`tesna agree ${story}`) !== stories.includes(story)) out(`the terminal ${stories.includes(story) ? "leaves out" : "names"} tesna agree ${story}`);
    if (assumed && !markdown.includes(`\`tesna agree ${stories[0]}`)) out("the comment leaves out the agree command");
    if ((terminal.match(/\(assumed\)/g) ?? []).length !== assumed) out("the terminal does not mark every assumed row, and only those");
    if ((markdown.match(/\(assumed, not agreed yet\)/g) ?? []).length !== assumed) out("the comment does not mark every assumed row, and only those");
  }
  return found;
}

const assumedResult = assumedCounterexamples();

test("the agreed counts leave out assumed test cases, each summary says how many are assumed, and the counts add up to the test cases", () => {
  if (assumedResult.length) assert.fail(`${assumedResult.length} counterexamples, the first of each:\n${assumedResult.slice(0, 12).map((c) => `- ${c}`).join("\n")}`);
});

test("an assumed test case gets the same verdict as one a person agreed", () => {
  const outcomes: (Outcome | undefined)[] = ["passed", "failed", "errored", "skipped", undefined];
  const bad: string[] = [];
  for (const before of outcomes) {
    for (const after of outcomes) {
      for (const guard of [false, true]) {
        for (const test_key of [null, "tes-1.pay"]) {
          const map = (o?: Outcome) => new Map<string, Outcome>(o ? [["tes-1.pay case", o]] : []);
          const base: Case = { story: "TES-1", title: TITLE, test_key, guard };
          const [agreed] = judge([base], map(before), map(after));
          const [assumed] = judge([{ ...base, assumed: true }], map(before), map(after));
          if (agreed.verdict !== assumed.verdict || agreed.before !== assumed.before || agreed.after !== assumed.after) bad.push(`${before ?? "missing"} -> ${after ?? "missing"}${guard ? " (guard)" : ""}${test_key ? "" : " without a key"}: ${agreed.verdict} agreed, ${assumed.verdict} assumed`);
          if (assumed.assumed !== true) bad.push(`${before ?? "missing"} -> ${after ?? "missing"}: the verdict lost assumed`);
        }
      }
    }
  }
  if (bad.length) assert.fail(`${bad.length} counterexamples:\n${bad.slice(0, 12).map((c) => `- ${c}`).join("\n")}`);
});

const SIDES: (Outcome | "missing")[] = ["passed", "failed", "errored", "skipped", "missing"];
const ELEMENT: Record<Outcome, string> = { passed: "", failed: "<failure message=\"expected 2\"/>", errored: "<error message=\"connect ECONNREFUSED 127.0.0.1:3000\"/>", skipped: "<skipped/>" };
const EVERY_PAIR = SIDES.flatMap((before) => SIDES.flatMap((after) => [false, true].map((guard) => ({ before, after, guard }))));

type Side = Outcome | "missing";
type Again = { before: Side[]; after: Side[] };

function everyRerun(): Again[] {
  const side = (n: number): Side[][] => (n === 0 ? [[]] : side(n - 1).flatMap((rest) => SIDES.map((o) => [...rest, o])));
  return side(RERUNS).flatMap((before) => side(RERUNS).map((after) => ({ before, after })));
}

const STORIES: Record<string, { before: Side; after: Side; guard: boolean; keyless?: boolean; assumed?: boolean; again?: Again }[]> = {
  "TES-1": EVERY_PAIR,
  "TES-2": [{ before: "failed", after: "passed", guard: false }, { before: "passed", after: "passed", guard: true }],
  "TES-3": [{ before: "failed", after: "passed", guard: false }, { before: "missing", after: "missing", guard: false, keyless: true }],
  "TES-4": [{ before: "failed", after: "passed", guard: false, keyless: true }],
  "TES-5": EVERY_PAIR.map((c) => ({ ...c, assumed: true })),
  "TES-6": [{ before: "failed", after: "passed", guard: false, assumed: true }, { before: "passed", after: "passed", guard: true, assumed: true }],
  "TES-7": [{ before: "failed", after: "passed", guard: false }, { before: "failed", after: "failed", guard: false, assumed: true }],
  "TES-8": [{ before: "failed", after: "passed", guard: false }, { before: "missing", after: "missing", guard: false, keyless: true, assumed: true }],
  "TES-9": everyRerun().map((again) => ({ before: "failed", after: "passed", guard: false, again })),
  "TES-10": [{ before: "failed", after: "passed", guard: false }],
  "TES-11": [{ before: "passed", after: "passed", guard: true }, { before: "failed", after: "passed", guard: false, assumed: true }],
  "TES-12": [{ before: "failed", after: "passed", guard: false }, { before: "failed", after: "passed", guard: false, assumed: true }, { before: "passed", after: "passed", guard: true, assumed: true }],
  "TES-13": [{ before: "passed", after: "passed", guard: true }],
};

const SILENT = new Set(["TES-10"]);

const caseKey = (story: string, i: number) => `${story.toLowerCase()}.c${i}`;

function report(side: "before" | "after", run: number) {
  const cases = Object.entries(STORIES).flatMap(([story, list]) =>
    list.flatMap((c, i) => {
      const outcome = run === 0 ? c[side] : (c.again?.[side][run - 1] ?? c[side]);
      return outcome === "missing" ? [] : [testcase(`${caseKey(story, i)} case ${i}`, ELEMENT[outcome])];
    }),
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
  let acceptsFlaky = true;
  const server = createServer((req, res) => {
    let sent = "";
    req.on("data", (c) => (sent += c));
    req.on("end", () => {
      if (req.method === "POST" && !acceptsFlaky && sent.includes('"proof":"flaky"')) {
        return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: 'results.0.proof: Invalid option: expected one of "proven"|"guard"|"proves_nothing"|"no_baseline"|"fails"|"not_run"' }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "POST" && req.url?.endsWith("/artifacts")) {
        return res.end(JSON.stringify({ artifact_id: "art-1", replaced: false }));
      }
      if (req.method === "POST") {
        uploads.push(JSON.parse(sent));
        return res.end(JSON.stringify({ matched: uploads.at(-1)!.results.length }));
      }
      if (req.url === "/api/v1/projects") return res.end(JSON.stringify({ projects: [] }));
      const story = decodeURIComponent(req.url!.split("/")[4]);
      const test_cases = STORIES[story].map((c, i) => ({ title: `${story} case ${i}`, test_key: c.keyless ? null : caseKey(story, i), guard: c.guard, assumed: c.assumed }));
      res.end(JSON.stringify({ title: story, test_cases }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const dir = await mkdtemp(join(tmpdir(), "tesna-verdicts-"));
  const cwd = process.cwd();
  const env = { ...process.env };
  const counts = join(dir, "counts");
  await mkdir(counts);
  Object.assign(process.env, { TESNA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, TESNA_TOKEN: "tsn_test", XDG_CONFIG_HOME: join(dir, ".config"), COUNTS: counts });
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
    await writeFile(join(dir, "tesna.yaml"), "project: TES\ntest: sh run.sh {junit} {files}\n");
    await writeFile(join(dir, "run.sh"), 'side=before; [ -f after.flag ] && side=after\nn=$(cat "$COUNTS/$side" 2>/dev/null || echo 0)\necho $((n+1)) > "$COUNTS/$side"\n[ -n "$SILENT" ] && [ "$n" -gt 0 ] && exit 1\ncp "report.$side.$n.xml" "$1"\n');
    for (let n = 0; n <= RERUNS; n++) for (const side of ["before", "after"] as const) await writeFile(join(dir, `report.${side}.${n}.xml`), report(side, n));
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    git("checkout", "-q", "-b", "tes-1-verdicts");
    await writeFile(join(dir, "after.flag"), "");
    await writeFile(join(dir, "verdicts.test.js"), Object.entries(STORIES).flatMap(([story, list]) => list.map((_, i) => `test("${caseKey(story, i)} case ${i}", () => {});\n`)).join(""));
    git("add", "-A");
    git("commit", "-q", "-m", "TES-1");
    process.chdir(dir);
    const wrong: string[] = [];
    const modes = Object.keys(STORIES).flatMap((story) => (story === "TES-9" ? [[story, true], [story, false]] : [[story, true]])) as [string, boolean][];
    for (const [story, accepts] of modes) {
      acceptsFlaky = accepts;
      process.env.SILENT = SILENT.has(story) ? "1" : "";
      for (const name of ["before", "after"]) await rm(join(counts, name), { force: true });
      const sent = uploads.length;
      const { code, out } = await capture(() => run(["prove", story, "--json"]));
      let verdicts: Verdict[];
      try {
        verdicts = JSON.parse(out).verdicts;
      } catch {
        wrong.push(`${story}: prove --json printed no verdicts (exit ${code})`);
        continue;
      }
      const shouldPass = verdicts.every((v) => OK.includes(v.verdict)) && (verdicts.some((v) => !v.assumed && v.verdict === "proven") || !verdicts.some((v) => v.assumed));
      if ((code === EXIT.ok) !== shouldPass) wrong.push(`${story}: the verdicts are ${verdicts.map((v) => v.verdict).join(", ")} and prove exited ${code}`);
      const verdictOf = new Map(verdicts.map((v) => [v.test_key, v]));
      verdicts.forEach((v, i) => {
        if (Boolean(v.assumed) !== Boolean(STORIES[story][i].assumed)) wrong.push(`${story}: test case ${i} is ${STORIES[story][i].assumed ? "assumed" : "agreed"} but the verdict says ${v.assumed ? "assumed" : "agreed"}`);
      });
      const sentKeys = uploads.slice(sent).flatMap((u) => u.results.map((r) => r.key)).sort();
      const ranKeys = verdicts.filter((v) => v.test_key && v.after && v.after !== "missing").map((v) => v.test_key).sort();
      if (sentKeys.join() !== ranKeys.join()) wrong.push(`${story}: the upload holds ${sentKeys.length} results, ${ranKeys.length} test cases ran`);
      for (const r of uploads.slice(sent).flatMap((u) => u.results)) {
        const v = verdictOf.get(r.key)!;
        if (r.status === "passed" && !OK.includes(v.verdict)) wrong.push(`${story}: ${v.before} -> ${v.after}${v.guard ? " (guard)" : ""} is ${v.verdict} but was uploaded as passed`);
        const expected = v.verdict === "flaky" && !accepts ? (v.after === "passed" ? "no_baseline" : "fails") : v.verdict;
        if (r.proof !== expected) wrong.push(`${story}: ${r.key} was uploaded with proof ${r.proof}, its verdict is ${v.verdict}${accepts ? "" : " and the server refused flaky"}`);
        if (v.verdict === "flaky" && (r.status === "passed" || r.proof === "proven" || r.proof === "guard")) wrong.push(`${story}: a flaky test case was uploaded as ${r.status} with proof ${r.proof}`);
      }
      if (SILENT.has(story) && verdicts.some((v) => v.verdict !== "flaky")) wrong.push(`${story}: every run after the first wrote no report, and the verdicts are ${verdicts.map((v) => v.verdict).join(", ")}, not flaky`);
      STORIES[story].forEach((c, i) => {
        if (!c.again) return;
        const sameBefore = [c.before, ...c.again.before].every((o) => o === c.before);
        const sameAfter = [c.after, ...c.again.after].every((o) => o === c.after);
        const want = sameBefore && sameAfter ? "proven" : "flaky";
        if (verdicts[i].verdict !== want) wrong.push(`${story}: the base ran ${[c.before, ...c.again.before].join(", ")} and the head ${[c.after, ...c.again.after].join(", ")}, the verdict is ${verdicts[i].verdict}, not ${want}`);
      });
    }
    acceptsFlaky = true;
    process.env.SILENT = "";
    for (const [stories, passed] of [[["TES-2", "TES-12"], true], [["TES-2", "TES-6"], false], [["TES-11", "TES-2"], false]] as const) {
      for (const name of ["before", "after"]) await rm(join(counts, name), { force: true });
      const { code } = await capture(() => run(["prove", ...stories, "--json"]));
      if ((code === EXIT.ok) !== passed) wrong.push(`${stories.join(" with ")}: prove exited ${code}, it should ${passed ? "" : "not "}pass`);
    }
    if (wrong.length) assert.fail(`${wrong.length} counterexamples:\n${wrong.map((w) => `- ${w}`).join("\n")}`);
  } finally {
    process.chdir(cwd);
    process.env = env;
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
