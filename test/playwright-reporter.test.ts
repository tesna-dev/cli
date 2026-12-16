import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PRELOAD, REPORTER } from "../src/playwright-reporter.ts";

type Step = { category: string; title: string; duration: number; error?: Err; steps: Step[] };
type Err = { message?: string; stack?: string; location?: object };

const hook = (title: string, steps: Step[] = [], error?: Err, duration = 1): Step => ({ category: "hook", title, duration, error, steps });
const before = (...steps: Step[]) => hook("Before Hooks", steps, steps.find((s) => s.error)?.error);
const after = (...steps: Step[]) => hook("After Hooks", steps, steps.find((s) => s.error)?.error, steps.some((s) => s.duration < 0) ? -1 : 1);
const body = (error?: Err): Step => ({ category: "expect", title: 'Expect "toBe"', duration: 1, error, steps: [] });
const stacked: Err = { message: "boom", stack: "Error: boom\n at x" };
const located: Err = { message: "late", location: { file: "a.spec.ts", line: 1, column: 1 } };
const bare: Err = { message: "" };

type Attempt = { steps: Step[]; errors: Err[] };

const START = 1_700_000_000_000;
const UP = { w: 0, t: START - 5, up: true };

function run(attempts: Attempt[], env = true, path = ["", "one", "a.spec.ts", "describe", "t"], notes: object[] = [UP]) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-reporter-"));
  const file = join(dir, "reporter.cjs");
  try {
    writeFileSync(file, REPORTER);
    if (env) process.env.TESNA_PLAYWRIGHT_FACTS = join(dir, "facts.json");
    writeFileSync(join(dir, "unhandled.log"), notes.map((n) => JSON.stringify(n)).join("\n"));
    process.env.TESNA_PLAYWRIGHT_UNHANDLED = join(dir, "unhandled.log");
    const reporter = new (createRequire(import.meta.url)(file))();
    for (const a of attempts) reporter.onTestEnd({ titlePath: () => path }, { steps: a.steps, errors: a.errors, workerIndex: 0, startTime: new Date(START) });
    reporter.onEnd();
    return existsSync(join(dir, "facts.json")) ? (JSON.parse(readFileSync(join(dir, "facts.json"), "utf8")) as Record<string, boolean[][]>) : undefined;
  } finally {
    delete process.env.TESNA_PLAYWRIGHT_FACTS;
    delete process.env.TESNA_PLAYWRIGHT_UNHANDLED;
    rmSync(dir, { recursive: true, force: true });
  }
}

const facts = (attempts: Attempt[], notes?: object[]) => Object.values(run(attempts, true, undefined, notes)!)[0];

test("the reporter is a CommonJS file, so Playwright loads it in a CommonJS or an ES module project alike", () => {
  assert.match(REPORTER, /module\.exports = /);
  assert.doesNotMatch(REPORTER, /^(?:export|import) /m);
});

test("the reporter keys a test by its title path, which every Playwright version has, not by the type of its suites", () => {
  assert.deepEqual(Object.keys(run([{ steps: [before(), body(stacked)], errors: [stacked] }], true, ["", "chromium", "tests/a.spec.ts", "describe", "t"])!), ["chromium\u0001tests/a.spec.ts\u0001describe › t"]);
});

test("an error in the body, with every hook and fixture finished, is a failed check", () => {
  assert.deepEqual(facts([{ steps: [before(), body(stacked), after()], errors: [stacked] }]), [[true, true]]);
});

test("a test that has no Before Hooks step at all is not a failed check", () => {
  assert.deepEqual(facts([{ steps: [body(stacked), after()], errors: [stacked] }]), [[false, true]]);
});

test("an error in a hook or fixture before the body is not a failed check, even when something else raised too", () => {
  const failing = before(hook("beforeEach hook", [], stacked));
  assert.deepEqual(facts([{ steps: [failing, after()], errors: [stacked] }]), [[false, false]]);
  assert.deepEqual(facts([{ steps: [failing, after()], errors: [stacked, located] }]), [[false, true]]);
});

test("a hook that rejects with no value leaves no error on its step and an error with no stack, so it is not a failed check", () => {
  assert.deepEqual(facts([{ steps: [before(hook("beforeEach hook")), body(), after()], errors: [bare] }]), [[true, false]]);
});

test("an after-hook or teardown that never finished is not a failed check, even with an error in the body", () => {
  const fixture: Step = { category: "fixture", title: 'Fixture "page"', duration: -1, steps: [] };
  for (const unfinished of [hook("afterEach hook", [], undefined, -1), hook("afterAll hook", [], undefined, -1), fixture]) {
    assert.deepEqual(facts([{ steps: [before(), body(stacked), after(unfinished)], errors: [stacked] }]), [[false, true]]);
  }
});

test("an after-hook that finished, with an action inside it that never did, is not a failed check", () => {
  const click: Step = { category: "pw:api", title: "Click locator('#nope')", duration: -1, steps: [] };
  const timedOut: Err = { message: "Test timeout of 6000ms exceeded while running afterEach hook.", stack: "Error: t" };
  const ended: Err = { message: "locator.click: Test ended.", stack: "Error: t\n at x" };
  assert.deepEqual(facts([{ steps: [before(), body(), after(hook("afterEach hook", [click], timedOut))], errors: [timedOut, ended] }]), [[false, true]]);
});

test("an after-hook that finished with an error is not a failed check when the body passed, and is one when the body failed", () => {
  const failing = after(hook("afterEach hook", [], stacked));
  assert.deepEqual(facts([{ steps: [before(), body(), failing], errors: [stacked] }]), [[true, false]]);
  assert.deepEqual(facts([{ steps: [before(), body(located), failing], errors: [located, stacked] }]), [[true, true]]);
});

test("a step that only looks like a hook because Playwright 1.40 titles it with the body's error does not own that error", () => {
  assert.deepEqual(facts([{ steps: [before(), hook("Error: boom", [], stacked), after()], errors: [stacked] }]), [[true, true]]);
});

test("every attempt gets its own fact, and nothing is written when Tesna did not ask for facts", () => {
  const attempt = { steps: [before(), body(stacked), after()], errors: [stacked] };
  const crashed = { steps: [before(hook("beforeEach hook", [], stacked))], errors: [stacked] };
  assert.deepEqual(facts([attempt, attempt, crashed]), [[true, true], [true, true], [false, false]]);
  assert.equal(run([attempt], false), undefined);
});

test("an error thrown outside any test code while the test ran is not a failed check, whatever step the tree puts it under", () => {
  const attempt = { steps: [before(), body(), after()], errors: [stacked] };
  assert.deepEqual(facts([attempt], [UP]), [[true, true]]);
  assert.deepEqual(facts([attempt], [UP, { w: 0, t: START + 50 }]), [[true, false]]);
  assert.deepEqual(facts([attempt], [UP, { w: 0, t: START + 5000 }]), [[true, false]]);
  assert.deepEqual(facts([attempt], [UP, { w: 1, t: START + 50 }, { w: 0, t: START - 1 }]), [[true, true]]);
});

test("an error is not a failed check when Tesna did not see the worker start, so its note about stray errors could be missing", () => {
  const attempt = { steps: [before(), body(stacked), after()], errors: [stacked] };
  assert.deepEqual(facts([attempt], []), [[true, false]]);
  assert.deepEqual(facts([attempt], [{ w: 1, t: START, up: true }]), [[true, false]]);
});

function worker(script: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-preload-"));
  try {
    writeFileSync(join(dir, "unhandled.cjs"), PRELOAD);
    const log = join(dir, "unhandled.log");
    const done = spawnSync(process.execPath, ["-e", script], { env: { ...process.env, NODE_OPTIONS: `--require "${join(dir, "unhandled.cjs")}"`, TESNA_PLAYWRIGHT_UNHANDLED: log, ...env }, encoding: "utf8" });
    const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    return { status: done.status, lines };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a Playwright worker notes that it is up, an uncaught exception and an unhandled rejection, and still dies of both as it would", () => {
  const up = worker("setTimeout(() => {}, 100)", { TEST_WORKER_INDEX: "2" });
  assert.deepEqual(up.lines.map((l) => [l.w, l.up]), [[2, true]]);
  const thrown = worker("setTimeout(() => { throw new Error('late') }, 50)", { TEST_WORKER_INDEX: "2" });
  assert.ok(thrown.lines.some((l) => !l.up));
  assert.notEqual(thrown.status, 0);
  const rejected = worker("setTimeout(() => { Promise.reject(new Error('late')) }, 50)", { TEST_WORKER_INDEX: "2" });
  assert.ok(rejected.lines.some((l) => !l.up));
  assert.notEqual(rejected.status, 0);
  const handled = worker("process.on('unhandledRejection', () => {}); setTimeout(() => { Promise.reject(new Error('late')) }, 50); setTimeout(() => {}, 200)", { TEST_WORKER_INDEX: "2" });
  assert.ok(handled.lines.some((l) => !l.up));
  assert.equal(handled.status, 0);
});

test("a process that is not a Playwright worker writes nothing and keeps its own behaviour", () => {
  const plain = worker("setTimeout(() => { Promise.reject(new Error('late')) }, 50)", {});
  assert.deepEqual(plain.lines, []);
  assert.notEqual(plain.status, 0);
  assert.equal(worker("setTimeout(() => {}, 50)", {}).status, 0);
});
