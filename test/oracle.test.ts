import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { REPORTER } from "../src/playwright-reporter.ts";
import * as prove from "../src/prove.ts";
import { type Code, measure, replay, type Shape, table } from "./oracle/replay.ts";

const code: Code = { ...prove, REPORTER };
const dir = new URL("./oracle/recorded/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".json.gz")).sort();
const recorded = new Map(files.map((f) => [f.replace(/\.json\.gz$/, ""), JSON.parse(gunzipSync(readFileSync(new URL(f, dir))).toString("utf8")) as Shape[]]));

const KNOWN_UNSAFE: Record<string, number> = { vitest: 14, jest: 25 };
const PLAYWRIGHT = [...recorded.keys()].filter((k) => k.startsWith("playwright-"));
const BROWSER = PLAYWRIGHT.filter((k) => /-1\.(?:58|66)\./.test(k));

const rows = new Map<string, Awaited<ReturnType<typeof measure>>["rows"]>();
const mismatched = new Map<string, number>();
for (const [name, shapes] of recorded) {
  const measured = await measure(code, shapes);
  rows.set(name, measured.rows);
  mismatched.set(name, measured.mismatched);
}

async function readings(file: string, description: string, config?: string) {
  const found = recorded.get(file)!.filter((s) => (!config || s.config === config) && s.note.split(" | ").some((n) => n === `${s.config} ${description}`));
  assert.ok(found.length, `${file} has no recorded shape for "${description}"`);
  return [...new Set(await Promise.all(found.map((s) => replay(code, s))))].sort();
}

const WITH_THE_SHIPPED_SCRIPT = ["playwright-1.58.2"];

test("the recordings made with the shipped preload keep the reading of the real run for every shape, and replaying them through the code gives the same reading", () => {
  for (const name of WITH_THE_SHIPPED_SCRIPT) {
    const shapes = recorded.get(name)!;
    assert.deepEqual(shapes.filter((s) => s.was === undefined).map((s) => s.note), [], `${name} has shapes with no real reading`);
    assert.equal(mismatched.get(name), 0, `${name}: replay differs from the real run`);
  }
  for (const [name, count] of mismatched) assert.equal(count, 0, `${name}: replay differs from the real run in ${count} shapes`);
});

test("the recorded runs cover Playwright 1.40.1, 1.45.3, 1.50.1, 1.58.2 and 1.66.0, pytest, Vitest and Jest", () => {
  assert.deepEqual([...recorded.keys()], ["jest", "playwright-1.40.1", "playwright-1.45.3", "playwright-1.50.1", "playwright-1.58.2", "playwright-1.66.0", "pytest", "vitest"]);
  console.log(`\n${table([...rows.values()].flat())}`);
});

for (const [name] of recorded) {
  const [row] = rows.get(name)!;
  const known = KNOWN_UNSAFE[name];
  test(
    known === undefined
      ? `${row.runner} ${row.version}: no test whose body did not reach its check, or whose check passed, reads as a failed check (${row.cases} recorded cases)`
      : `${row.runner}: the cases that read as a failed check without a failed check number ${known} and may only go down (the fix is another pull request)`,
    () => {
      const unsafe = row.offenders.map((s) => `${s.note} x${s.count}`);
      if (known === undefined) assert.deepEqual(unsafe, []);
      else assert.ok(row.unsafe <= known, `${row.unsafe} unsafe, expected at most ${known}:\n${unsafe.slice(0, 10).join("\n")}`);
    },
  );
}

test("a body that fails its own check is a failed check on every Playwright version: an assertion, a throw, a throw in a helper", async () => {
  for (const file of PLAYWRIGHT) {
    for (const description of ["check expect in body", "check throw in body", "check throw in helper", "check soft in body", "check testTimeout in body"]) {
      assert.deepEqual(await readings(file, description), ["failed"], `${file}: ${description}`);
    }
    assert.deepEqual(await readings(file, "check pass"), ["passed"], file);
  }
});

test("a body that waits on an action for an element that is not there, or times out its own assertion, is a failed check", async () => {
  for (const file of BROWSER) {
    for (const description of ["check waitForever in body", "check actionTimeout in body", "check expectLocator in body"]) {
      assert.deepEqual(await readings(file, description), ["failed"], `${file}: ${description}`);
    }
  }
});

test("finding 1: an afterEach, a fixture teardown or an afterAll that waits on a Playwright action while the body passed is never a failed check", async () => {
  for (const file of BROWSER) {
    for (const site of ["afterEach", "teardown", "afterAll"]) {
      for (const kind of ["waitForever", "actionTimeout", "expectLocator"]) {
        assert.ok(!(await readings(file, `${site} ${kind} and check pass`)).includes("failed"), `${file}: ${site} ${kind}`);
      }
    }
  }
});

test("finding 2: a beforeEach, a fixture or a beforeAll that throws or rejects with no value is never a failed check", async () => {
  for (const file of PLAYWRIGHT) {
    for (const site of ["beforeAll", "beforeEach", "fixture", "workerFixture", "autoFixture", "otherFileFixture"]) {
      for (const kind of ["throwUndefined", "rejectEmpty", "rejectNull", "throwString"]) {
        assert.ok(!(await readings(file, `${site} ${kind} and check pass`)).includes("failed"), `${file}: ${site} ${kind}`);
      }
    }
  }
});

test("finding 3: on Playwright 1.40.1 and 1.45.3, which do not publish the type of a suite, a body that fails is a failed check, not an unreadable one", async () => {
  for (const file of ["playwright-1.40.1", "playwright-1.45.3"]) assert.deepEqual(await readings(file, "check expect in body"), ["failed"], file);
});

test("finding 5: behind a wrapper script, a unittest setUp, setUpClass, tearDown or addCleanup that raises is never a failed check, and a body that raises still is", async () => {
  for (const site of ["setUp", "setUpClass", "tearDown", "addCleanup"]) {
    for (const kind of ["raise", "assert", "fail", "raiseBare"]) {
      assert.ok(!(await readings("pytest", `unittest ${site} ${kind} and check pass`, "wrapper")).includes("failed"), `${site} ${kind}`);
    }
  }
  assert.deepEqual(await readings("pytest", "unittest check raise in body", "wrapper"), ["failed"]);
  assert.deepEqual(await readings("pytest", "unittest check assert in body", "wrapper"), ["failed"]);
});

test("finding 6: when the option does not reach pytest, nothing reads as a failed check", async () => {
  for (const description of ["unittest check assert in body", "function check assert in body", "function check raise in helper"]) {
    assert.ok(!(await readings("pytest", description, "noenv")).includes("failed"), description);
  }
});

const FAKED = ["dateAheadAtLoad", "dateBehindAtLoad", "dateClassAtLoad", "clocksFakedAtLoad", "envReplacedAtLoad", "envFrozenAtLoad", "workerIndexDeletedAtLoad", "dateFixedInBody", "envReplacedInBody", "workerIndexDeletedInBody", "appendFileSyncReplaced", "fileWritesReplaced", "jsonStringifyReplaced", "processOnReplaced", "processEmitWrapped"];
const LEGIT = ["fakeTimersInBody", "pageClockInBody"];

test("finding 1 of round 5: a test that fakes the clock or replaces the environment or a built-in, with a floating rejection and a passing check, is never a failed check", async () => {
  for (const fake of [...FAKED, ...LEGIT]) {
    assert.ok(!(await readings("playwright-1.58.2", `fake ${fake} and check floating in body`)).includes("failed"), fake);
  }
});

test("finding 1 of round 5: a test that fakes the clock for real, with a plain expect, a soft expect or a throw that fails, is still a failed check", async () => {
  for (const fake of [...FAKED, ...LEGIT]) {
    for (const check of ["expect", "soft", "throw"]) {
      assert.deepEqual(await readings("playwright-1.58.2", `fake ${fake} and check ${check} in body`), ["failed"], `${fake} ${check}`);
    }
  }
});
