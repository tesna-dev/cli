export const REPORTER = `import { writeFileSync } from "node:fs";

const SEP = "\\u0001";
const above = (node, type) => {
  for (let s = node.parent; s; s = s.parent) if (s.type === type) return s.title;
  return "";
};
const within = (steps) => steps.flatMap((s) => [s, ...within(s.steps)]);
const same = (a, b) => a.message === b.message && a.stack === b.stack;

export default class TesnaReporter {
  constructor() {
    this.seen = {};
  }
  printsToStdio() {
    return false;
  }
  onTestEnd(test, result) {
    const hooks = result.steps.filter((s) => s.category === "hook");
    const owned = within(hooks).flatMap((s) => (s.error ? [s.error] : []));
    const before = hooks.find((h) => h.title === "Before Hooks");
    const ran = !!before && before.duration >= 0 && !within([before]).some((s) => s.error);
    const body = result.errors.some((e) => !owned.some((o) => same(o, e)));
    const key = [above(test, "project"), above(test, "file"), test.titlePath().slice(3).join(" \\u203A ")].join(SEP);
    (this.seen[key] ??= []).push([ran, body]);
  }
  onEnd() {
    if (process.env.TESNA_PLAYWRIGHT_FACTS) writeFileSync(process.env.TESNA_PLAYWRIGHT_FACTS, JSON.stringify(this.seen));
  }
}
`;
