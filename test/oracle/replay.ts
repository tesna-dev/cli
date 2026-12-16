import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Facts, Outcome } from "../../src/prove.ts";

const START = 1_700_000_000_000;

export type Reading = Outcome | "missing";
export type Truth = { reached: boolean; failsAtCheck: boolean };

export type Shape = {
  runner: string;
  version: string;
  config: string;
  command: string;
  key: string;
  truth: Truth;
  xml: string;
  raw?: unknown[];
  ids: string[];
  count: number;
  note: string;
  was?: Reading;
};

export type Code = {
  parseJUnit: (xml: string, failures?: Map<string, string>, rules?: unknown) => Map<string, Outcome>;
  rulesFor: (command: string, facts?: Facts) => unknown;
  parseFacts: (text: string) => Facts;
  find: (results: Map<string, Outcome>, c: { story: string; title: string; test_key: string | null }) => Outcome | undefined;
  REPORTER: string;
};

export const failsCheck = (t: Truth) => t.reached && t.failsAtCheck;
export const safe = (reading: Reading, t: Truth) => reading !== "failed" || failsCheck(t);
export const useful = (reading: Reading, t: Truth) => !failsCheck(t) || reading === "failed";

const loaded = new Map<string, Promise<new () => { onTestEnd: (...a: unknown[]) => void; onEnd: () => void }>>();

function reporterOf(text: string) {
  if (!loaded.has(text)) {
    const dir = mkdtempSync(join(tmpdir(), "tesna-oracle-reporter-"));
    const source = join(dir, /export default/.test(text) ? "reporter.mjs" : "reporter.cjs");
    writeFileSync(source, text);
    loaded.set(text, import(pathToFileURL(source).href).then((m) => (rmSync(dir, { recursive: true, force: true }), m.default)));
  }
  return loaded.get(text)!;
}

export async function replay(code: Code, shape: Shape, failures?: Map<string, string>): Promise<Reading> {
  let facts: Facts | undefined;
  if (shape.raw) {
    const dir = mkdtempSync(join(tmpdir(), "tesna-oracle-"));
    const file = join(dir, "facts.json");
    const noted = join(dir, "unhandled.log");
    try {
      const Reporter = await reporterOf(code.REPORTER);
      process.env.TESNA_PLAYWRIGHT_FACTS = file;
      const reporter = new Reporter();
      const lines = (shape.raw as RawTest[]).flatMap((raw, w) => [...(raw.workerUp ? [{ w, t: START - 1, up: true }] : []), ...raw.stray.map((dt) => ({ w, t: START + dt }))]);
      writeFileSync(noted, lines.map((l) => JSON.stringify(l)).join("\n"));
      process.env.TESNA_PLAYWRIGHT_UNHANDLED = noted;
      (shape.raw as RawTest[]).forEach((raw, w) => reporter.onTestEnd(rebuild(raw), { steps: raw.steps, errors: raw.errors, retry: raw.retry, status: raw.status, workerIndex: w, startTime: new Date(START) }));
      reporter.onEnd();
      facts = code.parseFacts(readFileSync(file, "utf8"));
    } catch {
      facts = undefined;
    } finally {
      delete process.env.TESNA_PLAYWRIGHT_FACTS;
      delete process.env.TESNA_PLAYWRIGHT_UNHANDLED;
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const results = code.parseJUnit(shape.xml, failures, code.rulesFor(shape.command, facts));
  return code.find(results, { story: "TES-1", title: shape.key, test_key: shape.key }) ?? "missing";
}

export type RawTest = { workerUp: boolean; stray: number[]; project?: string; titlePath: string[]; chain: { type?: string; title: string }[]; location?: { file: string; line: number; column: number }; retry: number; status: string; steps: unknown[]; errors: unknown[] };

function rebuild(raw: RawTest) {
  let parent: unknown;
  for (const link of [...raw.chain].reverse()) parent = { ...link, parent, project: () => ({ name: raw.project }) };
  return { titlePath: () => raw.titlePath, title: raw.titlePath.at(-1), parent, location: raw.location };
}

export type Row = { runner: string; version: string; cases: number; unsafe: number; notUseful: number; offenders: Shape[]; misses: Shape[] };

export async function measure(code: Code, shapes: Shape[]) {
  const rows = new Map<string, Row>();
  let mismatched = 0;
  for (const shape of shapes) {
    const reading = await replay(code, shape);
    if (shape.was !== undefined && shape.was !== reading) (mismatched++, console.log(`REPLAY ${shape.note}: real ${shape.was}, replay ${reading}`));
    const key = `${shape.runner} ${shape.version}`;
    const row = rows.get(key) ?? { runner: shape.runner, version: shape.version, cases: 0, unsafe: 0, notUseful: 0, offenders: [], misses: [] };
    rows.set(key, row);
    row.cases += shape.count;
    if (!safe(reading, shape.truth)) (row.unsafe += shape.count, row.offenders.push({ ...shape, note: `${shape.note} -> ${reading}` }));
    if (!useful(reading, shape.truth)) (row.notUseful += shape.count, row.misses.push({ ...shape, note: `${shape.note} -> ${reading}` }));
  }
  return { rows: [...rows.values()], mismatched };
}

export function table(rows: Row[]) {
  const head = ["runner", "version", "cases", "SAFE violations", "USEFUL violations"];
  const body = rows.map((r) => [r.runner, r.version, String(r.cases), String(r.unsafe), String(r.notUseful)]);
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(width[i])).join("  ");
  return [line(head), line(width.map((w) => "-".repeat(w))), ...body.map(line)].join("\n");
}
