import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Code, measure, table } from "./replay.ts";

const here = dirname(fileURLToPath(import.meta.url));
const flag = (name: string, fallback?: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
};

const runner = flag("runner", "playwright")!;
const version = flag("version", "")!;
const scratch = resolve(flag("scratch", process.env.ORACLE_SCRATCH ?? "")!);
const root = resolve(flag("src", join(here, "../.."))!);
const out = flag("out");
const only = flag("only");
const browsers = flag("browsers", "no") === "yes";
if (!scratch) throw new Error("pass --scratch <folder holding node_modules for each runner version>");

const prove = await import(pathToFileURL(join(root, "src/prove.ts")).href);
const reporter = await import(pathToFileURL(join(root, "src/playwright-reporter.ts")).href);
const code: Code = { ...prove, REPORTER: reporter.REPORTER };
const ctx = { scratch, version, prove, code, only, browsers, here };

const runners = {
  playwright: async () => (await import("./record-playwright.ts")).runPlaywright(ctx),
  pytest: async () => (await import("./record-python.ts")).runPython(ctx),
  vitest: async () => (await import("./record-js.ts")).runJs("vitest", ctx),
  jest: async () => (await import("./record-js.ts")).runJs("jest", ctx),
} as const;

export type Ctx = typeof ctx;

const shapes = await runners[runner as keyof typeof runners]();
const { rows, mismatched } = await measure(code, shapes);
console.log(table(rows));
for (const row of rows) {
  for (const s of row.offenders) console.log(`SAFE   ${row.runner} ${row.version} x${s.count} ${s.note}`);
  for (const s of row.misses) console.log(`USEFUL ${row.runner} ${row.version} x${s.count} ${s.note}`);
}
console.log(`replay differs from the real run in ${mismatched} of ${shapes.length} shapes`);
if (out) {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, `${JSON.stringify(shapes.map(({ was, ...s }) => ({ ...s, ids: s.ids.slice(0, 3) })))}\n`);
}
