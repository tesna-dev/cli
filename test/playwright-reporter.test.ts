import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { REPORTER } from "../src/playwright-reporter.ts";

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
  assert.deepEqual(facts([{ steps: [before(), body(stacked), after()], errors: [stacked] }]), [[true, true, true]]);
});

test("a test that has no Before Hooks step at all is not a failed check", () => {
  assert.deepEqual(facts([{ steps: [body(stacked), after()], errors: [stacked] }]), [[false, true, true]]);
});

test("an error in a hook or fixture before the body is not a failed check, even when something else raised too", () => {
  const failing = before(hook("beforeEach hook", [], stacked));
  assert.deepEqual(facts([{ steps: [failing, after()], errors: [stacked] }]), [[false, false, true]]);
  assert.deepEqual(facts([{ steps: [failing, after()], errors: [stacked, located] }]), [[false, true, true]]);
});

test("a hook that rejects with no value leaves no error on its step and an error with no stack, so it is not a failed check", () => {
  assert.deepEqual(facts([{ steps: [before(hook("beforeEach hook")), body(), after()], errors: [bare] }]), [[true, false, true]]);
});

test("an after-hook or teardown that never finished is not a failed check, even with an error in the body", () => {
  const fixture: Step = { category: "fixture", title: 'Fixture "page"', duration: -1, steps: [] };
  for (const unfinished of [hook("afterEach hook", [], undefined, -1), hook("afterAll hook", [], undefined, -1), fixture]) {
    assert.deepEqual(facts([{ steps: [before(), body(stacked), after(unfinished)], errors: [stacked] }]), [[false, true, true]]);
  }
});

test("an after-hook that finished, with an action inside it that never did, is not a failed check", () => {
  const click: Step = { category: "pw:api", title: "Click locator('#nope')", duration: -1, steps: [] };
  const timedOut: Err = { message: "Test timeout of 6000ms exceeded while running afterEach hook.", stack: "Error: t" };
  const ended: Err = { message: "locator.click: Test ended.", stack: "Error: t\n at x" };
  assert.deepEqual(facts([{ steps: [before(), body(), after(hook("afterEach hook", [click], timedOut))], errors: [timedOut, ended] }]), [[false, true, true]]);
});

test("an after-hook that finished with an error is not a failed check when the body passed, and is one when the body failed", () => {
  const failing = after(hook("afterEach hook", [], stacked));
  assert.deepEqual(facts([{ steps: [before(), body(), failing], errors: [stacked] }]), [[true, false, true]]);
  assert.deepEqual(facts([{ steps: [before(), body(located), failing], errors: [located, stacked] }]), [[true, true, true]]);
});

test("a step that only looks like a hook because Playwright 1.40 titles it with the body's error does not own that error", () => {
  assert.deepEqual(facts([{ steps: [before(), hook("Error: boom", [], stacked), after()], errors: [stacked] }]), [[true, true, true]]);
});

test("every attempt gets its own fact, and nothing is written when Tesna did not ask for facts", () => {
  const attempt = { steps: [before(), body(stacked), after()], errors: [stacked] };
  const crashed = { steps: [before(hook("beforeEach hook", [], stacked))], errors: [stacked] };
  assert.deepEqual(facts([attempt, attempt, crashed]), [[true, true, true], [true, true, true], [false, false, true]]);
  assert.equal(run([attempt], false), undefined);
});

test("an error thrown outside any test code while the test ran is not a failed check, whatever step the tree puts it under", () => {
  const attempt = { steps: [before(), body(), after()], errors: [stacked] };
  assert.deepEqual(facts([attempt], [UP]), [[true, true, true]]);
  assert.deepEqual(facts([attempt], [UP, { w: 0, t: START + 50 }]), [[true, false, true]]);
  assert.deepEqual(facts([attempt], [UP, { w: 0, t: START + 5000 }]), [[true, false, true]]);
  assert.deepEqual(facts([attempt], [UP, { w: 1, t: START + 50 }, { w: 0, t: START - 1 }]), [[true, true, true]]);
});

test("whether Tesna's script was loaded in the worker is its own fact, kept apart from whether an error came from the body", () => {
  const attempt = { steps: [before(), body(stacked), after()], errors: [stacked] };
  assert.deepEqual(facts([attempt], []), [[true, true, false]]);
  assert.deepEqual(facts([attempt], [{ w: 1, t: START, up: true }]), [[true, true, false]]);
  assert.deepEqual(facts([attempt, attempt], [UP, { w: 0, t: START + 1 }]), [[true, false, true], [true, false, true]]);
});

const PRELOAD = fileURLToPath(new URL("../src/preload.cjs", import.meta.url));

const FORK = `require("node:child_process").fork(process.argv[1], [], { env: JSON.parse(process.argv[2]), stdio: ["ignore", "inherit", "inherit", "ipc"] }).on("exit", (code) => process.exit(code));`;

function worker(script: string, env: Record<string, string>, ipc = false) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-preload-"));
  try {
    const log = join(dir, "unhandled.log");
    const all = { ...process.env, NODE_OPTIONS: `--require "${PRELOAD}"`, TESNA_PLAYWRIGHT_UNHANDLED: log, ...env };
    writeFileSync(join(dir, "worker.cjs"), script);
    const done = ipc
      ? spawnSync(process.execPath, ["-e", FORK, join(dir, "worker.cjs"), JSON.stringify(all)], { env: { ...process.env, NODE_OPTIONS: undefined }, encoding: "utf8", timeout: 20000 })
      : spawnSync(process.execPath, [join(dir, "worker.cjs")], { env: all, encoding: "utf8", timeout: 20000 });
    const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    return { status: done.status, lines, stdout: done.stdout, stderr: done.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PLAYWRIGHT_LIKE = "process.on('uncaughtException', () => {}); process.on('unhandledRejection', () => {});";

test("a Playwright worker notes that it is up, an uncaught exception and an unhandled rejection that its own handlers take", () => {
  const up = worker(`${PLAYWRIGHT_LIKE} setTimeout(() => {}, 100)`, { TEST_WORKER_INDEX: "2" }, true);
  assert.deepEqual(up.lines.map((l) => [l.w, l.up]), [[2, true]]);
  for (const late of ["throw new Error('late')", "Promise.reject(new Error('late'))", "Promise.reject()"]) {
    const noted = worker(`${PLAYWRIGHT_LIKE} setTimeout(() => { ${late} }, 50); setTimeout(() => {}, 150)`, { TEST_WORKER_INDEX: "2" }, true);
    assert.ok(noted.lines.some((l) => !l.up), late);
    assert.equal(noted.status, 0, late);
  }
});

test("a worker whose handlers are added after the script is noted, and a process with no IPC channel is left entirely alone", () => {
  const lateHandler = worker("setTimeout(() => process.on('unhandledRejection', () => {}), 20); setTimeout(() => { Promise.reject(new Error('late')) }, 60); setTimeout(() => {}, 150)", { TEST_WORKER_INDEX: "2" }, true);
  assert.ok(lateHandler.lines.some((l) => !l.up));
  assert.equal(lateHandler.status, 0);
  const script = `${PLAYWRIGHT_LIKE} setTimeout(() => { throw new Error('late') }, 50); setTimeout(() => {}, 150)`;
  assert.deepEqual(worker(script, { TEST_WORKER_INDEX: "2" }).lines, []);
  assert.deepEqual(worker(script, {}, true).lines, []);
  const listeners = "console.log(JSON.stringify(['uncaughtExceptionMonitor', 'newListener', 'removeListener', 'unhandledRejection'].map((e) => process.listenerCount(e))))";
  assert.equal(worker(listeners, { TEST_WORKER_INDEX: "2" }).stdout, worker(listeners, { TEST_WORKER_INDEX: "2", NODE_OPTIONS: "" }).stdout);
});

test("the up note comes only from a process with an IPC channel, which every Playwright worker has, and a worker that starts before its index is set still notes it", () => {
  assert.deepEqual(worker("setTimeout(() => {}, 100)", { TEST_WORKER_INDEX: "2" }).lines, []);
  assert.deepEqual(worker("setTimeout(() => {}, 100)", {}, true).lines, []);
  const later = worker("setTimeout(() => { process.env.TEST_WORKER_INDEX = '4'; }, 50); setTimeout(() => {}, 200)", {}, true);
  assert.deepEqual(later.lines.map((l) => [l.w, l.up]), [[4, true]]);
});

test("a rejection that nobody handles is never swallowed because the script is loaded: it ends the process, with or without a handler that was removed again", () => {
  for (const script of [
    "setTimeout(() => { Promise.reject(new Error('late')) }, 30)",
    "const h = () => {}; process.on('unhandledRejection', h); process.off('unhandledRejection', h); setTimeout(() => { Promise.reject(new Error('late')) }, 30)",
    "process.once('unhandledRejection', () => {}); Promise.reject(1); setTimeout(() => { Promise.reject(new Error('late')) }, 60)",
    "process.on('unhandledRejection', () => {}); process.removeAllListeners('unhandledRejection'); setTimeout(() => { Promise.reject(new Error('late')) }, 30)",
    "const a = () => {}; const b = () => {}; process.on('unhandledRejection', a); process.on('unhandledRejection', b); process.off('unhandledRejection', a); process.off('unhandledRejection', b); setTimeout(() => { Promise.reject(new Error('late')) }, 30)",
  ]) {
    for (const ipc of [false, true]) {
      assert.notEqual(worker(script, { TEST_WORKER_INDEX: "2" }, ipc).status, 0, script);
      assert.notEqual(worker(script, {}, ipc).status, 0, script);
    }
  }
});

test("the script never keeps a process alive, and never changes it when its notes cannot be written", () => {
  assert.equal(worker("", {}, true).status, 0);
  const dir = mkdtempSync(join(tmpdir(), "tesna-preload-"));
  try {
    writeFileSync(join(dir, "worker.cjs"), "process.on('unhandledRejection', () => {}); process.on('uncaughtException', () => {}); setTimeout(() => { throw new Error('late') }, 20); setTimeout(() => { Promise.reject(new Error('late')) }, 40); setTimeout(() => {}, 150)");
    const env = JSON.stringify({ ...process.env, TEST_WORKER_INDEX: "1", NODE_OPTIONS: `--require "${PRELOAD}"`, TESNA_PLAYWRIGHT_UNHANDLED: join(dir, "no", "such", "folder", "unhandled.log") });
    const done = spawnSync(process.execPath, ["-e", FORK, join(dir, "worker.cjs"), env], { env: { ...process.env, NODE_OPTIONS: undefined }, encoding: "utf8", timeout: 20000 });
    assert.equal(done.status, 0);
    assert.equal(done.stderr, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the script stops looking for a worker index after a minute", () => {
  const cleared: unknown[] = [];
  const timer = { unref() {} };
  let tick = () => {};
  const process = { send() {}, env: {}, on() {}, listeners: () => [], removeListener() {} };
  runInNewContext(readFileSync(PRELOAD, "utf8"), { process, require: createRequire(import.meta.url), setInterval: (f: () => void) => ((tick = f), timer), clearInterval: (t: unknown) => cleared.push(t) });
  for (let i = 0; i < 6000; i++) tick();
  assert.deepEqual(cleared, []);
  tick();
  assert.deepEqual(cleared, [timer]);
});
