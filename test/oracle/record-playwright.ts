import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "./record.ts";
import { playwrightCases } from "./playwright.ts";
import type { RawTest, Shape, Truth } from "./replay.ts";
import { addShape, put, textOf } from "./store.ts";

function marks(dir: string, id: string) {
  const file = join(dir, `${id}.log`);
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")) : [];
  return (kind: string, retry: number, project: string) => lines.some(([k, r, p]) => k === kind && Number(r) === retry && p === project);
}

export async function runPlaywright({ scratch, version, prove, code, only, browsers, here }: Ctx) {
  const cases = playwrightCases().filter((c) => (browsers || !c.browser) && (!only || c.id === only || c.description.includes(only)));
  const shapes = new Map<string, Shape>();
  const original = process.env.NODE_OPTIONS;
  for (const retries of [0, 2]) {
    for (const projects of [1, 2]) {
      const config = `retries${retries}-projects${projects}`;
      const dir = join(scratch, "run", `${version}-${config}`);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(join(dir, "marks"), { recursive: true });
      for (const c of cases) put(dir, c.files);
      const names = ["one", "two"].slice(0, projects);
      put(dir, {
        "package.json": `{"type":"module"}`,
        "playwright.config.ts": `import { defineConfig } from "@playwright/test";\nexport default defineConfig({ testDir: "tests", timeout: ${browsers ? 6000 : 1500}, workers: 4, retries: ${retries}, projects: ${JSON.stringify(names.map((name) => ({ name, use: browsers ? { browserName: "chromium" } : {} })))} });\n`,
      });
      symlinkSync(join(scratch, "pw", version, "node_modules"), join(dir, "node_modules"), "dir");
      const junit = join(dir, "junit.xml");
      const rawFile = join(dir, "raw.json");
      process.env.MARK = join(dir, "marks");
      process.env.TESNA_ORACLE_RAW = rawFile;
      process.env.TESNA_ORACLE_EVENTS = join(dir, "events.log");
      process.env.NODE_OPTIONS = [original, `--require "${join(here, "events-preload.cjs")}"`].filter(Boolean).join(" ");
      process.env.PLAYWRIGHT_BROWSERS_PATH = join(scratch, "browsers");
      const results = await prove.runTests(dir, `npx playwright test {files} --reporter=junit,${join(here, "dump-reporter.cjs")}`, [], true, undefined, junit);
      const xml = readFileSync(junit, "utf8");
      const dump: (RawTest & { project?: string })[] = JSON.parse(readFileSync(rawFile, "utf8"));
      for (const c of cases) {
        const mine = dump.filter((d) => d.titlePath.some((t) => t.includes(c.key)));
        const marked = marks(join(dir, "marks"), c.id);
        const truth: Truth = { reached: mine.length > 0 && mine.every((d) => marked("check", d.retry, d.project ?? "")), failsAtCheck: c.failsAtCheck };
        const reading = code.find(results, { story: "TES-1", title: c.key, test_key: c.key }) ?? "missing";
        addShape(shapes, { runner: "Playwright", version, config, command: "npx playwright test {files} --reporter=junit", c, dirs: [dir], truth, xml: textOf(xml, c.key), raw: mine, reading });
      }
    }
  }
  return [...shapes.values()];
}
