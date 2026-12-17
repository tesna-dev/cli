import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MODES = ["throw", "strict", "warn", "none", "warn-with-error-code"] as const;
export const HANDLERS = ["none", "rejection", "exception", "both", "rejection added then removed", "rejection removeAllListeners"] as const;
export const TRIGGERS = ["rejectError", "rejectEmpty", "timerThrow"] as const;
export const PLACES = ["plain", "child"] as const;
export const SETUPS = ["no IPC channel", "IPC channel", "IPC channel and worker index"] as const;

export type Cell = { mode: (typeof MODES)[number]; handlers: (typeof HANDLERS)[number]; trigger: (typeof TRIGGERS)[number]; place: (typeof PLACES)[number]; setup: (typeof SETUPS)[number] };

type Seen = { status: number | null; signal: string | null; stdout: string; stderr: string };

const LAUNCH = `const { spawn, fork } = require("node:child_process");
exports.run = (file, flags, ipc, env = process.env) =>
  new Promise((resolve) => {
    const child = ipc ? fork(file, [], { env, execArgv: flags, stdio: ["ignore", "pipe", "pipe", "ipc"] }) : spawn(process.execPath, [...flags, file], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr: stderr.replace(/\\(node:\\d+\\)/g, "(node:PID)").replace(/\\n\\s+at [^\\n]*node:internal\\/(?:process\\/task_queues|timers)[^\\n]*/g, "") }));
  });
`;

const program = (c: Cell) =>
  [
    `const log = (...a) => require("node:fs").writeSync(1, JSON.stringify(a.map((x) => (x instanceof Error ? ["Error", x.message] : x))) + "\\n");`,
    `process.on("exit", (code) => log("exit", code, process.exitCode));`,
    c.handlers === "rejection added then removed" ? `const h = () => log("handler"); process.on("unhandledRejection", h); process.off("unhandledRejection", h);` : "",
    c.handlers === "rejection removeAllListeners" ? `process.on("unhandledRejection", () => log("handler")); process.removeAllListeners("unhandledRejection");` : "",
    c.handlers === "rejection" || c.handlers === "both" ? `process.on("unhandledRejection", (reason, promise) => log("unhandledRejection", reason, promise instanceof Promise));` : "",
    c.handlers === "exception" || c.handlers === "both" ? `process.on("uncaughtException", (error, origin) => log("uncaughtException", error, origin));` : "",
    { rejectError: `setTimeout(() => { Promise.reject(new Error("boom")); }, 10);`, rejectEmpty: `setTimeout(() => { Promise.reject(); }, 10);`, timerThrow: `setTimeout(() => { throw new Error("late"); }, 10);` }[c.trigger],
    `setTimeout(() => log("alive"), 150);`,
  ].join("\n");

export function cells(): Cell[] {
  return SETUPS.flatMap((setup) => PLACES.flatMap((place) => MODES.flatMap((mode) => HANDLERS.flatMap((handlers) => TRIGGERS.map((trigger) => ({ mode, handlers, trigger, place, setup }))))));
}

export async function observe(c: Cell, dir: string, preload?: string) {
  mkdirSync(dir, { recursive: true });
  const flag = `--unhandled-rejections=${c.mode}`;
  const ipc = c.setup !== "no IPC channel";
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: undefined, TEST_WORKER_INDEX: c.setup === "IPC channel and worker index" ? "3" : undefined };
  if (preload) {
    env.NODE_OPTIONS = `--require "${preload.replaceAll("\\", "\\\\")}"`;
    env.TESNA_PLAYWRIGHT_UNHANDLED = join(dir, "unhandled.log");
  }
  writeFileSync(join(dir, "launch.cjs"), LAUNCH);
  writeFileSync(join(dir, "inner.cjs"), program(c));
  writeFileSync(join(dir, "outer.cjs"), `require("./launch.cjs").run(${JSON.stringify(join(dir, "inner.cjs"))}, [${JSON.stringify(flag)}], ${ipc}).then((r) => console.log(JSON.stringify(r)));\n`);
  const { run } = createRequire(import.meta.url)(join(dir, "launch.cjs")) as { run: (file: string, flags: string[], ipc: boolean, env: NodeJS.ProcessEnv) => Promise<Seen> };
  if (c.place === "plain") return run(join(dir, "inner.cjs"), [flag], ipc, env);
  const outer = await run(join(dir, "outer.cjs"), [], ipc, env);
  return { spawner: { status: outer.status, signal: outer.signal, stderr: outer.stderr }, child: JSON.parse(outer.stdout) as Seen };
}

async function pool<T, R>(items: T[], size: number, fn: (item: T, index: number) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

export async function differences(preload: string, only: (c: Cell) => boolean = () => true) {
  const dir = mkdtempSync(join(tmpdir(), "tesna-matrix-"));
  try {
    const all = cells().filter(only);
    const rows = await pool(all, 8, async (c, i) => {
      const [a, b] = [join(dir, `${i}-without`), join(dir, `${i}-with`)];
      const without = await observe(c, a);
      const withIt = await observe(c, b, preload);
      return { c, without, withIt, same: JSON.stringify(without).replaceAll(a, "<dir>") === JSON.stringify(withIt).replaceAll(b, "<dir>") };
    });
    return { total: all.length, different: rows.filter((r) => !r.same) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
