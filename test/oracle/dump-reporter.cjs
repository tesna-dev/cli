const { readFileSync, writeFileSync } = require("node:fs");

const where = (l) => (l ? { file: l.file, line: l.line, column: l.column } : undefined);
const error = (e) => (e ? { message: e.message, stack: e.stack, location: where(e.location), value: e.value, snippet: e.snippet } : undefined);
const step = (s) => ({ title: s.title, category: s.category, duration: s.duration, error: error(s.error), location: where(s.location), steps: s.steps.map(step) });
const chain = (t) => {
  const out = [];
  for (let s = t.parent; s; s = s.parent) out.push({ type: s.type, title: s.title });
  return out;
};

const noted = () => {
  try {
    return readFileSync(process.env.TESNA_PLAYWRIGHT_UNHANDLED, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

class Dump {
  constructor() {
    this.out = [];
  }
  printsToStdio() {
    return false;
  }
  onTestEnd(test, result) {
    const mine = noted().filter((e) => e.w === result.workerIndex);
    const start = result.startTime.getTime();
    const stray = mine.filter((e) => !e.up && e.t >= start).map((e) => Math.floor((e.t - start) / 100) * 100);
    this.out.push({ workerUp: mine.some((e) => e.up), stray, project: test.parent.project?.()?.name, titlePath: test.titlePath(), chain: chain(test), location: where(test.location), retry: result.retry, status: result.status, errors: result.errors.map(error), steps: result.steps.map(step) });
  }
  onEnd() {
    writeFileSync(process.env.TESNA_ORACLE_RAW, JSON.stringify(this.out));
  }
}

module.exports = Dump;
