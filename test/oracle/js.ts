import type { Generated } from "./types.ts";

export const KINDS = ["throw", "throwUndefined", "rejectEmpty", "expect", "testTimeout", "late"] as const;
export const SITES = ["beforeAll", "beforeEach", "afterEach", "afterAll"] as const;
type Kind = (typeof KINDS)[number];
type Site = (typeof SITES)[number];

const statement = (kind: Kind, hook: boolean) =>
  ({
    throw: `throw new Error("boom");`,
    throwUndefined: `throw undefined;`,
    rejectEmpty: `await Promise.reject();`,
    expect: `expect(1).toBe(2);`,
    testTimeout: `await new Promise(() => {});`,
    late: hook ? `setTimeout(() => { throw new Error("late"); }, 100);` : `setTimeout(() => { throw new Error("late"); }, 20); await new Promise((r) => setTimeout(r, 400));`,
  })[kind];

export type JsSpec = { n: number; flavor: "vitest" | "jest"; inject?: { site: Site; kind: Kind }; check: Kind | "pass"; where: "body" | "helper" };

export function jsCase(spec: JsSpec): Generated {
  const id = `c${String(spec.n).padStart(3, "0")}`;
  const { flavor, inject, check, where } = spec;
  const stmt = check === "pass" ? `expect(1).toBe(1);` : statement(check, false);
  const head =
    flavor === "vitest"
      ? `import { test, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";\nimport { appendFileSync } from "node:fs";`
      : `const { appendFileSync } = require("node:fs");`;
  const hook = inject ? `${inject.site}(async () => { ${statement(inject.kind, !["afterEach", "afterAll"].includes(inject.site))} });` : "";
  const helper = where === "helper" ? `async function helper() { mark("check"); ${stmt} }\n` : "";
  const run = where === "helper" ? `await helper();` : `mark("check"); ${stmt}`;
  const late = inject?.kind === "late" && inject.site.startsWith("before");
  const description = [inject ? `${inject.site} ${inject.kind}` : "", `check ${check}${check === "pass" ? "" : ` in ${where}`}`].filter(Boolean).join(" and ");
  const text = [head, `const mark = (k) => appendFileSync(\`\${process.env.MARK}/${id}.log\`, k + "\\n");`, hook, helper, `test("tes-1.${id} ${description}", async () => {`, `  mark("start");`, late ? `  await new Promise((r) => setTimeout(r, 400));` : "", `  ${run}`, `});`].join("\n");
  const key = `tes-1.${id}`;
  return { id, key, title: `${key} ${description}`, files: { [`tests/${id}.test.js`]: `${text}\n` }, browser: false, designedFail: check !== "pass" || !!inject, failsAtCheck: check !== "pass", description: `${flavor} ${description}` };
}

export function jsCases(flavor: "vitest" | "jest"): Generated[] {
  const specs: Omit<JsSpec, "n" | "flavor">[] = [{ check: "pass", where: "body" }];
  for (const check of KINDS) for (const where of ["body", "helper"] as const) specs.push({ check, where });
  for (const site of SITES) for (const kind of KINDS) specs.push({ inject: { site, kind }, check: "pass", where: "body" });
  for (const site of SITES) for (const kind of ["throw", "testTimeout"] as const) for (const check of ["throw", "expect"] as const) specs.push({ inject: { site, kind }, check, where: "body" });
  return specs.map((s, i) => jsCase({ ...s, flavor, n: i + 1 }));
}
