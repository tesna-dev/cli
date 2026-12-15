import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { REPORTER } from "../src/playwright-reporter.ts";

type Step = { category: string; title: string; duration: number; error?: { message: string; stack: string }; steps: Step[] };
type Raw = { project: string; file: string; titlePath: string[]; steps: Step[]; errors: { message: string; stack: string }[] };

const WANTED: Record<string, [boolean, boolean]> = {
  "tes-1.b12": [true, false],
  "tes-1.b9": [true, true],
  "tes-1.b4": [true, true],
  "tes-1.b18": [true, true],
  "tes-1.c1": [false, false],
  "tes-1.c3": [true, true],
  "tes-1.c4": [true, false],
  "tes-1.d2": [true, false],
  "tes-1.x1": [true, true],
  "tes-1.x2": [true, true],
  "tes-1.x3": [true, false],
  "tes-1.h5": [false, false],
  "tes-1.f4": [false, false],
  "tes-1.a5": [true, false],
  "tes-1.k1": [false, true],
  "tes-1.k2": [true, true],
  "tes-1.o1": [false, false],
  "tes-1.o5": [true, false],
  "tes-1.s1": [true, true],
};

async function recorded(raws: Raw[], env = true) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-reporter-"));
  try {
    writeFileSync(join(dir, "reporter.mjs"), REPORTER);
    const Reporter = (await import(pathToFileURL(join(dir, "reporter.mjs")).href)).default;
    const facts = join(dir, "facts.json");
    if (env) process.env.TESNA_PLAYWRIGHT_FACTS = facts;
    else delete process.env.TESNA_PLAYWRIGHT_FACTS;
    const reporter = new Reporter();
    assert.equal(reporter.printsToStdio(), false);
    for (const raw of raws) {
      const test = { titlePath: () => raw.titlePath, parent: { type: "file", title: raw.file, parent: { type: "project", title: raw.project, parent: { type: "root", title: "" } } } };
      reporter.onTestEnd(test, { steps: raw.steps, errors: raw.errors });
    }
    reporter.onEnd();
    return env ? JSON.parse(readFileSync(facts, "utf8")) : undefined;
  } finally {
    delete process.env.TESNA_PLAYWRIGHT_FACTS;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the reporter counts a test whose report has no step for the hooks before the body as one that did not run", async () => {
  const error = { message: "boom", stack: "boom\n at x" };
  const facts = await recorded([{ project: "", file: "a.spec.ts", titlePath: ["", "", "a.spec.ts", "t"], steps: [], errors: [error] }]);
  assert.deepEqual(Object.values(facts), [[[false, true]]]);
});

for (const version of ["1.58.2", "1.66.0"]) {
  const raws: Raw[] = JSON.parse(readFileSync(new URL(`./fixtures/runners/playwright-${version}-raw.json`, import.meta.url), "utf8"));

  test(`the reporter records, from the step tree and errors Playwright ${version} really gave it, whether the hooks before the body finished and whether an error came from outside the hooks`, async () => {
    const facts = await recorded(raws);
    const got = Object.fromEntries(Object.entries(facts).map(([key, attempts]) => [key.match(/tes-1\.\w+/)![0], (attempts as boolean[][])[0]]));
    assert.deepEqual(got, WANTED);
  });

  test(`the reporter records every attempt of a test and writes nothing when Tesna did not ask for it (Playwright ${version})`, async () => {
    const twice = await recorded([raws[0], raws[0]]);
    assert.deepEqual(Object.values(twice).map((a) => (a as unknown[]).length), [2]);
    assert.equal(await recorded(raws, false), undefined);
  });
}
