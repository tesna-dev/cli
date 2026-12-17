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

const Q = (code: string) => `"${code}"`;
const crlf = (text: string) => text.replace(/\n/g, "\r\n");
const HEAD = "name: Tesna prove\non: pull_request\njobs:\n  prove:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n    steps:\n      - uses: actions/checkout@v4\n";
const TESNA = "      - uses: tesna-dev/cli@v0\n";
const WITH_OLD = `        with:\n          binding: ${Q(OLD)}\n`;
const WITH_NEW = `        with:\n          binding: ${Q(NEW)}\n`;

type Row = { name: string; before: string; after: string | null };

const LAYOUTS: Row[] = [
  { name: "crlf with a binding", before: crlf(HEAD + TESNA + WITH_OLD), after: crlf(HEAD + TESNA + WITH_NEW) },
  { name: "crlf without a binding", before: crlf(HEAD + TESNA), after: crlf(HEAD + TESNA + WITH_NEW) },
  { name: "crlf with a with block and no binding", before: crlf(`${HEAD}${TESNA}        with:\n          working-directory: app\n`), after: crlf(`${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)}\n          working-directory: app\n`) },
  { name: "crlf without a final newline", before: crlf(HEAD + TESNA).trimEnd(), after: null },
  { name: "lf without a final newline", before: (HEAD + TESNA).trimEnd(), after: `${HEAD}${TESNA}${WITH_NEW}`.trimEnd() },
  {
    name: "another action's own binding input before the Tesna step",
    before: `${HEAD}      - uses: acme/deploy@v1\n        with:\n          binding: prod-db\n${TESNA}${WITH_OLD}`,
    after: `${HEAD}      - uses: acme/deploy@v1\n        with:\n          binding: prod-db\n${TESNA}${WITH_NEW}`,
  },
  {
    name: "another action's own binding input after a Tesna step with none",
    before: `${HEAD}${TESNA}      - uses: acme/deploy@v1\n        with:\n          binding: prod-db\n`,
    after: `${HEAD}${TESNA}${WITH_NEW}      - uses: acme/deploy@v1\n        with:\n          binding: prod-db\n`,
  },
  {
    name: "a binding line inside a run script",
    before: `${HEAD}      - run: |\n          cat <<EOF\n          binding: "keep"\n          uses: tesna-dev/cli@v9\n          EOF\n${TESNA}`,
    after: `${HEAD}      - run: |\n          cat <<EOF\n          binding: "keep"\n          uses: tesna-dev/cli@v9\n          EOF\n${TESNA}${WITH_NEW}`,
  },
  {
    name: "a binding line inside a run script after the Tesna step",
    before: `${HEAD}${TESNA}${WITH_OLD}      - run: |\n          binding: "keep"\n`,
    after: `${HEAD}${TESNA}${WITH_NEW}      - run: |\n          binding: "keep"\n`,
  },
  {
    name: "with children indented deeper than two spaces and a binding",
    before: `${HEAD}${TESNA}        with:\n            working-directory: app\n            binding: ${Q(OLD)}\n`,
    after: `${HEAD}${TESNA}        with:\n            working-directory: app\n            binding: ${Q(NEW)}\n`,
  },
  {
    name: "with children indented deeper than two spaces and no binding",
    before: `${HEAD}${TESNA}        with:\n            working-directory: app\n`,
    after: `${HEAD}${TESNA}        with:\n            binding: ${Q(NEW)}\n            working-directory: app\n`,
  },
  {
    name: "with written before uses",
    before: `${HEAD}      - name: Prove\n        with:\n          working-directory: app\n        uses: tesna-dev/cli@v0\n`,
    after: `${HEAD}      - name: Prove\n        with:\n          binding: ${Q(NEW)}\n          working-directory: app\n        uses: tesna-dev/cli@v0\n`,
  },
  {
    name: "with written first in the step and a binding",
    before: `${HEAD}      - with:\n          binding: ${Q(OLD)}\n        uses: tesna-dev/cli@v0\n`,
    after: `${HEAD}      - with:\n          binding: ${Q(NEW)}\n        uses: tesna-dev/cli@v0\n`,
  },
  { name: "flow style with", before: `${HEAD}${TESNA}        with: { working-directory: app }\n`, after: null },
  { name: "flow style with holding a binding", before: `${HEAD}${TESNA}        with: { binding: ${Q(OLD)} }\n`, after: null },
  { name: "a block scalar folded binding", before: `${HEAD}${TESNA}        with:\n          binding: >-\n            ${OLD}\n`, after: null },
  { name: "a block scalar literal binding", before: `${HEAD}${TESNA}        with:\n          binding: |\n            ${OLD}\n`, after: null },
  { name: "a multi-line plain binding", before: `${HEAD}${TESNA}        with:\n          binding: ${OLD}\n            continued\n`, after: null },
  { name: "a binding that holds a nested value", before: `${HEAD}${TESNA}        with:\n          binding:\n            a: b\n`, after: null },
  { name: "with holding a list", before: `${HEAD}${TESNA}        with:\n          - binding\n`, after: null },
  { name: "an anchored with", before: `${HEAD}${TESNA}        with: *shared\n`, after: null },
  { name: "two bindings in one with block", before: `${HEAD}${TESNA}        with:\n          binding: a\n          binding: b\n`, after: null },
  { name: "two with blocks in one step", before: `${HEAD}${TESNA}        with:\n          binding: a\n        with:\n          binding: b\n`, after: null },
  {
    name: "two Tesna steps that both have a binding",
    before: `${HEAD}${TESNA}${WITH_OLD}${TESNA}${WITH_OLD}`,
    after: `${HEAD}${TESNA}${WITH_NEW}${TESNA}${WITH_NEW}`,
  },
  {
    name: "two Tesna steps where one has no binding",
    before: `${HEAD}${TESNA}${WITH_OLD}${TESNA}        with:\n          working-directory: app\n`,
    after: `${HEAD}${TESNA}${WITH_NEW}${TESNA}        with:\n          binding: ${Q(NEW)}\n          working-directory: app\n`,
  },
  {
    name: "single quotes with a trailing comment",
    before: `${HEAD}${TESNA}        with:\n          binding: '${OLD}' # keep this\n`,
    after: `${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)} # keep this\n`,
  },
  {
    name: "a plain value with a trailing comment",
    before: `${HEAD}${TESNA}        with:\n          binding: ${OLD}   # keep this\n`,
    after: `${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)}   # keep this\n`,
  },
  {
    name: "an empty value",
    before: `${HEAD}${TESNA}        with:\n          binding:\n          working-directory: app\n`,
    after: `${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)}\n          working-directory: app\n`,
  },
  {
    name: "an empty value with a comment",
    before: `${HEAD}${TESNA}        with:\n          binding: # filled in by init\n`,
    after: `${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)} # filled in by init\n`,
  },
  { name: "a secrets value", before: `${HEAD}${TESNA}        with:\n          binding: \${{ secrets.TESNA_BINDING }}\n`, after: null },
  { name: "a quoted secrets value", before: `${HEAD}${TESNA}        with:\n          binding: "\${{ secrets.TESNA_BINDING }}"\n`, after: null },
  {
    name: "a commented binding and none else",
    before: `${HEAD}${TESNA}        with:\n          # binding: "old"\n          working-directory: app\n`,
    after: `${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)}\n          # binding: "old"\n          working-directory: app\n`,
  },
  {
    name: "a binding under env inside the Tesna step is not the input",
    before: `${HEAD}${TESNA}        env:\n          binding: nothing\n        with:\n          token: x\n`,
    after: `${HEAD}${TESNA}        env:\n          binding: nothing\n        with:\n          binding: ${Q(NEW)}\n          token: x\n`,
  },
  {
    name: "a with block with no children",
    before: `${HEAD}${TESNA}        with:\n      - run: echo done\n`,
    after: `${HEAD}${TESNA}        with:\n          binding: ${Q(NEW)}\n      - run: echo done\n`,
  },
  { name: "a quoted binding key", before: `${HEAD}${TESNA}        with:\n          "binding": '${OLD}'\n`, after: `${HEAD}${TESNA}        with:\n          "binding": ${Q(NEW)}\n` },
  {
    name: "a quoted uses with a trailing comment",
    before: `${HEAD}      - uses: "tesna-dev/cli@v0" # pinned\n`,
    after: `${HEAD}      - uses: "tesna-dev/cli@v0" # pinned\n${WITH_NEW}`,
  },
  { name: "no Tesna step at all", before: `${HEAD}      - run: npx @tesna-dev/cli prove\n        env:\n          TESNA_BINDING: \${{ secrets.B }}\n`, after: null },
  { name: "a uses line whose value goes on", before: `${HEAD}      - uses: tesna-dev/cli@v0\n          more\n`, after: null },
];

test("every workflow layout either gets one new binding value and nothing else, or is refused untouched", () => {
  for (const row of LAYOUTS) {
    const got = withBinding(row.before, NEW);
    assert.equal(got, row.after ?? undefined, row.name);
    if (got === undefined) continue;
    assert.equal(withBinding(got, NEW), got, `${row.name}: a second run changes nothing`);
    assert.doesNotMatch(got, new RegExp(OLD), row.name);
    if (row.before.includes("\r\n")) assert.doesNotMatch(got, /(?<!\r)\n/, `${row.name}: line endings kept`);
    else assert.doesNotMatch(got, /\r/, row.name);
  }
});

test("every workflow init writes takes a new code in one place and nothing else changes", async () => {
  const kits: [string, Record<string, string>, string][] = [
    ["npm", { "package.json": "{}", "package-lock.json": "{}" }, ""],
    ["npm in a folder", { "package.json": "{}", "package-lock.json": "{}" }, "app"],
    ["pnpm", { "package.json": "{}", "pnpm-lock.yaml": "" }, ""],
    ["pnpm pinned in a folder", { "package.json": '{"packageManager":"pnpm@10.1.0"}', "pnpm-lock.yaml": "", "app/package.json": "{}" }, "app"],
    ["bun", { "package.json": "{}", "bun.lock": "" }, ""],
  ];
  for (const [name, files, sub] of kits) {
    await inDir(files, (dir) => {
      const bound = workflow(dir, sub, "x", { binding: OLD });
      const unbound = workflow(dir, sub, "x", {});
      const step = unbound.lastIndexOf(TESNA) + TESNA.length;
      const added = sub
        ? `${unbound.slice(0, step)}        with:\n          binding: ${Q(NEW)}\n${unbound.slice(step + "        with:\n".length)}`
        : `${unbound.slice(0, step)}${WITH_NEW}${unbound.slice(step)}`;
      for (const as of [(text: string) => text, crlf]) {
        assert.equal(withBinding(as(bound), NEW), as(bound.replace(OLD, NEW)), `${name} with a code`);
        assert.equal(withBinding(as(unbound), NEW), as(added), `${name} without a code`);
      }
    });
  }
});
