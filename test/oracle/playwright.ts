import type { Generated } from "./types.ts";

export const KINDS = ["throw", "throwUndefined", "rejectEmpty", "rejectNull", "throwString", "expect", "soft", "waitForever", "actionTimeout", "expectLocator", "testTimeout", "exit", "late"] as const;
export const SITES = ["beforeAll", "beforeEach", "fixture", "workerFixture", "autoFixture", "boxedFixture", "otherFileFixture", "afterEach", "teardown", "afterAll"] as const;
type Kind = (typeof KINDS)[number];
type Site = (typeof SITES)[number];
type Injection = { site: Site; kind: Kind };

const BROWSER = new Set<Kind>(["waitForever", "actionTimeout", "expectLocator"]);
const PAGELESS = new Set<Site>(["beforeAll", "afterAll", "workerFixture"]);
const AFTER = new Set<Site>(["afterEach", "teardown", "afterAll"]);
const FIXTURE_NAME: Partial<Record<Site, string>> = { fixture: "fa", teardown: "fb", workerFixture: "fw", autoFixture: "fu", boxedFixture: "fx", otherFileFixture: "fo" };

const statement = (kind: Kind, hook: boolean) =>
  ({
    throw: `throw new Error("boom");`,
    throwUndefined: `throw undefined;`,
    rejectEmpty: `await Promise.reject();`,
    rejectNull: `await Promise.reject(null);`,
    throwString: `throw "boom string";`,
    expect: `expect(1).toBe(2);`,
    soft: `expect.soft(1).toBe(2);`,
    waitForever: `await page.locator("#nope").click();`,
    actionTimeout: `await page.locator("#nope").click({ timeout: 300 });`,
    expectLocator: `await expect(page.locator("#nope")).toBeVisible({ timeout: 300 });`,
    testTimeout: `await new Promise(() => {});`,
    exit: `process.exit(1);`,
    late: hook ? `setTimeout(() => { throw new Error("late"); }, 100);` : `setTimeout(() => { throw new Error("late"); }, 20); await new Promise((r) => setTimeout(r, 400));`,
  })[kind];

const code = (i: Injection) => `${BROWSER.has(i.kind) && PAGELESS.has(i.site) ? "const page = await browser.newPage(); " : ""}${statement(i.kind, true)}`;
const params = (i: Injection) => (BROWSER.has(i.kind) ? (PAGELESS.has(i.site) ? "{ browser }" : "{ page }") : "{}");

function hookDefinition(i: Injection) {
  const fixture = FIXTURE_NAME[i.site];
  if (!fixture) return `test.${i.site}(async (${params(i)}) => { ${code(i)} });`;
  const before = i.site === "teardown" ? "" : code(i);
  const after = i.site === "teardown" ? code(i) : "";
  const options = { workerFixture: `{ scope: "worker" }`, autoFixture: `{ auto: true }`, boxedFixture: `{ box: true }` }[i.site as string] ?? `{ scope: "test" }`;
  return `${fixture}: [async (${params(i)}, use) => { ${before} await use(1); ${after} }, ${options}],`;
}

export type PlaywrightSpec = { n: number; injections: Injection[]; check: Kind | "pass"; where: "body" | "helper" };

export function playwrightCase(spec: PlaywrightSpec): Generated {
  const id = `c${String(spec.n).padStart(3, "0")}`;
  const { injections, check, where } = spec;
  const inline = injections.filter((i) => !FIXTURE_NAME[i.site]);
  const own = injections.filter((i) => FIXTURE_NAME[i.site] && i.site !== "otherFileFixture");
  const other = injections.filter((i) => i.site === "otherFileFixture");
  const late = injections.some((i) => i.kind === "late" && !AFTER.has(i.site));
  const needsPage = check !== "pass" && BROWSER.has(check as Kind);
  const names = injections.flatMap((i) => (FIXTURE_NAME[i.site] && i.site !== "autoFixture" ? [FIXTURE_NAME[i.site]!] : []));
  const args = [...(needsPage ? ["page"] : []), ...names].join(", ");
  const log = `const log = (kind: string) => appendFileSync(\`\${process.env.MARK}/${id}.log\`, \`\${kind} \${base.info().retry} \${base.info().project.name}\\n\`);`;
  const checkStatement = check === "pass" ? `expect(1).toBe(1);` : statement(check, false);
  const helper = where === "helper" ? `async function helper(${needsPage ? "page: any" : ""}) { log("check"); ${checkStatement} }\n` : "";
  const run = where === "helper" ? `await helper(${needsPage ? "page" : ""});` : `log("check"); ${checkStatement}`;
  const extend = (list: Injection[]) => (list.length ? `base.extend<any>({ ${list.map(hookDefinition).join(" ")} })` : "base");
  const description = [...injections.map((i) => `${i.site} ${i.kind}`), `check ${check}${check === "pass" ? "" : ` in ${where}`}`].join(" and ");
  const spec_ = [
    `import { test as base, expect } from "@playwright/test";`,
    `import { appendFileSync } from "node:fs";`,
    other.length ? `import { test as other } from "./${id}-fx";` : "",
    log,
    `const test = ${other.length ? "other" : extend(own)};`,
    ...inline.map(hookDefinition),
    helper,
    `test("tes-1.${id} ${description}", async ({ ${args} }) => {`,
    `  log("start");`,
    late ? `  await new Promise((r) => setTimeout(r, 400));` : "",
    `  ${run}`,
    `});`,
  ].join("\n");
  const files: Record<string, string> = { [`tests/${id}.spec.ts`]: spec_ };
  if (other.length) files[`tests/${id}-fx.ts`] = `import { test as base } from "@playwright/test";\nexport const test = ${extend([...other, ...own])};\n`;
  return {
    id,
    key: `tes-1.${id}`,
    title: `tes-1.${id} ${description}`,
    files,
    browser: needsPage || injections.some((i) => BROWSER.has(i.kind)),
    designedFail: check !== "pass" || injections.length > 0,
    failsAtCheck: check !== "pass",
    description,
  };
}

const TWO = ["throw", "throwUndefined", "rejectEmpty", "expect", "waitForever", "testTimeout", "exit"] as const;
const CHECKS = [
  ["throw", "body"],
  ["expect", "body"],
  ["testTimeout", "body"],
  ["throw", "helper"],
] as const;

export function playwrightCases(): Generated[] {
  const specs: Omit<PlaywrightSpec, "n">[] = [];
  specs.push({ injections: [], check: "pass", where: "body" });
  for (const check of KINDS) for (const where of ["body", "helper"] as const) specs.push({ injections: [], check, where });
  for (const site of SITES) for (const kind of KINDS) specs.push({ injections: [{ site, kind }], check: "pass", where: "body" });
  for (const site of SITES) for (const kind of TWO) for (const [check, where] of CHECKS) specs.push({ injections: [{ site, kind }], check, where });
  for (const before of ["beforeAll", "beforeEach", "fixture"] as const)
    for (const after of ["afterEach", "teardown", "afterAll"] as const)
      for (const kind of ["throw", "throwUndefined", "waitForever", "testTimeout"] as const) {
        specs.push({ injections: [{ site: before, kind }, { site: after, kind }], check: "pass", where: "body" });
        specs.push({ injections: [{ site: before, kind: "throw" }, { site: after, kind }], check: "expect", where: "body" });
      }
  return specs.map((s, i) => playwrightCase({ ...s, n: i + 1 }));
}
