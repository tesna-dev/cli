import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type Config = { project?: string; env?: string; test?: string; tests?: string; install?: string };

export function parseYaml(text: string): Config {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^([a-z_]+):\s*(.*?)\s*$/);
    if (m && m[2]) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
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
  verdict: "proven" | "proves_nothing" | "fails" | "not_run" | "not_automated";
  before?: Outcome | "missing";
  after?: Outcome | "missing";
};

const find = (results: Map<string, Outcome>, c: Case) =>
  (c.test_key && results.get(c.test_key)) ?? results.get(c.title.trim());

export function judge(cases: Case[], before: Map<string, Outcome>, after: Map<string, Outcome>): Verdict[] {
  return cases.map((c) => {
    if (!c.test_key) return { ...c, verdict: "not_automated" };
    const b = find(before, c) ?? "missing";
    const a = find(after, c) ?? "missing";
    if (a === "missing" || a === "skipped") return { ...c, verdict: "not_run", before: b, after: a };
    if (a === "failed") return { ...c, verdict: "fails", before: b, after: a };
    return { ...c, verdict: b === "passed" ? "proves_nothing" : "proven", before: b, after: a };
  });
}

export const LABEL: Record<Verdict["verdict"], string> = {
  proven: "proven: fails without the change, passes with it",
  proves_nothing: "proves nothing: passes even without the change",
  fails: "fails on this commit",
  not_run: "no test ran for it",
  not_automated: "not automated yet",
};

export function storyKeys(text: string, projectKey: string) {
  const re = new RegExp(`\\b${projectKey}-(\\d+)\\b`, "gi");
  return [...new Set([...text.matchAll(re)].map((m) => `${projectKey.toUpperCase()}-${m[1]}`))];
}

export function testCommand(template: string, files: string[], junit: string) {
  const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  return template.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
}

async function git(args: string[], cwd = process.cwd()) {
  return (await exec("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
}

export async function baseRef(explicit?: string) {
  if (explicit) return explicit;
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    try {
      await git(["rev-parse", "--verify", "--quiet", ref]);
      return ref;
    } catch {}
  }
  throw new Error("No base branch found. Pass --base <ref>.");
}

function shell(command: string, cwd: string, quiet: boolean) {
  return new Promise<number>((resolve) => {
    const child = spawn(command, { cwd, shell: true, stdio: quiet ? "ignore" : ["ignore", "inherit", "inherit"] });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function checkout(commit: string, root: string, overlay: { path: string; from: string }[], install?: string) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-prove-"));
  await git(["worktree", "add", "--detach", "--force", dir, commit], root);
  for (const file of overlay) {
    const target = join(dir, file.path);
    await mkdir(dirname(target), { recursive: true });
    const { stdout } = await exec("git", ["show", `${file.from}:${file.path}`], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
    await writeFile(target, stdout);
  }
  if (install) await shell(install, dir, true);
  else if (existsSync(join(root, "node_modules"))) await symlink(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

async function runTests(dir: string, template: string, files: string[], quiet: boolean) {
  const junit = join(dir, ".tesna-junit.xml");
  await shell(testCommand(template, files, junit), dir, quiet);
  try {
    return parseJUnit(await readFile(junit, "utf8"));
  } catch {
    return new Map<string, Outcome>();
  }
}

export async function proveCommit(opts: { base: string; template: string; tests: RegExp; install?: string; quiet: boolean }) {
  const root = await git(["rev-parse", "--show-toplevel"]);
  const head = await git(["rev-parse", "HEAD"], root);
  const mergeBase = await git(["merge-base", opts.base, head], root);
  const changed = (await git(["diff", "--name-only", "--diff-filter=AM", mergeBase, head], root))
    .split("\n")
    .filter((f) => f && opts.tests.test(f));
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..${head}`], root);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const dirs: string[] = [];
  try {
    const beforeDir = await checkout(mergeBase, root, changed.map((path) => ({ path, from: head })), opts.install);
    dirs.push(beforeDir);
    const afterDir = await checkout(head, root, [], opts.install);
    dirs.push(afterDir);
    const before = await runTests(beforeDir, opts.template, changed, true);
    const after = await runTests(afterDir, opts.template, changed, opts.quiet);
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
