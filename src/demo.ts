import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Case, detectRunner, git } from "./prove.ts";

export const DEMO_STORY = "DEMO-1";

export const DEMO_VERDICTS = "proven,guard,proves_nothing";

const BEFORE = `export function price(cents, code) {
  return cents;
}
`;

const AFTER = `export function price(cents, code) {
  return code === "SAVE10" ? Math.round(cents * 0.9) : cents;
}
`;

const TESTS = `import assert from "node:assert/strict";
import test from "node:test";
import { price } from "./price.mjs";

test("demo-1.save10 takes 10% off", () => {
  assert.equal(price(2000, "SAVE10"), 1800);
});

test("demo-1.no-code keeps the price", () => {
  assert.equal(price(2000), 2000);
});

test("demo-1.never-negative is never below zero", () => {
  assert.ok(price(0, "SAVE10") >= 0);
});
`;

const CASES: Case[] = [
  { story: DEMO_STORY, story_title: "Discount codes", title: "SAVE10 takes 10% off the price", test_key: "demo-1.save10" },
  { story: DEMO_STORY, story_title: "Discount codes", title: "A price with no code stays the same", test_key: "demo-1.no-code", guard: true },
  { story: DEMO_STORY, story_title: "Discount codes", title: "A price is never negative", test_key: "demo-1.never-negative" },
];

export async function createDemo() {
  const dir = await mkdtemp(join(tmpdir(), "tesna-demo-"));
  const commit = async (message: string) => {
    await git(["add", "-A"], dir);
    await git(["-c", "user.name=Tesna", "-c", "user.email=demo@tesna.dev", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message], dir);
  };
  await git(["init", "-q", "-b", "main"], dir);
  await writeFile(join(dir, "price.mjs"), BEFORE);
  await commit("Add price");
  const base = await git(["rev-parse", "HEAD"], dir);
  await writeFile(join(dir, "price.mjs"), AFTER);
  await writeFile(join(dir, "price.test.mjs"), TESTS);
  await commit("SAVE10 takes 10% off");
  return { dir, base, test: detectRunner({ scripts: { test: "node --test" } })!.test, cases: CASES };
}
