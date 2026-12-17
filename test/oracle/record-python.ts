import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "./record.ts";
import { pytestCases } from "./python.ts";
import type { Shape, Truth } from "./replay.ts";
import { addShape, put, textOf } from "./store.ts";

export async function runPython({ scratch, version, prove, code, only }: Ctx) {
  const cases = pytestCases().filter((c) => !only || c.id === only || c.description.includes(only));
  const python = join(scratch, "venv", "bin", "python");
  const commands = {
    direct: `${python} -m pytest --junitxml={junit} {files}`,
    wrapper: `sh run-tests.sh --junitxml={junit} {files}`,
    noenv: `env -u PYTEST_ADDOPTS ${python} -m pytest --junitxml={junit} {files}`,
    xdist: `${python} -m pytest -n 2 --junitxml={junit} {files}`,
  };
  const shapes = new Map<string, Shape>();
  for (const [config, command] of Object.entries(commands)) {
    const groups = [cases.filter((c) => !c.description.includes("module ")), ...cases.filter((c) => c.description.includes("module ")).map((c) => [c])].filter((g) => g.length);
    for (const [i, group] of groups.entries()) {
      const dir = join(scratch, "run", `pytest-${config}-${i}`);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(join(dir, "marks"), { recursive: true });
      for (const c of group) put(dir, c.files);
      put(dir, { "run-tests.sh": `exec ${python} -m pytest "$@"\n` });
      process.env.MARK = join(dir, "marks");
      const junit = join(dir, "junit.xml");
      const results = await prove.runTests(dir, command, [], true, undefined, junit);
      const xml = readFileSync(junit, "utf8");
      for (const c of group) {
        const log = join(dir, "marks", `${c.id}.log`);
        const truth: Truth = { reached: existsSync(log) && readFileSync(log, "utf8").includes("check"), failsAtCheck: c.failsAtCheck };
        const reading = code.find(results, { story: "TES-1", title: c.key, test_key: c.key }) ?? "missing";
        addShape(shapes, { runner: "pytest", version, config, command, c, dirs: [dir, scratch], truth, xml: textOf(xml, c.key), reading });
      }
    }
  }
  return [...shapes.values()];
}
