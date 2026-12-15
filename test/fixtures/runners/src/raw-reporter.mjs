import fs from "node:fs";
const wanted = new Set(["tes-1.b9", "tes-1.b18", "tes-1.b4", "tes-1.c1", "tes-1.c3", "tes-1.c4", "tes-1.d2", "tes-1.x1", "tes-1.x2", "tes-1.x3", "tes-1.h5", "tes-1.f4", "tes-1.k1", "tes-1.k2", "tes-1.o1", "tes-1.o5", "tes-1.s1", "tes-1.a5", "tes-1.u1", "tes-1.b12"]);
const up = (n, type) => { for (let s = n.parent; s; s = s.parent) if (s.type === type) return s.title; return ""; };
const step = (s) => ({ category: s.category, title: s.title, duration: s.duration, error: s.error ? { message: s.error.message, stack: s.error.stack } : undefined, steps: s.steps.map(step) });
export default class R {
  constructor() { this.out = []; }
  printsToStdio() { return false; }
  onTestEnd(test, result) {
    const key = test.title.split(" ")[0];
    if (!wanted.has(key)) return;
    this.out.push({ project: up(test, "project"), file: up(test, "file"), titlePath: test.titlePath(), steps: result.steps.map(step), errors: result.errors.map((e) => ({ message: e.message, stack: e.stack })) });
  }
  onEnd() { fs.writeFileSync(process.env.RAW, JSON.stringify(this.out)); }
}
