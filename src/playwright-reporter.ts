export const REPORTER = `const { readFileSync, writeFileSync } = require("node:fs");

const SEP = "\\u0001";
const STEP = /^(?:Before Hooks|After Hooks|Worker Cleanup|(?:beforeEach|afterEach|beforeAll|afterAll) hook)$/;
const within = (steps) => steps.flatMap((s) => [s, ...within(s.steps)]);
const unit = (s) => s.category === "fixture" || (s.category === "hook" && STEP.test(s.title));
const TIMEOUT = /^(?:\\x1b\\[\\d+m)*Test timeout of \\d+ms exceeded\\.(?:\\x1b\\[\\d+m)*$/;
const PID = process.pid;
const noted = (file) => {
  try {
    return readFileSync(file, "utf8").split("\\n").filter(Boolean).map((l) => l.split(" "));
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
const same = (a, b) => a.message === b.message && a.stack === b.stack;

class TesnaReporter {
  constructor() {
    this.seen = {};
    this.ended = {};
    this.notes = process.env.TESNA_PLAYWRIGHT_UNHANDLED;
    this.facts = process.env.TESNA_PLAYWRIGHT_FACTS;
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
    const { up, stray } = watched(noted(this.notes), test.id, (this.ended[test.id] = (this.ended[test.id] ?? 0) + 1));
    const raised = !stray && errors.length > 0 && errors.every((e) => e.stack || e.location || TIMEOUT.test(e.message));
    const path = test.titlePath();
    const key = [path[1], path[2], path.slice(3).join(" \\u203A ")].join(SEP);
    (this.seen[key] ??= []).push([ran, raised, up]);
  }
  onEnd() {
    if (this.facts) writeFileSync(this.facts, JSON.stringify(this.seen));
  }
}

module.exports = TesnaReporter;
`;
