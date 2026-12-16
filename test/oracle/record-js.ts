import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "./record.ts";
import { jsCases } from "./js.ts";
import type { Shape, Truth } from "./replay.ts";
import { addShape, put, textOf } from "./store.ts";
import { readFileSync } from "node:fs";

const COMMAND = { vitest: "npx vitest run {files} --reporter=junit --outputFile={junit}", jest: "npx jest {files} --reporters=default --reporters=jest-junit" } as const;
const NAME = { vitest: "Vitest", jest: "Jest" } as const;

export async function runJs(flavor: "vitest" | "jest", { scratch, version, prove, code, only }: Ctx) {
  const cases = jsCases(flavor).filter((c) => !only || c.id === only || c.description.includes(only));
  const dir = join(scratch, "run", `${flavor}-${version}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "marks"), { recursive: true });
  for (const c of cases) put(dir, c.files);
  put(dir, flavor === "vitest" ? { "package.json": `{"type":"module"}`, "vitest.config.js": `export default { test: { testTimeout: 800, hookTimeout: 800 } };\n` } : { "package.json": `{}`, "jest.config.js": `module.exports = { testTimeout: 800 };\n` });
  symlinkSync(join(scratch, "js", "node_modules"), join(dir, "node_modules"), "dir");
  process.env.MARK = join(dir, "marks");
  const junit = join(dir, "junit.xml");
  const results = await prove.runTests(dir, COMMAND[flavor], [], true, undefined, junit);
  const xml = readFileSync(junit, "utf8");
  const shapes = new Map<string, Shape>();
  for (const c of cases) {
    const truth: Truth = { reached: existsSync(join(dir, "marks", `${c.id}.log`)) && readFileSync(join(dir, "marks", `${c.id}.log`), "utf8").includes("check"), failsAtCheck: c.failsAtCheck };
    const reading = code.find(results, { story: "TES-1", title: c.key, test_key: c.key }) ?? "missing";
    addShape(shapes, { runner: NAME[flavor], version, config: "default", command: COMMAND[flavor], c, dirs: [dir], truth, xml: textOf(xml, c.key), reading });
  }
  return [...shapes.values()];
}
