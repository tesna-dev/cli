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

export type Outcome = "passed" | "failed" | "skipped";

export function parseJUnit(xml: string) {
  const results = new Map<string, Outcome>();
  const attr = (tag: string, name: string) =>
    tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]?.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") ?? "";
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = attr(m[1], "name").trim();
    const classname = attr(m[1], "classname").trim();
    const body = m[3] ?? "";
    const outcome: Outcome = /<(failure|error)\b/.test(body) ? "failed" : /<skipped\b/.test(body) ? "skipped" : "passed";
    for (const key of [name, classname ? `${classname}.${name}` : ""]) {
      if (!key) continue;
      const prev = results.get(key);
      if (prev !== "failed") results.set(key, prev === "passed" && outcome !== "failed" ? "passed" : outcome);
    }
  }
  return results;
}

export type Case = { story: string; title: string; test_key: string | null };
export type Verdict = Case & {
  verdict: "proven" | "proves_nothing" | "no_baseline" | "fails" | "not_run" | "not_automated";
  before?: Outcome | "missing";
  after?: Outcome | "missing";
};

export const mentions = (name: string, key: string) =>
  new RegExp(`(?:^|[^a-z0-9.-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9-])`, "i").test(name);

function find(results: Map<string, Outcome>, c: Case) {
  const exact = (c.test_key && results.get(c.test_key)) ?? results.get(c.title.trim());
  if (exact || !c.test_key) return exact;
  let found: Outcome | undefined;
  for (const [name, outcome] of results) {
    if (!mentions(name, c.test_key)) continue;
    if (outcome === "failed") return outcome;
    if (found !== "passed") found = outcome;
  }
  return found;
}

export function judge(cases: Case[], before: Map<string, Outcome>, after: Map<string, Outcome>): Verdict[] {
  return cases.map((c) => {
    if (!c.test_key) return { ...c, verdict: "not_automated" };
    const b = find(before, c) ?? "missing";
    const a = find(after, c) ?? "missing";
    if (a === "missing" || a === "skipped") return { ...c, verdict: "not_run", before: b, after: a };
    if (a === "failed") return { ...c, verdict: "fails", before: b, after: a };
    const verdict = b === "failed" ? "proven" : b === "passed" ? "proves_nothing" : "no_baseline";
    return { ...c, verdict, before: b, after: a };
  });
}

export const LABEL: Record<Verdict["verdict"], string> = {
  proven: "proven: fails without the change, passes with it",
  proves_nothing: "proves nothing: passes even without the change",
  no_baseline: "not proven: it couldn't run without the change, so nothing showed it failing there",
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

async function git(args: string[], cwd = process.cwd()) {
  return (await exec("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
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
      env: { ...process.env, ...env },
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
  for (const file of overlay) {
    const target = join(dir, file.path);
    await mkdir(dirname(target), { recursive: true });
    const { stdout } = await exec("git", ["show", `${file.from}:${file.path}`], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
    await writeFile(target, stdout);
  }
  if (install) {
    const code = await shell(install, join(dir, sub), true);
    if (code !== 0) {
      await git(["worktree", "remove", "--force", dir], root).catch(() => rm(dir, { recursive: true, force: true }));
      throw new Error(`\`${install}\` failed with exit code ${code} in a clean checkout of ${commit.slice(0, 7)}.`);
    }
  } else {
    for (const d of new Set(["", sub])) {
      const from = join(root, d, "node_modules");
      const to = join(dir, d, "node_modules");
      if (existsSync(from) && !existsSync(to)) await symlink(from, to, "dir");
    }
  }
  return dir;
}

async function runTests(dir: string, template: string, files: string[], quiet: boolean) {
  const junit = join(dir, ".tesna-junit.xml");
  await shell(testCommand(template, files, junit), dir, quiet, {
    JEST_JUNIT_OUTPUT_FILE: junit,
    PLAYWRIGHT_JUNIT_OUTPUT_FILE: junit,
    PLAYWRIGHT_JUNIT_OUTPUT_NAME: junit,
  });
  try {
    return parseJUnit(await readFile(junit, "utf8"));
  } catch {
    return new Map<string, Outcome>();
  }
}

export async function proveCommit(opts: {
  base?: string;
  sub: string;
  template: string;
  tests: RegExp;
  install?: string;
  quiet: boolean;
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
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..${head}`], root);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const dirs: string[] = [];
  try {
    const beforeDir = await checkout(mergeBase, root, opts.sub, changed.map((path) => ({ path, from: head })), opts.install);
    dirs.push(beforeDir);
    const afterDir = await checkout(head, root, opts.sub, [], opts.install);
    dirs.push(afterDir);
    const before = await runTests(join(beforeDir, opts.sub), opts.template, files, true);
    const after = await runTests(join(afterDir, opts.sub), opts.template, files, opts.quiet);
    return { root, head, mergeBase, changed, before, after, refs: `${branch}\n${log}` };
  } finally {
    for (const d of dirs) await git(["worktree", "remove", "--force", d], root).catch(() => rm(d, { recursive: true, force: true }));
  }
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

export function summaryMarkdown(r: { commit: string; stories: string[]; uploaded?: number; verdicts: Verdict[] }) {
  const proven = r.verdicts.filter((v) => v.verdict === "proven").length;
  const icon = (v: Verdict) => (v.verdict === "proven" ? "✅" : v.verdict === "not_automated" ? "➖" : "❌");
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  return [
    `### Tesna prove · ${proven} of ${r.verdicts.length} test cases proven`,
    "",
    `Stories ${r.stories.join(", ")} on commit \`${r.commit.slice(0, 7)}\`. Each test must fail without the change and pass with it.`,
    "",
    "| | Story | Test case | Verdict |",
    "| --- | --- | --- | --- |",
    ...r.verdicts.map((v) => `| ${icon(v)} | ${v.story} | ${cell(v.title)} | ${LABEL[v.verdict]} |`),
    "",
    r.uploaded === undefined ? "Results were not uploaded: use a CI key (tsn_) as the token." : `Uploaded ${r.uploaded} results to Tesna.`,
    "",
  ].join("\n");
}

type Runner = { word: string; name: string; dep?: string; test?: string; needs?: string };

const RUNNERS: Runner[] = [
  { word: "playwright", name: "Playwright", dep: "@playwright/test", test: "npx playwright test {files} --reporter=junit" },
  { word: "cypress", name: "Cypress" },
  { word: "vitest", name: "Vitest", dep: "vitest", test: "npx vitest run {files} --reporter=junit --outputFile={junit}" },
  { word: "jest", name: "Jest", dep: "jest", test: "npx jest {files} --reporters=default --reporters=jest-junit", needs: "jest-junit" },
  { word: "mocha", name: "Mocha", dep: "mocha", test: "npx mocha {files} --reporter xunit --reporter-option output={junit}" },
  { word: "pytest", name: "pytest" },
  { word: "node --test", name: "node:test", test: "node --test --test-reporter=junit --test-reporter-destination={junit} {files}" },
  { word: "bun test", name: "bun test", test: "bun test {files} --reporter=junit --reporter-outfile={junit}" },
];

export const frameworkOf = (command: string) => RUNNERS.find((r) => command.includes(r.word))?.name;

type Pkg = { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

export function detectRunner(pkg: Pkg | null) {
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const script = pkg?.scripts?.test ?? "";
  const runner = RUNNERS.find((r) => r.test && script.includes(r.word)) ?? RUNNERS.find((r) => r.test && r.dep && r.dep in deps);
  if (!runner?.test) return undefined;
  return { name: runner.name, test: runner.test, needs: runner.needs && !(runner.needs in deps) ? runner.needs : undefined };
}

export const TEST_EXAMPLES = RUNNERS.filter((r) => r.word === "vitest" || r.word === "node --test").map((r) => `  test: ${r.test}`).join("\n");
