import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { REPORTER } from "./playwright-reporter.ts";

const exec = promisify(execFile);

export type Config = { project?: string; env?: string; test?: string; tests?: string; install?: string };

export function parseYaml(text: string): Config {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m) continue;
    const quoted = m[2].match(/^(["'])(.*?)\1/);
    const value = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, "").trim();
    if (value) out[m[1]] = value;
  }
  return out;
}

export function setYamlKey(text: string, key: string, value: string) {
  const line = `${key}: ${value}`;
  const re = new RegExp(`^${key}:.*$`, "m");
  if (re.test(text)) return text.replace(re, line);
  return `${line}\n${text}`;
}

export type Outcome = "passed" | "failed" | "errored" | "skipped";

const RANK: Record<Outcome, number> = { failed: 3, errored: 2, passed: 1, skipped: 0 };
const worse = (a: Outcome | undefined, b: Outcome) => (a !== undefined && RANK[a] >= RANK[b] ? a : b);

const unescapeXml = (s: string) =>
  s.replace(/&#x([0-9a-f]+);|&#(\d+);|&(quot|lt|gt|amp|apos);/gi, (_, hex, dec, name) =>
    name ? ({ quot: '"', lt: "<", gt: ">", amp: "&", apos: "'" } as Record<string, string>)[name.toLowerCase()] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)),
  );

function failureText(body: string) {
  const m = body.match(/<(?:failure|error)\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/(?:failure|error)>)/);
  if (!m) return "";
  const inner = (m[2] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const text = unescapeXml(m[1].match(/\smessage="([^"]*)"/)?.[1] ?? "").trim() || unescapeXml(inner).trim();
  return text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").slice(0, 12).join("\n");
}

const UNREACHABLE = /CONNECTION[_ ]REFUSED|ECONNREFUSED|Could(?: not|n't) connect to (?:the )?server/i;
const REFUSED = /net::ERR_CONNECTION_REFUSED|NS_ERROR_CONNECTION_REFUSED|\bECONNREFUSED\b|page\.goto: Could(?: not|n't) connect/;

type Entry = { tag: "failure" | "error"; type: string; message: string; inner: string; name: string };

type Report = { pytest: boolean };

type Reader = (entry: Entry, report: Report, rules: Rules) => "errored" | "failed" | { advice: string } | undefined;

export type Facts = Map<string, [boolean, boolean, boolean][]>;

export type Rules = { error: "errored" | "failed"; noVerdict?: RegExp; facts?: Facts; playwright?: boolean; scriptMissing?: boolean };

export const ADVICE = {
  blind: "Tesna could not see inside this Playwright run, so it cannot say the test failed at its check. Run `playwright test` directly as `test:` in tesna.yaml.",
  playwright: "Tesna counts a Playwright failure as a failed check only when the error comes from the test itself and every hook and fixture around it finished. Make the test fail at an assertion on the base commit.",
  preload:
    "Tesna's script did not see this test start in the Playwright worker, so it cannot say the test failed at its check. This usually means the test command sets NODE_OPTIONS and replaces Tesna's value. Append to it instead, for example NODE_OPTIONS=\"$NODE_OPTIONS --max-old-space-size=4096\". On Windows, append in your shell's own syntax.",
  scriptMissing: "Tesna's script file (dist/preload.cjs) is missing from this install of the CLI, so it cannot say the test failed at its check. Reinstall @tesna-dev/cli.",
  pytest: "Tesna could not read where this failure started. Add `--tb=short` to the pytest command in `test:` in tesna.yaml.",
  xpass: "This test is marked `xfail(strict=True)` and passed, which pytest reports as a failure. Remove the marker, or make the test fail without your change.",
};

export const ADVICE_MARK = "\u0001";

const SEP = "\u0001";

export function parseFacts(text: string): Facts {
  const facts: Facts = new Map();
  try {
    for (const [key, attempts] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
      if (Array.isArray(attempts) && attempts.length && attempts.every((a) => Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === "boolean"))) facts.set(key, attempts as [boolean, boolean, boolean][]);
    }
  } catch {}
  return facts;
}

const PLAYWRIGHT_HEADER = /^(?:\[[^\]]*\] › )*.+?:\d+:\d+ › /;

const playwrightReader: Reader = ({ inner }, _report, rules) => (PLAYWRIGHT_HEADER.test(inner.trim().split("\n")[0]) ? (rules.facts || rules.playwright ? { advice: ADVICE.blind } : "errored") : undefined);

const IMPORT = /^(?:ImportError|ModuleNotFoundError)\b/;
const SYNTAX = /^\s*(?:SyntaxError|IndentationError|TabError)\b/m;
const XPASS = /^\[XPASS\(strict\)\]/;
const FIRST_ENTRY = /^\s*\S[^\n]*?:\d+: in (\S+)/;

const pytestReader: Reader = ({ tag, type, message, inner, name }, report) => {
  if (!report.pytest || tag !== "failure" || type !== "") return undefined;
  if (IMPORT.test(message.trim()) || SYNTAX.test(message)) return "errored";
  if (XPASS.test(message.trim())) return { advice: ADVICE.xpass };
  const starts = inner.match(FIRST_ENTRY)?.[1];
  if (starts === undefined) return { advice: ADVICE.pytest };
  return starts === name.replace(/\[[\s\S]*$/, "") ? "failed" : "errored";
};

const READERS = [playwrightReader, pytestReader];

const PYTEST_WRAPPER = /<testsuites\b[^>]*\sname="pytest tests"/;

function element(body: string, tag: string) {
  const m = body.match(new RegExp(`<${tag}\\b((?:[^>"]|"[^"]*")*?)(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`));
  return m ? { attrs: m[1], text: unescapeXml(`${m[1]} ${m[2] ?? ""}`), inner: unescapeXml((m[2] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")) } : undefined;
}

export function parseJUnit(xml: string, failures?: Map<string, string>, rules: Rules = { error: "errored" }) {
  const results = new Map<string, Outcome>();
  const wrapped = PYTEST_WRAPPER.test(xml);
  const attr = (tag: string, name: string) =>
    unescapeXml(tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`))?.slice(1).find((v) => v !== undefined) ?? "");
  const suites = [...xml.matchAll(/<testsuite\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g)].map((s) => ({ at: s.index, host: attr(s[1], "hostname"), pytest: wrapped || attr(s[1], "name") === "pytest" }));
  for (const m of xml.matchAll(/<testcase\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = attr(m[1], "name").trim();
    const classname = attr(m[1], "classname").trim();
    const body = m[3] ?? "";
    const failure = element(body, "failure");
    const error = element(body, "error");
    const found = failure ?? error;
    const entry = found && { tag: failure ? ("failure" as const) : ("error" as const), type: attr(found.attrs, "type"), message: attr(found.attrs, "message"), inner: found.inner, name };
    const suite = suites.findLast((s) => s.at < m.index);
    const host = suite?.host ?? "";
    const report = { pytest: suite?.pytest ?? wrapped };
    const reported = attr(m[1], "name");
    const seen = rules.facts && (rules.facts.get([host, attr(m[1], "classname"), reported].join(SEP)) ?? (host && reported.startsWith(`[${host}] `) ? rules.facts.get([host, attr(m[1], "classname"), reported.slice(host.length + 3)].join(SEP)) : undefined));
    let advice = "";
    const decide = (fallback: "errored" | "failed"): Outcome => {
      if (seen) {
        if (seen.every(([ran, raised, loaded]) => ran && raised && loaded)) return "failed";
        advice = rules.scriptMissing ? ADVICE.scriptMissing : seen.some(([, , loaded]) => !loaded) ? ADVICE.preload : ADVICE.playwright;
        return "errored";
      }
      const read = READERS.map((reader) => reader(entry!, report, rules)).find((o) => o !== undefined);
      if (typeof read === "object") {
        advice = read.advice;
        return "errored";
      }
      return read ?? fallback;
    };
    const outcome: Outcome = failure
      ? rules.noVerdict?.test(entry!.type) || REFUSED.test(failure.text)
        ? "errored"
        : decide("failed")
      : error
        ? UNREACHABLE.test(error.text)
          ? "errored"
          : decide(report.pytest ? "errored" : rules.error)
        : /<skipped\b/.test(body)
          ? "skipped"
          : "passed";
    const message = failures && (outcome === "failed" || outcome === "errored") ? (advice ? `${failureText(body)}${ADVICE_MARK}${advice}` : failureText(body)) : "";
    for (const key of [name, classname ? `${classname}.${name}` : ""]) {
      if (!key) continue;
      results.set(key, worse(results.get(key), outcome));
      if (message && !failures?.has(key)) failures?.set(key, message);
    }
  }
  return results;
}

export type Case = { story: string; story_title?: string; title: string; test_key: string | null; guard?: boolean; assumed?: boolean };
export type Kind = "proven" | "guard" | "proves_nothing" | "no_baseline" | "flaky" | "fails" | "not_run" | "not_automated";
export type Runs = { before: (Outcome | "missing")[]; after: (Outcome | "missing")[] };
export type Verdict = Case & {
  verdict: Kind;
  before?: Outcome | "missing";
  after?: Outcome | "missing";
  runs?: Runs;
  message?: string;
  advice?: string;
};
export type Flag = { kind: string; file: string; detail: string };
export type Result = { ok?: boolean; commit: string; base?: string; stories: string[]; uploaded?: number; verdicts: Verdict[]; flags?: Flag[]; notes?: string[] };

export const isOk = (v: Verdict) => v.verdict === "proven" || v.verdict === "guard";

const GENERATED_KEY = /^[a-z][a-z0-9]{1,4}-\d+\.[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const keysIn = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9._-]+/)
    .map((token) => token.replace(/\.+$/, ""))
    .filter((token) => GENERATED_KEY.test(token));

export const mentions = (name: string, key: string) => keysIn(name).includes(key.toLowerCase());

export function find(results: Map<string, Outcome>, c: Case) {
  const key = c.test_key?.toLowerCase();
  const generated = key !== undefined && GENERATED_KEY.test(key);
  let found: Outcome | undefined;
  for (const [name, outcome] of key ? results : []) {
    if (generated ? !keysIn(name).includes(key!) : name !== c.test_key) continue;
    found = worse(found, outcome);
  }
  return found ?? results.get(c.title.trim());
}

export function judge(cases: Case[], before: Map<string, Outcome>, after: Map<string, Outcome>): Verdict[] {
  return cases.map((c) => {
    if (!c.test_key) return { ...c, verdict: "not_automated" };
    const b = find(before, c) ?? "missing";
    const a = find(after, c) ?? "missing";
    if (a === "missing" || a === "skipped") return { ...c, verdict: "not_run", before: b, after: a };
    if (a === "failed" || a === "errored") return { ...c, verdict: "fails", before: b, after: a };
    const verdict = b === "failed" ? "proven" : c.guard ? "guard" : b === "passed" ? "proves_nothing" : "no_baseline";
    return { ...c, verdict, before: b, after: a };
  });
}

export const RERUNS = 2;

export type Reruns = { before: Map<string, Outcome>[]; after: Map<string, Outcome>[]; afterFailures?: Map<string, string>[]; skip?: (string | null)[] };

const worst = (runs: (Outcome | "missing")[]) => runs.reduce<Outcome | undefined>((a, o) => (o === "missing" ? a : worse(a, o)), undefined) ?? "missing";

const failureFor = (v: Verdict, from: Map<string, string>) => {
  const raw = (v.test_key && from.get(v.test_key)) || from.get(v.title.trim()) || [...from].find(([name]) => v.test_key && mentions(name, v.test_key))?.[1];
  const [text, advice] = raw?.split(ADVICE_MARK) ?? [];
  return { text, advice };
};

export const rerunSilent = (v: Verdict) => {
  if (v.verdict !== "flaky" || !v.runs) return false;
  const reported = (runs: (Outcome | "missing")[]) => runs.filter((o) => o !== "missing");
  const steady = (runs: (Outcome | "missing")[]) => reported(runs).every((o) => o === runs[0]);
  return steady(v.runs.before) && steady(v.runs.after) && [...v.runs.before, ...v.runs.after].includes("missing");
};

function flakyMessage(v: Verdict, runs: Runs, reruns: Reruns) {
  const failed = reruns.after.findIndex((m) => ["failed", "errored"].includes(find(m, v) ?? ""));
  if (failed >= 0) {
    const text = reruns.afterFailures?.[failed] && failureFor(v, reruns.afterFailures[failed]).text;
    return `Run ${failed + 2} of ${RERUNS + 1} with your change failed${text ? `:\n${text}` : "."}`;
  }
  return rerunSilent({ ...v, verdict: "flaky", runs }) ? "A run again reported nothing for this test, so it could not be compared with the first." : undefined;
}

export function settle(verdicts: Verdict[], reruns: Reruns): Verdict[] {
  if (!reruns.before.length && !reruns.after.length) return verdicts;
  return verdicts.map((v) => {
    if (v.verdict !== "proven" || reruns.skip?.includes(v.test_key)) return v;
    const side = (first: Verdict["before"], more: Map<string, Outcome>[]) => [first!, ...more.map((m) => find(m, v) ?? ("missing" as const))];
    const runs = { before: side(v.before, reruns.before), after: side(v.after, reruns.after) };
    const steady = ([first, ...rest]: (Outcome | "missing")[]) => rest.every((o) => o === first);
    if (steady(runs.before) && steady(runs.after)) return { ...v, runs };
    return { ...v, verdict: "flaky", before: worst(runs.before), after: worst(runs.after), runs, message: flakyMessage(v, runs, reruns) };
  });
}

export function runCounts(v: Verdict) {
  if (!v.runs) return "";
  const count = (runs: (Outcome | "missing")[], outcome: Outcome) => `${outcome} ${runs.filter((o) => o === outcome).length}/${runs.length}`;
  return `${count(v.runs.before, "failed")} → ${count(v.runs.after, "passed")}`;
}

export function withFailures(verdicts: Verdict[], failures: Map<string, string>, baseFailures = new Map<string, string>()): Verdict[] {
  return verdicts.map((v) => {
    const erroredBefore = v.verdict === "no_baseline" && v.before === "errored";
    if (v.verdict !== "fails" && !erroredBefore) return v;
    const { text, advice } = failureFor(v, erroredBefore ? baseFailures : failures);
    if (erroredBefore) return { ...v, ...(advice ? { advice } : {}), message: advice ? `Without your change the test failed${text ? `:\n${text}` : "."}` : `Without your change the test errored before it could check anything${text ? `:\n${text}` : "."}` };
    return text ? { ...v, message: text } : v;
  });
}

export const LABEL: Record<Kind, string> = {
  proven: "proven: fails without the change, passes with it",
  guard: "guard: still passes",
  proves_nothing: "proves nothing: passes even without the change",
  no_baseline: "not proven: it couldn't run without the change, so nothing showed it failing there",
  flaky: "flaky: it gave different results when run again, so it is not proven",
  fails: "fails on this commit",
  not_run: "no test ran for it",
  not_automated: "not automated yet",
};

export const SILENT_LABEL = "not proven: a run again reported nothing for it, so it was not compared";

export const labelOf = (v: Verdict) => (rerunSilent(v) ? SILENT_LABEL : LABEL[v.verdict]);

export function storyKeys(text: string, projectKey: string) {
  const escaped = projectKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}-(\\d+)\\b`, "gi");
  return [...new Set([...text.matchAll(re)].map((m) => `${projectKey.toUpperCase()}-${m[1]}`))];
}

export function testCommand(template: string, files: string[], junit: string, platform = process.platform) {
  const quote = (s: string) => (platform === "win32" ? `"${s.replaceAll('"', '""')}"` : `'${s.replaceAll("'", `'\\''`)}'`);
  return template.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
}

export async function git(args: string[], cwd = process.cwd()) {
  return (await exec("git", ["-c", "core.quotePath=false", ...args], { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
}

export async function baseRef(explicit?: string, env = process.env) {
  if (explicit) return explicit;
  if (env.GITHUB_BASE_REF) {
    const ref = `origin/${env.GITHUB_BASE_REF}`;
    await git(["rev-parse", "--verify", "--quiet", ref]).catch(() =>
      git(["fetch", "--no-tags", "origin", `${env.GITHUB_BASE_REF}:refs/remotes/${ref}`]),
    );
    return ref;
  }
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    try {
      await git(["rev-parse", "--verify", "--quiet", ref]);
      return ref;
    } catch {}
  }
  throw new Error("No base branch found. Pass --base <ref>.");
}

function shell(command: string, cwd: string, quiet: boolean, env: NodeJS.ProcessEnv = {}) {
  return new Promise<number>((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: quiet ? "ignore" : ["ignore", "inherit", "inherit"],
      env: { ...process.env, ...env, TESNA_TOKEN: undefined, TESNA_GITHUB_TOKEN: undefined },
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

export function prHeadSha(env = process.env, read = (p: string) => readFileSync(p, "utf8")) {
  if (!env.GITHUB_EVENT_PATH || !/^pull_request/.test(env.GITHUB_EVENT_NAME ?? "")) return undefined;
  try {
    const sha = JSON.parse(read(env.GITHUB_EVENT_PATH)).pull_request?.head?.sha;
    return typeof sha === "string" && /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

async function checkout(commit: string, root: string, sub: string, overlay: { path: string; from: string }[], install?: string) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-prove-"));
  await git(["worktree", "add", "--detach", "--force", dir, commit], root);
  try {
    for (const file of overlay) {
      const target = join(dir, file.path);
      await mkdir(dirname(target), { recursive: true });
      const { stdout } = await exec("git", ["show", `${file.from}:${file.path}`], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
      await writeFile(target, stdout);
    }
    if (install) {
      const code = await shell(install, join(dir, sub), true);
      if (code !== 0) throw new Error(`\`${install}\` failed with exit code ${code} in a clean checkout of ${commit.slice(0, 7)}.`);
    } else {
      for (const d of new Set(["", sub])) {
        const from = join(root, d, "node_modules");
        const to = join(dir, d, "node_modules");
        if (existsSync(from) && !existsSync(to)) await symlink(from, to, "dir");
      }
    }
  } catch (e) {
    await git(["worktree", "remove", "--force", dir], root).catch(() => rm(dir, { recursive: true, force: true }));
    throw e;
  }
  return dir;
}

export function e2eReport(dir: string) {
  for (let d = dir; ; d = dirname(d)) {
    if (["ts", "mts", "js", "mjs"].some((ext) => existsSync(join(d, `e2e.config.${ext}`)))) return join(d, ".e2e", "junit.xml");
    if (dirname(d) === d) return undefined;
  }
}

const PLAYWRIGHT_TEST = /(?<![\w-])playwright(?:@[\w.^~<>=*-]+)? test(?![\w-])/g;

export function rerunCommand(template: string) {
  if (!runnersIn(template).some((r) => r.retriesOff)) return template;
  return template.replace(/\s--retries(?:=\S+|\s+[^\s-]\S*)/g, "").replace(PLAYWRIGHT_TEST, "$& --retries=0");
}

const PYTEST_TB = /(?<![\w-])--tb(?:=|\s+)\S+/g;

export function pytestCommand(template: string) {
  return runnersIn(template).some((r) => r.name === "pytest") ? template.replace(PYTEST_TB, "--tb=short") : template;
}

const PRELOAD = fileURLToPath(new URL("./preload.cjs", import.meta.url));

export const withPreload = (current: string | undefined, preload = PRELOAD) =>
  existsSync(preload) ? [current, `--require "${preload.replace(/[\\"]/g, "\\$&")}"`].filter(Boolean).join(" ") : current;

export type RunOptions = { again?: boolean; classify?: boolean; preload?: string };

export async function runTests(
  dir: string,
  template: string,
  files: string[],
  quiet: boolean,
  failures?: Map<string, string>,
  junit = join(dir, ".tesna-junit.xml"),
  { again = false, classify = true, preload = PRELOAD }: RunOptions = {},
) {
  const e2e = runnersIn(template).some((r) => r.name === "e2e") ? e2eReport(dir) : undefined;
  if (e2e) await rm(e2e, { force: true });
  await rm(junit, { force: true });
  const scratch = classify ? await mkdtemp(join(tmpdir(), "tesna-run-")) : undefined;
  const env: NodeJS.ProcessEnv = { TESNA_JUNIT: junit, JEST_JUNIT_OUTPUT_FILE: junit, PLAYWRIGHT_JUNIT_OUTPUT_FILE: junit, PLAYWRIGHT_JUNIT_OUTPUT_NAME: junit };
  const factsFile = scratch && join(scratch, "facts.json");
  try {
    if (scratch) {
      await writeFile(join(scratch, "reporter.cjs"), REPORTER);
      Object.assign(env, {
        PW_TEST_REPORTER: join(scratch, "reporter.cjs"),
        TESNA_PLAYWRIGHT_FACTS: factsFile,
        TESNA_PLAYWRIGHT_UNHANDLED: join(scratch, "unhandled.log"),
        PYTEST_ADDOPTS: [process.env.PYTEST_ADDOPTS, "--tb=short"].filter(Boolean).join(" "),
      });
      env.NODE_OPTIONS = withPreload(process.env.NODE_OPTIONS, preload);
    }
    await shell(testCommand(classify ? pytestCommand(again ? rerunCommand(template) : template) : template, files, junit), dir, quiet, env);
    const facts = factsFile ? await readFile(factsFile, "utf8").then(parseFacts, () => undefined) : undefined;
    for (const path of e2e ? [junit, e2e] : [junit]) {
      try {
        return parseJUnit(await readFile(path, "utf8"), failures, rulesFor(template, facts, !existsSync(preload)));
      } catch {}
    }
    return new Map<string, Outcome>();
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

const once = (subject: string, plural: boolean, why: string) => `${subject} ran once and ${plural ? "were" : "was"} not run again to check ${plural ? "they are" : "it is"} stable: ${why}.`;

const NO_FILE = "no test file holding the key or title was found";

export async function rerunPlan(dir: string, changed: string[], tracked: string[], candidates: Case[], template: string) {
  const none = (why: string) => ({ files: [] as string[], skip: candidates.map((c) => c.test_key), note: once(`The proven test case${candidates.length > 1 ? "s" : ""}`, candidates.length > 1, why) });
  if (!template.includes("{files}")) return none("the test command in tesna.yaml has no {files}, so another run would run every test");
  if (changed.length) return { files: changed, skip: [] as (string | null)[], note: undefined };
  const texts = await Promise.all(tracked.map((f) => readFile(join(dir, f), "utf8").then((t) => t.toLowerCase(), () => "")));
  const picked = new Set<number>();
  const lost: Case[] = [];
  for (const c of candidates) {
    const needles = [c.test_key, c.title.trim()].filter(Boolean).map((n) => n!.toLowerCase());
    const found = texts.flatMap((t, i) => (needles.some((n) => t.includes(n)) ? [i] : []));
    if (found.length) found.forEach((i) => picked.add(i));
    else lost.push(c);
  }
  if (!picked.size) return none(NO_FILE);
  const shown = lost.slice(0, 3).map((c) => c.test_key);
  const names = `${shown.join(", ")}${lost.length > shown.length ? ` and ${lost.length - shown.length} more` : ""}`;
  return { files: tracked.filter((_, i) => picked.has(i)), skip: lost.map((c) => c.test_key), note: lost.length ? once(names, lost.length > 1, NO_FILE) : undefined };
}

export async function proveCommit(opts: {
  base?: string;
  sub: string;
  template: string;
  tests: RegExp;
  install?: string;
  quiet: boolean;
  cases: (refs: string) => Promise<{ stories: string[]; cases: Case[] }>;
  rerun: boolean;
  onPhase?: (label: string) => void;
}) {
  const root = await git(["rev-parse", "--show-toplevel"]);
  if (await git(["status", "--porcelain"], root)) {
    throw new Error("Commit your work first. prove tests commits, so its results match what you push.");
  }
  if ((await git(["rev-parse", "--is-shallow-repository"], root)) === "true") await git(["fetch", "--unshallow", "--no-tags", "origin"], root);
  const base = await baseRef(opts.base);
  const head = await git(["rev-parse", "HEAD"], root);
  const mergeBase = await git(["merge-base", base, head], root);
  const prefix = opts.sub ? `${opts.sub}/` : "";
  const changed = (await git(["diff", "--name-only", "--diff-filter=AMR", mergeBase, head], root))
    .split("\n")
    .filter((f) => f.startsWith(prefix) && opts.tests.test(f.slice(prefix.length)));
  const files = changed.map((f) => f.slice(prefix.length));
  const touched = (await git(["diff", "--name-only", "-M", mergeBase, head], root))
    .split("\n")
    .filter((f) => f.startsWith(prefix) && opts.tests.test(f.slice(prefix.length)));
  const testDiff = touched.length ? await git(["diff", "-M", "-U0", mergeBase, head, "--", ...touched], root) : "";
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..${head}`], root);
  const branch = process.env.GITHUB_HEAD_REF || (await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => ""));
  const dirs: string[] = [];
  try {
    const beforeDir = await checkout(mergeBase, root, opts.sub, changed.map((path) => ({ path, from: head })), opts.install);
    dirs.push(beforeDir);
    const afterDir = await checkout(head, root, opts.sub, [], opts.install);
    dirs.push(afterDir);
    opts.onPhase?.("Without your change: running the tests (1 of 2)");
    const baseFailures = new Map<string, string>();
    const before = await runTests(join(beforeDir, opts.sub), opts.template, files, true, baseFailures);
    opts.onPhase?.("With your change: running the tests (2 of 2)");
    const failures = new Map<string, string>();
    const after = await runTests(join(afterDir, opts.sub), opts.template, files, opts.quiet, failures);
    const refs = `${branch}\n${log}`;
    const planned = await opts.cases(refs);
    const candidates = opts.rerun ? judge(planned.cases, before, after).filter((v) => v.verdict === "proven") : [];
    const reruns: Reruns = { before: [], after: [], afterFailures: [] };
    const notes: string[] = [];
    if (candidates.length) {
      const here = join(afterDir, opts.sub);
      const tracked = files.length ? [] : (await git(["ls-files"], here)).split("\n").filter((f) => f && opts.tests.test(f));
      const plan = await rerunPlan(here, files, tracked, candidates, opts.template);
      if (plan.note) notes.push(plan.note);
      reruns.skip = plan.skip;
      if (plan.files.length) {
        for (let i = 1; i <= RERUNS; i++) {
          opts.onPhase?.(`Running the tests again to check they are stable (${i} of ${RERUNS})`);
          reruns.before.push(await runTests(join(beforeDir, opts.sub), opts.template, plan.files, true, undefined, undefined, { again: true }));
          const rerunFailures = new Map<string, string>();
          reruns.after.push(await runTests(join(afterDir, opts.sub), opts.template, plan.files, true, rerunFailures, undefined, { again: true }));
          reruns.afterFailures!.push(rerunFailures);
        }
      }
    }
    const workflows = await changedWorkflows(root, mergeBase, head);
    const configs = await changedConfig(root, mergeBase, head, `${prefix}tesna.yaml`);
    return { root, head, mergeBase, changed, before, after, failures, baseFailures, testDiff, planned, reruns, notes, workflows, configs };
  } finally {
    for (const d of dirs) await git(["worktree", "remove", "--force", d], root).catch(() => rm(d, { recursive: true, force: true }));
  }
}

const withoutComments = (text: string) => text.replace(/^\s*#.*$/gm, "");

export const runsTesna = (text: string) => /\buses:\s*["']?tesna-dev\/|@tesna-dev\/cli|\btesna\s+prove\b/.test(withoutComments(text));

async function changedWorkflows(root: string, base: string, head: string) {
  const rows = (await git(["diff", "--name-status", "-M", base, head, "--", ".github/workflows"], root)).split("\n").filter(Boolean);
  const show = (ref: string, path: string) => git(["show", `${ref}:${path}`], root).catch(() => "");
  const changed: string[] = [];
  for (const row of rows) {
    const paths = row.split("\t").slice(1).filter((p) => /\.ya?ml$/.test(p));
    const texts = await Promise.all(paths.flatMap((p) => [show(base, p), show(head, p)]));
    if (paths.length && texts.some(runsTesna)) changed.push(paths.at(-1)!);
  }
  return changed;
}

const CONFIG_KEYS = ["test", "tests", "install"] as const;

async function changedConfig(root: string, base: string, head: string, path: string) {
  const read = (ref: string) => git(["show", `${ref}:${path}`], root).then(parseYaml, () => ({}) as Config);
  const [was, now] = await Promise.all([read(base), read(head)]);
  const keys = CONFIG_KEYS.filter((k) => was[k] !== now[k]);
  return keys.length ? [{ file: path, keys }] : [];
}

export function globToRegex(glob: string) {
  const parts = glob.split(/\s+/).filter(Boolean).map((g) => {
    let re = "";
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === "*" && g[i + 1] === "*") {
        re += g[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += g[i + 2] === "/" ? 2 : 1;
      } else if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return re;
  });
  return new RegExp(`^(?:${parts.join("|")})$`);
}

export const DEFAULT_TESTS = "**/*.test.* **/*.spec.* **/__tests__/** **/tests/** **/test/**";

const COUNT: Record<Exclude<Kind, "proven">, [string, string]> = {
  guard: ["guard still passes", "guards still pass"],
  proves_nothing: ["proves nothing", "prove nothing"],
  flaky: ["flaky", "flaky"],
  fails: ["fails", "fail"],
  no_baseline: ["test didn't run before", "tests didn't run before"],
  not_run: ["test didn't run", "tests didn't run"],
  not_automated: ["not automated", "not automated"],
};

const PROBLEMS = ["proves_nothing", "flaky", "fails", "no_baseline", "not_run", "not_automated"] as const;

export function tally(verdicts: Verdict[]) {
  const agreed = verdicts.filter((v) => !v.assumed);
  const assumed = verdicts.filter((v) => v.assumed);
  const n = (list: Verdict[], k: Kind) => list.filter((v) => v.verdict === k).length;
  const text = (k: Exclude<Kind, "proven">, count: number) => `${count} ${COUNT[k][count === 1 ? 0 : 1]}`;
  return {
    proven: n(agreed, "proven"),
    total: agreed.length - n(agreed, "guard"),
    guard: n(agreed, "guard") ? text("guard", n(agreed, "guard")) : "",
    problems: PROBLEMS.filter((k) => n(verdicts, k)).map((kind) => ({ kind, count: n(verdicts, kind), text: text(kind, n(verdicts, kind)) })),
    agreed: agreed.length,
    assumed: assumed.length,
    agree: [...new Set(assumed.map((v) => v.story))].map((s) => `tesna agree ${s}`),
    unagreed: [...new Set(assumed.map((v) => v.story))].filter((s) => !agreed.some((v) => v.story === s && v.verdict !== "guard")),
  };
}

export const passes = (verdicts: Verdict[]) => verdicts.length > 0 && verdicts.every(isOk) && !tally(verdicts).unagreed.length;

const list = (items: string[]) => new Intl.ListFormat("en").format(items);

export const assumedNote = (t: ReturnType<typeof tally>, quote = "") =>
  `${t.assumed} test case${t.assumed === 1 ? " is" : "s are"} assumed: nobody has agreed ${t.assumed === 1 ? "it" : "them"} yet. ${t.unagreed.length ? `${list(t.unagreed)} ${t.unagreed.length === 1 ? "has" : "have"} no agreed test case to prove, so prove does not pass. ` : ""}Once a person says ${t.assumed === 1 ? "it is" : "they are"} right: ${list(t.agree.map((c) => `${quote}${c}${quote}`))}${t.unagreed.length ? ", then run prove again" : ""}`;

export const flagsTitle = (flags: Flag[]) => (flags.some((f) => f.kind === "workflow_changed" || f.kind === "config_changed") ? "Changed files worth a look" : "Changed tests worth a look");

export function summaryMarkdown(r: Result) {
  const t = tally(r.verdicts);
  const icon = (v: Verdict) => (isOk(v) ? "✅" : v.verdict === "not_automated" ? "➖" : "❌");
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const headline = t.total || !t.assumed ? `${t.proven} of ${t.total} ${t.assumed ? "agreed " : ""}test cases proven` : t.agreed ? "No agreed test cases to prove yet" : "No agreed test cases yet";
  return [
    `### Tesna prove · ${headline}${t.assumed ? ` · ${t.assumed} assumed, not agreed yet${t.problems.map((p) => ` · ${p.text}`).join("")}` : ""}${t.guard && ` · ${t.guard}`}`,
    "",
    `Stories ${r.stories.join(", ")} on commit \`${r.commit.slice(0, 7)}\`. Each test must fail without the change and pass with it.`,
    "",
    "| | Story | Test case | Verdict |",
    "| --- | --- | --- | --- |",
    ...r.verdicts.map((v) => `| ${icon(v)} | ${cell(v.story_title ? `${v.story} ${v.story_title}` : v.story)} | ${cell(v.title)} | ${labelOf(v)}${v.runs ? ` (${runCounts(v)})` : ""}${v.assumed ? " (assumed, not agreed yet)" : ""} |`),
    "",
    ...(t.assumed ? [assumedNote(t, "`"), ""] : []),
    ...(r.verdicts.some((v) => v.advice) ? ["#### What to do", "", ...r.verdicts.filter((v) => v.advice).map((v) => `- ${cell(v.title)}: ${cell(v.advice!)}`), ""] : []),
    ...(r.notes?.length ? [...r.notes, ""] : []),
    ...(r.flags?.length ? [`#### ${flagsTitle(r.flags)}`, "", ...r.flags.map((f) => `- \`${f.file}\`: ${cell(f.detail)}`), ""] : []),
    r.uploaded === undefined ? "Results were not uploaded: use a CI key (tsn_) as the token." : `Uploaded ${r.uploaded} results to Tesna.`,
    "",
  ].join("\n");
}

type Runner = { word: string; at?: RegExp; name: string; dep?: string; test?: string; needs?: string; errorIsNoRun?: boolean; noVerdict?: RegExp; retriesOff?: boolean; ignore?: string; ci?: { dep: string; run: string }; node?: number };

const RUNNERS: Runner[] = [
  { word: "vitest", name: "Vitest", dep: "vitest", test: "npx vitest run {files} --reporter=junit --outputFile={junit}", errorIsNoRun: true },
  { word: "jest", name: "Jest", dep: "jest", test: "npx jest {files} --reporters=default --reporters=jest-junit", needs: "jest-junit", errorIsNoRun: true },
  { word: "mocha", name: "Mocha", dep: "mocha", test: "npx mocha {files} --reporter xunit --reporter-option output={junit}", errorIsNoRun: true },
  { word: "playwright", name: "Playwright", dep: "@playwright/test", test: "npx playwright test {files} --reporter=junit", errorIsNoRun: true, retriesOff: true, ci: { dep: "@playwright/test", run: "npx --no-install playwright install --with-deps" } },
  {
    word: "e2e run",
    at: /(?<!(?:--filter|-F|--prefix|-C|--cwd|--dir|--workspace|-w|\bworkspace)\s+)(?:(?<=^|\s)|(?<=\.bin\/))e2e(?:@[\w.^~<>=*-]+)? run\b/,
    name: "e2e",
    dep: "e2e",
    test: "npx e2e run {files} --reporter junit --retries 0 --output .e2e",
    errorIsNoRun: true,
    noVerdict: /^(?:ASSERTION_INCONCLUSIVE|MODEL_REFUSED|MODEL_OUTPUT_INVALID|CONTEXT_OVERFLOW|STEP_BUDGET_EXHAUSTED|STEP_NO_CONCLUSION|STEP_TIMEOUT|AUTOMATION_UNSUPPORTED|APP_NOT_OPEN)$/,
    ignore: ".e2e/",
    ci: { dep: "@e2e-dev/web", run: "npx --no-install e2e-web install chromium --with-deps" },
    node: 24,
  },
  { word: "cypress", name: "Cypress" },
  { word: "pytest", name: "pytest", errorIsNoRun: true },
  { word: "node --test", name: "node:test", test: "node --test --test-reporter=junit --test-reporter-destination={junit} {files}", errorIsNoRun: true },
  { word: "bun test", name: "bun test", test: "bun test {files} --reporter=junit --reporter-outfile={junit}", errorIsNoRun: true },
];

const AT = new Map(RUNNERS.map((r) => [r, r.at ?? new RegExp(`(?<![\\w.-])${r.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w:.-])`)]));

function runnersIn(command: string) {
  return RUNNERS.map((r) => ({ r, i: command.search(AT.get(r)!) }))
    .filter((x) => x.i >= 0)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.r);
}

export const frameworkOf = (command: string) => runnersIn(command)[0]?.name;

export function ciSetup(command: string, deps: Record<string, string> = {}) {
  const found = runnersIn(command);
  return { node: Math.max(22, ...found.map((r) => r.node ?? 0)), steps: found.flatMap((r) => (r.ci && r.ci.dep in deps ? [r.ci.run] : [])) };
}

export function rulesFor(command: string, facts?: Facts, scriptMissing = false): Rules {
  const found = runnersIn(command);
  return {
    error: found.length > 0 && found.every((r) => r.errorIsNoRun) ? "errored" : "failed",
    noVerdict: found.find((r) => r.noVerdict)?.noVerdict,
    facts,
    playwright: found.some((r) => r.name === "Playwright"),
    ...(scriptMissing ? { scriptMissing } : {}),
  };
}

type Pkg = { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

export function detectRunner(pkg: Pkg | null) {
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const script = pkg?.scripts?.test ?? "";
  const named = runnersIn(script).filter((r) => r.test);
  const runner = named[0] ?? RUNNERS.find((r) => r.test && r.dep && r.dep in deps && !/^(?:workspace|file|link|portal):/.test(deps[r.dep]));
  if (!runner?.test) return undefined;
  return { name: runner.name, test: runner.test, needs: runner.needs && !(runner.needs in deps) ? runner.needs : undefined, ignore: runner.ignore };
}

export const TEST_EXAMPLES = RUNNERS.filter((r) => r.word === "vitest" || r.word === "node --test").map((r) => `  test: ${r.test}`).join("\n");
