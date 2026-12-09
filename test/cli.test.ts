import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENTS_SECTION, EXIT, run, withAgentsSection } from "../src/cli.ts";

test("adds the Tesna section once, after existing content", () => {
  const once = withAgentsSection("# My repo\n\nRules.\n");
  assert.match(once, /^# My repo\n\nRules\.\n\n## Tesna/);
  assert.equal(withAgentsSection(once), once);
  assert.equal(withAgentsSection(""), AGENTS_SECTION);
});

test("unknown commands and missing keys are usage errors", async () => {
  await assert.rejects(run(["nope"]), (e: { code: number }) => e.code === EXIT.usage);
  await assert.rejects(run(["story"]), (e: { code: number }) => e.code === EXIT.usage);
});

test("without a token it asks you to sign in instead of calling Tesna", async () => {
  delete process.env.TESNA_TOKEN;
  process.env.XDG_CONFIG_HOME = "/nonexistent-tesna-test";
  await assert.rejects(run(["todo"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /tesna init/.test(e.message));
});

test("an unreachable Tesna exits with 3 so agents keep working", async () => {
  process.env.TESNA_TOKEN = "tsp_test";
  process.env.TESNA_URL = "http://127.0.0.1:9";
  await assert.rejects(run(["todo"]), (e: { code: number }) => e.code === EXIT.unreachable);
});
