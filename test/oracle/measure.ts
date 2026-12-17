import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Code, measure, table } from "./replay.ts";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const root = resolve(flag("src") ?? join(here, "../.."));
const files = args.filter((a, i) => /\.json(?:\.gz)?$/.test(a) && args[i - 1] !== "--src");

const prove = await import(pathToFileURL(join(root, "src/prove.ts")).href);
const reporter = await import(pathToFileURL(join(root, "src/playwright-reporter.ts")).href);
const code: Code = { ...prove, REPORTER: reporter.REPORTER };
const shapes = files.flatMap((f) => JSON.parse(f.endsWith(".gz") ? gunzipSync(readFileSync(f)).toString("utf8") : readFileSync(f, "utf8")));
const { rows, mismatched } = await measure(code, shapes);
console.log(table(rows));
if (args.includes("--verbose")) {
  for (const row of rows) {
    for (const s of row.offenders) console.log(`SAFE   ${row.runner} ${row.version} x${s.count} ${s.note}`);
    for (const s of row.misses) console.log(`USEFUL ${row.runner} ${row.version} x${s.count} ${s.note}`);
  }
}
void mismatched;
