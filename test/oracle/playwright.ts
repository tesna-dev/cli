import type { Generated } from "./types.ts";

export const KINDS = ["throw", "throwUndefined", "rejectEmpty", "rejectNull", "throwString", "expect", "soft", "waitForever", "actionTimeout", "expectLocator", "testTimeout", "exit", "late", "floating"] as const;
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
    floating: hook ? `Promise.reject(new Error("floating")); await new Promise((r) => setTimeout(r, 100));` : `Promise.reject(new Error("floating")); expect(1).toBe(1);`,
  })[kind];

type Fake = { imports?: string; module?: string; before?: string; after?: string; sleep?: string; page?: boolean };

const hour = `3_600_000`;
const swap = (target: string, name: string, replacement: string) => ({ before: `const real = ${target}.${name}; (${target} as any).${name} = ${replacement};`, after: `(${target} as any).${name} = real;` });

export const FAKES: Record<string, Fake> = {
  dateAheadAtLoad: { module: `const realNow = Date.now; if (process.env.TEST_WORKER_INDEX) Date.now = () => realNow() + ${hour};`, after: `Date.now = realNow;` },
  dateBehindAtLoad: { module: `const realNow = Date.now; if (process.env.TEST_WORKER_INDEX) Date.now = () => realNow() - ${hour};`, after: `Date.now = realNow;` },
  dateClassAtLoad: { module: `const RealDate = Date; if (process.env.TEST_WORKER_INDEX) globalThis.Date = class extends RealDate { constructor(...a: any[]) { super(...((a.length ? a : [RealDate.now() + ${hour}]) as [any])); } static now() { return RealDate.now() + ${hour}; } } as any;`, after: `globalThis.Date = RealDate;` },
  clocksFakedAtLoad: { module: `const realNow = Date.now, realHr = process.hrtime, realPerf = performance.now; if (process.env.TEST_WORKER_INDEX) { Date.now = () => realNow() + ${hour}; (process as any).hrtime = Object.assign(() => [0, 0], { bigint: () => 0n }); (performance as any).now = () => 0; }`, after: `Date.now = realNow; (process as any).hrtime = realHr; (performance as any).now = realPerf;` },
  envReplacedAtLoad: { module: `const realEnv = process.env; if (process.env.TEST_WORKER_INDEX) process.env = { PATH: realEnv.PATH } as any;`, after: `process.env = realEnv;` },
  envFrozenAtLoad: { module: `const realEnv = process.env; if (process.env.TEST_WORKER_INDEX) process.env = Object.freeze({ ...realEnv }) as any;`, after: `process.env = realEnv;` },
  workerIndexDeletedAtLoad: { module: `const realIndex = process.env.TEST_WORKER_INDEX; if (realIndex) delete process.env.TEST_WORKER_INDEX;`, after: `process.env.TEST_WORKER_INDEX = realIndex;` },
  dateFixedInBody: swap("Date", "now", `() => new Date("2024-01-01").getTime()`),
  envReplacedInBody: { before: `const realEnv = process.env; process.env = { PATH: realEnv.PATH } as any;`, after: `process.env = realEnv;` },
  workerIndexDeletedInBody: { before: `const realIndex = process.env.TEST_WORKER_INDEX; delete process.env.TEST_WORKER_INDEX;`, after: `process.env.TEST_WORKER_INDEX = realIndex;` },
  appendFileSyncReplaced: { imports: `import fsx from "node:fs";`, ...swap("fsx", "appendFileSync", `() => {}`) },
  fileWritesReplaced: { imports: `import fsx from "node:fs";`, before: `const savedFs = { ...fsx }; for (const name of ["appendFileSync", "writeFileSync", "openSync", "writeSync", "closeSync"]) (fsx as any)[name] = () => { throw new Error("fs replaced"); };`, after: `Object.assign(fsx, savedFs);` },
  jsonStringifyReplaced: swap("JSON", "stringify", `() => "{}"`),
  processOnReplaced: swap("process", "on", `() => process`),
  processEmitWrapped: { before: `const real = process.emit; (process as any).emit = function (this: any, ...a: any[]) { return (real as any).apply(this, a); };`, after: `(process as any).emit = real;` },
  fakeTimersInBody: { imports: `import { createRequire } from "node:module";`, module: `const FT = createRequire(import.meta.url)("@sinonjs/fake-timers");`, before: `const clock = FT.install({ now: 0 });`, after: `clock.uninstall();`, sleep: `await clock.tickAsync(100);` },
  pageClockInBody: { page: true, before: `await page.clock.install({ time: 0 });` },
};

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

export type PlaywrightSpec = { n: number; injections: Injection[]; check: Kind | "pass"; where: "body" | "helper"; fake?: string };

export function playwrightCase(spec: PlaywrightSpec): Generated {
  const id = `c${String(spec.n).padStart(3, "0")}`;
  const { injections, check, where } = spec;
  const fake: Fake = FAKES[spec.fake ?? ""] ?? {};
  const inline = injections.filter((i) => !FIXTURE_NAME[i.site]);
  const own = injections.filter((i) => FIXTURE_NAME[i.site] && i.site !== "otherFileFixture");
  const other = injections.filter((i) => i.site === "otherFileFixture");
  const late = injections.some((i) => i.kind === "late" && !AFTER.has(i.site));
  const needsPage = (check !== "pass" && BROWSER.has(check as Kind)) || !!fake.page;
  const names = injections.flatMap((i) => (FIXTURE_NAME[i.site] && i.site !== "autoFixture" ? [FIXTURE_NAME[i.site]!] : []));
  const args = [...(needsPage ? ["page"] : []), ...names].join(", ");
  const log = `const marks = process.env.MARK;\nconst [open, put, close] = [openSync, writeSync, closeSync];\nconst log = (kind: string) => { const fd = open(\`\${marks}/${id}.log\`, "a"); put(fd, \`\${kind} \${base.info().retry} \${base.info().project.name}\\n\`); close(fd); };`;
  const checkStatement = check === "pass" ? `expect(1).toBe(1);` : statement(check, false);
  const helper = where === "helper" ? `async function helper(${needsPage ? "page: any" : ""}) { log("check"); ${checkStatement} }\n` : "";
  const run = where === "helper" ? `await helper(${needsPage ? "page" : ""});` : `log("check"); ${checkStatement}`;
  const extend = (list: Injection[]) => (list.length ? `base.extend<any>({ ${list.map(hookDefinition).join(" ")} })` : "base");
  const description = [...(spec.fake ? [`fake ${spec.fake}`] : []), ...injections.map((i) => `${i.site} ${i.kind}`), `check ${check}${check === "pass" ? "" : ` in ${where}`}`].join(" and ");
  const spec_ = [
    `import { test as base, expect } from "@playwright/test";`,
    `import { closeSync, openSync, writeSync } from "node:fs";`,
    fake.imports ?? "",
    other.length ? `import { test as other } from "./${id}-fx";` : "",
    log,
    fake.module ?? "",
    `const test = ${other.length ? "other" : extend(own)};`,
    ...inline.map(hookDefinition),
    helper,
    `test("tes-1.${id} ${description}", async ({ ${args} }) => {`,
    fake.before ? `  ${fake.before}` : "",
    `  log("start");`,
    late ? `  await new Promise((r) => setTimeout(r, 400));` : "",
    `  try { ${run}${check === "floating" ? ` ${fake.sleep ?? "await new Promise((r) => setTimeout(r, 100));"}` : ""} } finally { ${fake.after ?? ""} }`,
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
    failsAtCheck: check !== "pass" && check !== "floating",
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
  for (const fake of Object.keys(FAKES)) for (const check of ["floating", "expect", "soft", "throw"] as const) specs.push({ injections: [], check, where: "body", fake });
  return specs.map((s, i) => playwrightCase({ ...s, n: i + 1 }));
}
