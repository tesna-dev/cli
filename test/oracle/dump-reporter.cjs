const { readFileSync, writeFileSync } = require("node:fs");

const where = (l) => (l ? { file: l.file, line: l.line, column: l.column } : undefined);
const error = (e) => (e ? { message: e.message, stack: e.stack, location: where(e.location), value: e.value, snippet: e.snippet } : undefined);
const step = (s) => ({ title: s.title, category: s.category, duration: s.duration, error: error(s.error), location: where(s.location), steps: s.steps.map(step) });
const chain = (t) => {
  const out = [];
  for (let s = t.parent; s; s = s.parent) out.push({ type: s.type, title: s.title });
  return out;
};

const PID = process.pid;
const noted = (file) => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => l.split(" "));
  } catch {
    return [];
  }
};

const watched = (lines, id, nth) => {
  const begins = lines.flatMap((l, i) => (l[0] === "b" && Number(l[2]) === PID && l.slice(3).join(" ") === id ? [i] : []));
  const at = begins[nth - 1];
  if (at === undefined) return { up: false, stray: false };
  const mine = lines.slice(at + 1).filter((l) => l[1] === lines[at][1]);
  const end = mine.findIndex((l) => l[0] === "b");
  return { up: true, stray: (end < 0 ? mine : mine.slice(0, end)).some((l) => l[0] === "n") };
};

class Dump {
  constructor() {
    this.out = [];
    this.ended = {};
    this.notes = process.env.TESNA_PLAYWRIGHT_UNHANDLED;
    this.raw = process.env.TESNA_ORACLE_RAW;
  }
  printsToStdio() {
    return false;
  }
  onTestEnd(test, result) {
    const { up, stray } = watched(noted(this.notes), test.id, (this.ended[test.id] = (this.ended[test.id] ?? 0) + 1));
    this.out.push({ workerUp: up, stray: stray ? [0] : [], project: test.parent.project?.()?.name, titlePath: test.titlePath(), chain: chain(test), location: where(test.location), retry: result.retry, status: result.status, errors: result.errors.map(error), steps: result.steps.map(step) });
  }
  onEnd() {
    writeFileSync(this.raw, JSON.stringify(this.out));
  }
}

module.exports = Dump;
