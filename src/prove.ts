import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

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

type Crash = (failure: { type: string; message: string; inner: string }) => boolean;

export type Rules = { error: "errored" | "failed"; noVerdict?: RegExp; crashed?: Crash[] };

const MATCHER = /expect\(.*?\)\.(?:not\.)?\w+/;
const CODE_FRAME = /^\s*(?:>\s*)?\d+ \|/;
const EXCEPTION = /^(?!AssertionError\b|Failed\b)(?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*(?::\s|$)/;

const playwrightCrash: Crash = ({ type, inner }) => {
  if (type !== "FAILURE") return false;
  const lines = inner.split("\n").slice(1);
  const frame = lines.findIndex((l) => CODE_FRAME.test(l) || /^\s+at /.test(l));
  return !MATCHER.test((frame < 0 ? lines : lines.slice(0, frame)).join("\n"));
};

const pytestCrash: Crash = ({ type, message }) => type === "" && EXCEPTION.test(message.split(/\n|&#10;/)[0].trim());

function element(body: string, tag: string) {
  const m = body.match(new RegExp(`<${tag}\\b((?:[^>"]|"[^"]*")*?)(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`));
  return m ? { attrs: m[1], text: unescapeXml(`${m[1]} ${m[2] ?? ""}`), inner: unescapeXml((m[2] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")) } : undefined;
}

export function parseJUnit(xml: string, failures?: Map<string, string>, rules: Rules = { error: "errored" }) {
  const results = new Map<string, Outcome>();
  const attr = (tag: string, name: string) =>
    tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`))?.slice(1).find((v) => v !== undefined)?.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") ?? "";
  for (const m of xml.matchAll(/<testcase\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = attr(m[1], "name").trim();
    const classname = attr(m[1], "classname").trim();
    const body = m[3] ?? "";
    const failure = element(body, "failure");
    const error = element(body, "error");
    const outcome: Outcome = failure
      ? rules.noVerdict?.test(attr(failure.attrs, "type")) || REFUSED.test(failure.text) || rules.crashed?.some((crashed) => crashed({ type: attr(failure.attrs, "type"), message: attr(failure.attrs, "message"), inner: failure.inner }))
        ? "errored"
        : "failed"
      : error
        ? UNREACHABLE.test(error.text)
          ? "errored"
          : rules.error
        : /<skipped\b/.test(body)
          ? "skipped"
          : "passed";
    const message = failures && (outcome === "failed" || outcome === "errored") ? failureText(body) : "";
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
};
export type Flag = { kind: string; file: string; detail: string };
export type Result = { ok?: boolean; commit: string; base?: string; stories: string[]; uploaded?: number; verdicts: Verdict[]; flags?: Flag[] };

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

export type Reruns = { before: Map<string, Outcome>[]; after: Map<string, Outcome>[] };

const worst = (runs: (Outcome | "missing")[]) => runs.reduce<Outcome | undefined>((a, o) => (o === "missing" ? a : worse(a, o)), undefined) ?? "missing";

export function settle(verdicts: Verdict[], reruns: Reruns): Verdict[] {
  if (!reruns.before.length && !reruns.after.length) return verdicts;
  return verdicts.map((v) => {
    if (v.verdict !== "proven") return v;
    const side = (first: Verdict["before"], more: Map<string, Outcome>[]) => [first!, ...more.map((m) => find(m, v) ?? ("missing" as const))];
    const runs = { before: side(v.before, reruns.before), after: side(v.after, reruns.after) };
    const steady = ([first, ...rest]: (Outcome | "missing")[]) => rest.every((o) => o === first);
    if (steady(runs.before) && steady(runs.after)) return { ...v, runs };
    return { ...v, verdict: "flaky", before: worst(runs.before), after: worst(runs.after), runs };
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
    const from = erroredBefore ? baseFailures : failures;
    const key = v.test_key;
    const text = (key && from.get(key)) || from.get(v.title.trim()) || [...from].find(([name]) => key && mentions(name, key))?.[1];
    if (erroredBefore) return { ...v, message: `Without your change the test errored before it could check anything${text ? `:\n${text}` : "."}` };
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

export async function runTests(
  dir: string,
  template: string,
  files: string[],
  quiet: boolean,
  failures?: Map<string, string>,
  junit = join(dir, ".tesna-junit.xml"),
) {
  const e2e = runnersIn(template).some((r) => r.name === "e2e") ? e2eReport(dir) : undefined;
  if (e2e) await rm(e2e, { force: true });
  await shell(testCommand(template, files, junit), dir, quiet, {
    TESNA_JUNIT: junit,
    JEST_JUNIT_OUTPUT_FILE: junit,
    PLAYWRIGHT_JUNIT_OUTPUT_FILE: junit,
    PLAYWRIGHT_JUNIT_OUTPUT_NAME: junit,
  });
  for (const path of e2e ? [junit, e2e] : [junit]) {
    try {
      return parseJUnit(await readFile(path, "utf8"), failures, rulesFor(template));
    } catch {}
  }
  return new Map<string, Outcome>();
}

async function rerunFiles(dir: string, files: string[], candidates: Case[]) {
  const texts = await Promise.all(files.map((f) => readFile(join(dir, f), "utf8").then((t) => t.toLowerCase(), () => "")));
  const picked = new Set<number>();
  for (const c of candidates) {
    const needles = [c.test_key, c.title.trim()].filter(Boolean).map((n) => n!.toLowerCase());
    const found = texts.flatMap((t, i) => (needles.some((n) => t.includes(n)) ? [i] : []));
    if (!found.length) return files;
    for (const i of found) picked.add(i);
  }
  return files.filter((_, i) => picked.has(i));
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
    const reruns: Reruns = { before: [], after: [] };
    if (candidates.length) {
      const picked = await rerunFiles(join(afterDir, opts.sub), files, candidates);
      for (let i = 1; i <= RERUNS; i++) {
        opts.onPhase?.(`Running the tests again to check they are stable (${i} of ${RERUNS})`);
        reruns.before.push(await runTests(join(beforeDir, opts.sub), opts.template, picked, true));
        reruns.after.push(await runTests(join(afterDir, opts.sub), opts.template, picked, true));
      }
    }
    return { root, head, mergeBase, changed, before, after, failures, baseFailures, testDiff, planned, reruns, workflows: await changedWorkflows(root, mergeBase, head) };
  } finally {
    for (const d of dirs) await git(["worktree", "remove", "--force", d], root).catch(() => rm(d, { recursive: true, force: true }));
  }
}

export const runsTesna = (text: string) => /\buses:\s*["']?tesna-dev\/|@tesna-dev\/cli|\btesna\s+prove\b/.test(text);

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
  };
}

export const assumedNote = (t: ReturnType<typeof tally>, quote = "") =>
  `${t.assumed} test case${t.assumed === 1 ? " is" : "s are"} assumed: nobody has agreed ${t.assumed === 1 ? "it" : "them"} yet. Once a person says ${t.assumed === 1 ? "it is" : "they are"} right: ${t.agree.map((c) => `${quote}${c}${quote}`).join(" or ")}`;

export const flagsTitle = (flags: Flag[]) => (flags.some((f) => f.kind === "workflow_changed") ? "Changed files worth a look" : "Changed tests worth a look");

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
    ...r.verdicts.map((v) => `| ${icon(v)} | ${cell(v.story_title ? `${v.story} ${v.story_title}` : v.story)} | ${cell(v.title)} | ${LABEL[v.verdict]}${v.runs ? ` (${runCounts(v)})` : ""}${v.assumed ? " (assumed, not agreed yet)" : ""} |`),
    "",
    ...(t.assumed ? [assumedNote(t, "`"), ""] : []),
    ...(r.flags?.length ? [`#### ${flagsTitle(r.flags)}`, "", ...r.flags.map((f) => `- \`${f.file}\`: ${cell(f.detail)}`), ""] : []),
    r.uploaded === undefined ? "Results were not uploaded: use a CI key (tsn_) as the token." : `Uploaded ${r.uploaded} results to Tesna.`,
    "",
  ].join("\n");
}

type Runner = { word: string; at?: RegExp; name: string; dep?: string; test?: string; needs?: string; errorIsNoRun?: boolean; noVerdict?: RegExp; crashed?: Crash; ignore?: string; ci?: { dep: string; run: string }; node?: number };

const RUNNERS: Runner[] = [
  { word: "vitest", name: "Vitest", dep: "vitest", test: "npx vitest run {files} --reporter=junit --outputFile={junit}", errorIsNoRun: true },
  { word: "jest", name: "Jest", dep: "jest", test: "npx jest {files} --reporters=default --reporters=jest-junit", needs: "jest-junit", errorIsNoRun: true },
  { word: "mocha", name: "Mocha", dep: "mocha", test: "npx mocha {files} --reporter xunit --reporter-option output={junit}", errorIsNoRun: true },
  { word: "playwright", name: "Playwright", dep: "@playwright/test", test: "npx playwright test {files} --reporter=junit", errorIsNoRun: true, crashed: playwrightCrash, ci: { dep: "@playwright/test", run: "npx --no-install playwright install --with-deps" } },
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
  { word: "pytest", name: "pytest", errorIsNoRun: true, crashed: pytestCrash },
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

export function rulesFor(command: string): Rules {
  const found = runnersIn(command);
  return {
    error: found.length > 0 && found.every((r) => r.errorIsNoRun) ? "errored" : "failed",
    noVerdict: found.find((r) => r.noVerdict)?.noVerdict,
    crashed: found.flatMap((r) => (r.crashed ? [r.crashed] : [])),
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
