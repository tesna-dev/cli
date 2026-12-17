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

const ME = process.pid;
const begin = (pid: number, id = "t1", parent = ME) => `b ${pid} ${parent} ${id}`;
const note = (pid: number) => `n ${pid}`;
const UP = [begin(100)];

function run(attempts: Attempt[], env = true, path = ["", "one", "a.spec.ts", "describe", "t"], notes: string[] = UP) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-reporter-"));
  const file = join(dir, "reporter.cjs");
  try {
    writeFileSync(file, REPORTER);
    if (env) process.env.TESNA_PLAYWRIGHT_FACTS = join(dir, "facts.json");
    writeFileSync(join(dir, "unhandled.log"), notes.join("\n"));
    process.env.TESNA_PLAYWRIGHT_UNHANDLED = join(dir, "unhandled.log");
    const reporter = new (createRequire(import.meta.url)(file))();
    for (const a of attempts) reporter.onTestEnd({ id: "t1", titlePath: () => path }, { steps: a.steps, errors: a.errors });
    reporter.onEnd();
    return existsSync(join(dir, "facts.json")) ? (JSON.parse(readFileSync(join(dir, "facts.json"), "utf8")) as Record<string, boolean[][]>) : undefined;
  } finally {
    delete process.env.TESNA_PLAYWRIGHT_FACTS;
    delete process.env.TESNA_PLAYWRIGHT_UNHANDLED;
    rmSync(dir, { recursive: true, force: true });
  }
}

const facts = (attempts: Attempt[], notes?: string[]) => Object.values(run(attempts, true, undefined, notes)!)[0];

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
  assert.deepEqual(facts([attempt, attempt, crashed], [begin(100), begin(100), begin(100)]), [[true, true, true], [true, true, true], [false, false, true]]);
  assert.equal(run([attempt], false), undefined);
});

test("an error thrown outside any test code while the test ran is not a failed check, whatever step the tree puts it under", () => {
  const attempt = { steps: [before(), body(), after()], errors: [stacked] };
  assert.deepEqual(facts([attempt], UP), [[true, true, true]]);
  assert.deepEqual(facts([attempt], [...UP, note(100)]), [[true, false, true]]);
  assert.deepEqual(facts([attempt], [...UP, note(101), note(100)]), [[true, false, true]]);
  assert.deepEqual(facts([attempt], [note(100), ...UP, note(101)]), [[true, true, true]]);
});

test("a note counts against the attempt that was running in that process, found by the order of the file and not by any clock", () => {
  const attempt = { steps: [before(), body(), after()], errors: [stacked] };
  const notes = [begin(100), note(100), begin(100), begin(101), note(101)];
  assert.deepEqual(facts([attempt, attempt], notes.slice(0, 3)), [[true, false, true], [true, true, true]]);
  assert.deepEqual(facts([attempt, attempt, attempt], notes), [[true, false, true], [true, true, true], [true, false, true]]);
  assert.deepEqual(facts([attempt, attempt], [begin(100), begin(100), note(100)]), [[true, true, true], [true, false, true]]);
});

test("whether Tesna's script saw the test start in the worker is its own fact, kept apart from whether an error came from the body", () => {
  const attempt = { steps: [before(), body(stacked), after()], errors: [stacked] };
  assert.deepEqual(facts([attempt], []), [[true, true, false]]);
  assert.deepEqual(facts([attempt], [begin(100, "t2")]), [[true, true, false]]);
  assert.deepEqual(facts([attempt], [begin(100, "t1", ME + 1)]), [[true, true, false]]);
  assert.deepEqual(facts([attempt, attempt], UP), [[true, true, true], [true, true, false]]);
});

test("a file that cannot be read means the script was not seen, and the reporter keeps reading the environment it started with", () => {
  const attempt = { steps: [before(), body(stacked), after()], errors: [stacked] };
  const dir = mkdtempSync(join(tmpdir(), "tesna-reporter-"));
  const file = join(dir, "reporter.cjs");
  try {
    writeFileSync(file, REPORTER);
    writeFileSync(join(dir, "unhandled.log"), `${UP.join("\n")}\n`);
    process.env.TESNA_PLAYWRIGHT_FACTS = join(dir, "facts.json");
    process.env.TESNA_PLAYWRIGHT_UNHANDLED = join(dir, "unhandled.log");
    const reporter = new (createRequire(import.meta.url)(file))();
    const env = process.env;
    process.env = { PATH: env.PATH } as NodeJS.ProcessEnv;
    try {
      reporter.onTestEnd({ id: "t1", titlePath: () => ["", "one", "a.spec.ts", "t"] }, { steps: attempt.steps, errors: attempt.errors });
      reporter.onEnd();
    } finally {
      process.env = env;
    }
    assert.deepEqual(Object.values(JSON.parse(readFileSync(join(dir, "facts.json"), "utf8"))), [[[true, true, true]]]);
  } finally {
    delete process.env.TESNA_PLAYWRIGHT_FACTS;
    delete process.env.TESNA_PLAYWRIGHT_UNHANDLED;
    rmSync(dir, { recursive: true, force: true });
  }
});

const PRELOAD = fileURLToPath(new URL("../src/preload.cjs", import.meta.url));

const FORK = `const child = require("node:child_process").fork(process.argv[1], [], { env: JSON.parse(process.argv[2]), stdio: ["ignore", "inherit", "inherit", "ipc"] });
const messages = [];
child.on("message", (m) => messages.push(m));
child.on("exit", (code) => { require("node:fs").writeFileSync(process.argv[3], JSON.stringify(messages)); process.exit(code); });`;

function worker(script: string, env: Record<string, string> = {}, ipc = false, options = `--require "${PRELOAD}"`) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-preload-"));
  try {
    const log = join(dir, "unhandled.log");
    const all = { ...process.env, NODE_OPTIONS: options, TESNA_PLAYWRIGHT_UNHANDLED: log, ...env };
    writeFileSync(join(dir, "worker.cjs"), script);
    const done = ipc
      ? spawnSync(process.execPath, ["-e", FORK, join(dir, "worker.cjs"), JSON.stringify(all), join(dir, "messages.json")], { env: { ...process.env, NODE_OPTIONS: undefined }, encoding: "utf8", timeout: 20000 })
      : spawnSync(process.execPath, [join(dir, "worker.cjs")], { env: all, encoding: "utf8", timeout: 20000 });
    const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    const messages = existsSync(join(dir, "messages.json")) ? (JSON.parse(readFileSync(join(dir, "messages.json"), "utf8")) as unknown[]) : [];
    return { status: done.status, lines, messages, stdout: done.stdout, stderr: done.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PLAYWRIGHT_LIKE = "process.on('uncaughtException', () => {}); process.on('unhandledRejection', () => {});";
const HANDLERS = "const on = require('node:events').prototype.on; on.call(process, 'uncaughtException', () => {}); on.call(process, 'unhandledRejection', () => {}); on.call(process, 'unhandledRejection', () => {});";
const BEGIN = `process.send({ method: "__dispatch__", params: { method: "testBegin", params: { testId: "abc-1", startWallTime: 0 } } });`;

test("a Playwright worker notes that a test began, an uncaught exception and an unhandled rejection that its own handlers take, in that order", () => {
  const begun = worker(`${PLAYWRIGHT_LIKE} ${BEGIN} setTimeout(() => {}, 50)`, {}, true);
  assert.deepEqual(begun.lines.map((l) => l.replace(/\d+/g, "N")), ["b N N abc-N"]);
  assert.match(begun.lines[0], /^b \d+ \d+ abc-1$/);
  for (const late of ["throw new Error('late')", "Promise.reject(new Error('late'))", "Promise.reject()"]) {
    const noted = worker(`${PLAYWRIGHT_LIKE} ${BEGIN} setTimeout(() => { ${late} }, 50); setTimeout(() => {}, 150)`, {}, true);
    assert.deepEqual(noted.lines.map((l) => l[0]), ["b", "n"], late);
    assert.equal(noted.lines[0].split(" ")[1], noted.lines[1].split(" ")[1], late);
    assert.equal(noted.status, 0, late);
  }
});

test("a worker whose handlers are added after the script is noted, and a process with no IPC channel is left entirely alone", () => {
  const lateHandler = worker(`${BEGIN} setTimeout(() => process.on('unhandledRejection', () => {}), 20); setTimeout(() => { Promise.reject(new Error('late')) }, 60); setTimeout(() => {}, 150)`, {}, true);
  assert.deepEqual(lateHandler.lines.map((l) => l[0]), ["b", "n"]);
  assert.equal(lateHandler.status, 0);
  const script = `${PLAYWRIGHT_LIKE} setTimeout(() => { throw new Error('late') }, 50); setTimeout(() => {}, 150)`;
  assert.deepEqual(worker(script, { TEST_WORKER_INDEX: "2" }).lines, []);
});

test("the listeners the script adds are the four the README names, and nothing else changes in a process with an IPC channel", () => {
  const listeners = "console.log(JSON.stringify(['uncaughtExceptionMonitor', 'newListener', 'removeListener', 'unhandledRejection', 'uncaughtException', 'warning'].map((e) => process.listenerCount(e))) + ' ' + process.eventNames().length)";
  const count = (script: string, options?: string) => {
    const out = worker(script, {}, true, options).stdout.trim().split(" ");
    return { each: JSON.parse(out[0]) as number[], names: Number(out[1]) };
  };
  const diff = (script: string) => {
    const [without, withIt] = [count(script, ""), count(script)];
    return { each: withIt.each.map((n, i) => n - without.each[i]), names: withIt.names - without.names };
  };
  assert.deepEqual(diff(listeners), { each: [1, 1, 1, 0, 0, 0], names: 1 });
  assert.deepEqual(diff("process.on('unhandledRejection', () => {}); " + listeners), { each: [1, 1, 1, 1, 0, 0], names: 1 });
});

test("a process with an IPC channel passes every message through unchanged, and the script starts no timer", () => {
  const send = `const sent = [process.send({ a: 1 }), process.send("two"), process.send(${JSON.stringify({ method: "__dispatch__", params: { method: "testBegin", params: { testId: "x" } } })})]; console.log(JSON.stringify(sent), process.getActiveResourcesInfo().filter((r) => r === "Timeout").length, typeof process.send);`;
  const without = worker(send, {}, true, "");
  const withIt = worker(send, {}, true);
  assert.equal(withIt.stdout, without.stdout);
  assert.deepEqual(withIt.messages, without.messages);
  assert.equal(withIt.messages.length, 3);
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
    writeFileSync(join(dir, "worker.cjs"), `process.on('unhandledRejection', () => {}); process.on('uncaughtException', () => {}); ${BEGIN} setTimeout(() => { throw new Error('late') }, 20); setTimeout(() => { Promise.reject(new Error('late')) }, 40); setTimeout(() => {}, 150)`);
    const env = JSON.stringify({ ...process.env, NODE_OPTIONS: `--require "${PRELOAD}"`, TESNA_PLAYWRIGHT_UNHANDLED: join(dir, "no", "such", "folder", "unhandled.log") });
    const done = spawnSync(process.execPath, ["-e", FORK, join(dir, "worker.cjs"), env, join(dir, "messages.json")], { env: { ...process.env, NODE_OPTIONS: undefined }, encoding: "utf8", timeout: 20000 });
    assert.equal(done.status, 0);
    assert.equal(done.stderr, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const SABOTAGE: Record<string, string> = {
  "Date.now an hour ahead": "const real = Date.now; Date.now = () => real() + 3.6e6;",
  "Date.now an hour behind": "const real = Date.now; Date.now = () => real() - 3.6e6;",
  "Date replaced by a class": "const R = Date; globalThis.Date = class extends R { static now() { return 0; } };",
  "hrtime and performance.now faked": "process.hrtime = Object.assign(() => [0, 0], { bigint: () => 0n }); performance.now = () => 0;",
  "process.env replaced": "process.env = { PATH: process.env.PATH };",
  "process.env replaced and frozen": "process.env = Object.freeze({});",
  "TEST_WORKER_INDEX deleted": "delete process.env.TEST_WORKER_INDEX;",
  "fs.appendFileSync replaced": "require('node:fs').appendFileSync = () => {};",
  "every fs write replaced": "for (const n of ['appendFileSync', 'writeFileSync', 'openSync', 'writeSync', 'closeSync']) require('node:fs')[n] = () => { throw new Error('no'); };",
  "JSON.stringify replaced": "JSON.stringify = () => '{}';",
  "process.on replaced": "process.on = () => process;",
  "process.emit wrapped": "const e = process.emit; process.emit = function () { return e.apply(this, arguments); };",
  "process.listeners and Array.prototype.includes replaced": "process.listeners = () => []; Array.prototype.includes = () => false;",
  "process.pid and process.ppid replaced": "Object.defineProperty(process, 'pid', { value: 1 }); Object.defineProperty(process, 'ppid', { value: 1 });",
};

test("a test that replaces the clock, the environment or a built-in after the script loaded does not hide a test's start or an uncaught error from it", () => {
  for (const [name, sabotage] of Object.entries(SABOTAGE)) {
    const done = worker(`const ids = [process.pid, process.ppid].join(" "); console.log(ids); ${sabotage} ${HANDLERS} ${BEGIN} setTimeout(() => { Promise.reject(new Error('late')) }, 30); setTimeout(() => {}, 120)`, { TEST_WORKER_INDEX: "2" }, true);
    const [pid, ppid] = done.stdout.trim().split(" ");
    assert.deepEqual(done.lines, [`b ${pid} ${ppid} abc-1`, `n ${pid}`], name);
  }
});

test("a test that replaces process.send keeps Playwright from reporting anything, so the script has nothing to say and the reporter reads the test as not seen", () => {
  const done = worker(`${PLAYWRIGHT_LIKE} process.send = () => true; ${BEGIN} setTimeout(() => {}, 30)`, {}, true);
  assert.deepEqual(done.lines, []);
});
