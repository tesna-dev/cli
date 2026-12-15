import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { withBinding, workflow } from "../src/ci.ts";

async function inDir(files: Record<string, string>, fn: (dir: string) => Promise<void> | void) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-binding-test-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(dir, name, ".."), { recursive: true });
      await writeFile(join(dir, name), text);
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const OLD = "b2xkYmluZGluZ2NvZGUxMjM0NTY3";
const NEW = "bmV3YmluZGluZ2NvZGUxMjM0NTY3";

const changedLines = (before: string, after: string) => {
  const a = before.split("\n");
  const b = after.split("\n");
  return { same: a.length === b.length, changed: b.filter((line, i) => line !== a[i]) };
};

test("a new binding code replaces the old one and nothing else in the workflow changes", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}" }, (dir) => {
    const before = `# my own note\n${workflow(dir, "", "x", { binding: OLD })}# trailing note\n`;
    const after = withBinding(before, NEW);
    assert.deepEqual(changedLines(before, after ?? ""), { same: true, changed: [`          binding: "${NEW}"`] });
    assert.equal(withBinding(before, OLD), before);
    const commented = before.replace(`binding: "${OLD}"`, `binding: '${OLD}' # keep this`);
    assert.equal(withBinding(commented, NEW)?.includes(`binding: "${NEW}" # keep this`), true);
    assert.doesNotMatch(after ?? "", new RegExp(OLD));
  });
});

test("a workflow written once the repository was bound gets its binding code added under the action", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}" }, (dir) => {
    const plain = workflow(dir, "", "x", {});
    const added = withBinding(plain, NEW) ?? "";
    assert.equal(added.replace(`        with:\n          binding: "${NEW}"\n`, ""), plain);
    assert.match(added, /- uses: tesna-dev\/cli@v0\n {8}with:\n {10}binding: "bmV3/);
    const inFolder = workflow(dir, "app", "x", {});
    const withFolder = withBinding(inFolder, NEW) ?? "";
    assert.match(withFolder, /- uses: tesna-dev\/cli@v0\n {8}with:\n {10}binding: "bmV3[^\n]*\n {10}working-directory: app\n$/);
    assert.equal(ciModeOf(withFolder), true);
  });
});

const ciModeOf = (text: string) => /^\s*binding:\s*\S/m.test(text);

test("every action step gets the code, a commented one is ignored, and a workflow with nowhere to put it is reported", () => {
  const two = "jobs:\n  a:\n    steps:\n      - uses: tesna-dev/cli@v0\n      - uses: tesna-dev/cli@v0\n        with:\n          working-directory: x\n";
  const both = withBinding(two, NEW) ?? "";
  assert.equal(both.match(/binding: "bmV3/g)?.length, 2);
  assert.equal(both.includes("working-directory: x"), true);
  const commented = "steps:\n  # binding: \"old\"\n  - uses: tesna-dev/cli@v0\n";
  assert.match(withBinding(commented, NEW) ?? "", /# binding: "old"\n {2}- uses: tesna-dev\/cli@v0\n {4}with:\n {6}binding: "bmV3/);
  assert.equal(withBinding("steps:\n  - run: npx @tesna-dev/cli prove\n    env:\n      TESNA_BINDING: ${{ secrets.B }}\n", NEW), undefined);
});
