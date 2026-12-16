export const REPORTER = `const { readFileSync, writeFileSync } = require("node:fs");

const SEP = "\\u0001";
const STEP = /^(?:Before Hooks|After Hooks|Worker Cleanup|(?:beforeEach|afterEach|beforeAll|afterAll) hook)$/;
const within = (steps) => steps.flatMap((s) => [s, ...within(s.steps)]);
const unit = (s) => s.category === "fixture" || (s.category === "hook" && STEP.test(s.title));
const TIMEOUT = /^(?:\\x1b\\[\\d+m)*Test timeout of \\d+ms exceeded\\.(?:\\x1b\\[\\d+m)*$/;
const noted = () => {
  try {
    return readFileSync(process.env.TESNA_PLAYWRIGHT_UNHANDLED, "utf8").split("\\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const same = (a, b) => a.message === b.message && a.stack === b.stack;

class TesnaReporter {
  constructor() {
    this.seen = {};
  }
  printsToStdio() {
    return false;
  }
  onTestEnd(test, result) {
    const units = within(result.steps).filter(unit);
    const owned = within(units).flatMap((s) => (s.error ? [s.error] : []));
    const before = result.steps.find((s) => s.category === "hook" && s.title === "Before Hooks");
    const ran = !!before && !within([before]).some((s) => s.error) && within(units).every((s) => s.duration >= 0);
    const errors = result.errors.filter((e) => !owned.some((o) => same(o, e)));
    const notes = noted().filter((e) => e.w === result.workerIndex);
    const start = result.startTime.getTime();
    const up = notes.some((e) => e.up);
    const stray = notes.some((e) => !e.up && e.t >= start);
    const raised = up && !stray && errors.length > 0 && errors.every((e) => e.stack || e.location || TIMEOUT.test(e.message));
    const path = test.titlePath();
    const key = [path[1], path[2], path.slice(3).join(" \\u203A ")].join(SEP);
    (this.seen[key] ??= []).push([ran, raised]);
  }
  onEnd() {
    if (process.env.TESNA_PLAYWRIGHT_FACTS) writeFileSync(process.env.TESNA_PLAYWRIGHT_FACTS, JSON.stringify(this.seen));
  }
}

module.exports = TesnaReporter;
`;

export const PRELOAD = `const { appendFileSync } = require("node:fs");

const file = process.env.TESNA_PLAYWRIGHT_UNHANDLED;
const note = (more) => {
  const w = process.env.TEST_WORKER_INDEX;
  if (!file || w === undefined) return;
  try {
    appendFileSync(file, JSON.stringify({ w: Number(w), t: Date.now(), ...more }) + "\\n");
  } catch {}
};
process.on("uncaughtExceptionMonitor", () => note({}));
process.on("unhandledRejection", (reason) => {
  note({});
  if (process.listenerCount("unhandledRejection") === 1) throw reason;
});
const timer = setInterval(() => {
  if (process.env.TEST_WORKER_INDEX === undefined) return;
  note({ up: true });
  clearInterval(timer);
}, 10);
timer.unref();
`;
