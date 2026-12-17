import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { ciMode, tesnaWorkflow } from "./ci.ts";
import { ciKeyLink, CliError, EXIT, findConfig, gitRoot, listProjects, readText, STOP_HOOK, STORE_SECRET, stopHooks, type Workspace } from "./cli.ts";
import { baseRef, e2eReport, frameworkOf, git } from "./prove.ts";

const exec = promisify(execFile);

type Check = { level: "ok" | "warn" | "fail"; text: string; fix?: string };

const CLI = "npx @tesna-dev/cli";

async function secretIsSet(root: string) {
  try {
    if (!/github\.com/.test(await git(["remote", "get-url", "origin"], root))) return undefined;
    const { stdout } = await exec("gh", ["secret", "list", "--json", "name", "-q", ".[].name"], { cwd: root, timeout: 10_000 });
    return stdout.split("\n").includes("TESNA_TOKEN");
  } catch {
    return undefined;
  }
}

function keyFix(workspace: Workspace | undefined) {
  const link = ciKeyLink(workspace);
  return link
    ? `If it isn't an organization or environment secret either:\n    Create the CI key: ${link}\n    ${STORE_SECRET}`
    : "If it isn't an organization or environment secret either: create a CI key in Tesna (Settings > API keys), then gh secret set TESNA_TOKEN";
}

type CiState = { workflow: string; mode: "keyless" | "key" | "none" };

async function checks(): Promise<{ out: Check[]; ci?: CiState }> {
  const out: Check[] = [];
  let ci: CiState | undefined;
  const add = (level: Check["level"], text: string, fix?: string) => out.push({ level, text, fix });

  const node = process.versions.node;
  if (Number(node.split(".")[0]) < 20) add("fail", `Node ${node} is older than 20. Tesna needs Node 20 or newer`, "Install Node 20 or newer");

  let projects: { key: string; name: string }[] | undefined;
  let workspace: Workspace | undefined;
  try {
    ({ projects, workspace } = await listProjects(true));
    add("ok", `Signed in to Tesna (${projects.length} project${projects.length === 1 ? "" : "s"})`);
  } catch (e) {
    add("fail", e instanceof CliError && e.code === EXIT.unreachable ? e.message : "Not signed in to Tesna", `${CLI} login`);
  }

  const { config, dir, sub } = await findConfig();
  const root = gitRoot();
  const code = (text: string) => text.split("\n").filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line)).join("\n");
  const installed = (name: string) =>
    [dir, ...(root ? [root] : [])].some((d) => {
      if (existsSync(join(d, "node_modules", name))) return true;
      try {
        const pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
        return name in { ...pkg.dependencies, ...pkg.devDependencies };
      } catch {
        return false;
      }
    });
  if (!config.project) add("fail", "No tesna.yaml with a project here", `${CLI} init`);
  else if (projects && !projects.some((p) => p.key.toLowerCase() === config.project!.toLowerCase())) {
    add("fail", `tesna.yaml names project ${config.project}, which this workspace doesn't have`, `Projects: ${projects.map((p) => p.key).join(", ") || "none"}. Fix the project line, or sign in to the other workspace.`);
  } else add("ok", `tesna.yaml: project ${config.project}`);

  const test = config.test ?? "";
  const runner = frameworkOf(test);
  if (!test) add("fail", "tesna.yaml has no test command, so check and prove can't run", `${CLI} init detects it, or add a test line with {files} and {junit}`);
  else {
    add("ok", `Test command: ${runner ?? "your own command"}`);
    if (!test.includes("{files}")) add("warn", "The test command has no {files}, so every run runs every test", "Add {files} where the test files go");
    if (runner === "Jest" && !installed("jest-junit")) add("fail", "Jest needs jest-junit to write its report", "npm install -D jest-junit");
    if (runner === "e2e") {
      const report = e2eReport(dir);
      const e2eDir = report ? dirname(dirname(report)) : undefined;
      const configText = e2eDir ? (await Promise.all(["ts", "mts", "js", "mjs"].map((ext) => readText(join(e2eDir, `e2e.config.${ext}`))))).find((t) => t !== null) : undefined;
      if (!configText) add("warn", "No e2e.config found from here", "Run npx e2e init, or run tesna from the folder that has it");
      else if (!/\bcommand\s*:/.test(code(configText))) add("warn", "e2e doesn't start your app (no app.command in e2e.config)", "prove runs the tests in two checkouts. Add app.command so each one starts its own app");
      const ignored = e2eDir ? await git(["check-ignore", "-q", ".e2e/junit.xml"], e2eDir).then(() => true, () => false) : true;
      if (!ignored) add("warn", "git doesn't ignore .e2e/, so check leaves files that stop prove", "Add .e2e/ to .gitignore");
    }
    if (runner === "Playwright") {
      const configText = (await Promise.all(["ts", "mts", "js", "mjs", "cjs"].map((ext) => readText(join(dir, `playwright.config.${ext}`))))).find((t) => t !== null);
      if (configText && !/\bwebServer\s*:/.test(code(configText))) add("warn", "Playwright doesn't start your app (no webServer in playwright.config)", "prove runs the tests in two checkouts. Add webServer so each one starts its own app");
    }
  }

  if (!root) add("fail", "Not inside a git repository", "prove compares two commits: run git init and commit your work");
  else {
    const base = await baseRef().catch(() => undefined);
    if (base) add("ok", `git: base branch ${base}`);
    else add("warn", "No base branch found (origin/main, origin/master, main, master)", "Pass --base <ref> to check and prove");
    const workflow = tesnaWorkflow(root, sub);
    if (!workflow) add("warn", "No GitHub Actions workflow runs tesna prove yet", `${CLI} init --ci${dir === process.cwd() ? "" : `, from ${relative(process.cwd(), dir) || "."}`}`);
    else {
      add("ok", `CI: ${workflow} runs tesna prove`);
      const mode = ciMode((await readText(join(root, workflow))) ?? "");
      ci = { workflow, mode: mode.key ? "key" : mode.idToken ? "keyless" : "none" };
      if (mode.key) {
        add("ok", mode.idToken ? "CI uses a CI key (the TESNA_TOKEN secret), which wins over the GitHub identity token the job could also send" : "CI uses a CI key (the TESNA_TOKEN secret)");
        const secret = await secretIsSet(root);
        if (secret === false) add("warn", "No TESNA_TOKEN among the repository's secrets", keyFix(workspace));
        else if (secret) add("ok", "CI: the TESNA_TOKEN secret is set");
      } else if (mode.idToken) {
        add("ok", "CI is keyless: GitHub vouches for each run, so there is no CI key and no secret");
        if (!mode.binding) add("ok", "The workflow has no binding code, which is right once Tesna has bound the repository on its first run", `If a run is refused as not trusted, run ${CLI} init --ci again: it asks Tesna and puts a new binding code in this file`);
      } else {
        add(
          "warn",
          mode.binding ? "The workflow has a binding code but its job lacks `permissions: id-token: write`, so GitHub gives the run no identity token" : "The workflow sends no TESNA_TOKEN and its job lacks `permissions: id-token: write`, so its upload has no credentials",
          `Add id-token: write to the job's permissions${mode.binding ? "" : `, or give the Tesna step token: \${{ secrets.TESNA_TOKEN }}. To trust the repository: ${CLI} init --ci`}`,
        );
      }
    }
  }

  const agents = (await readText(join(dir, "AGENTS.md"))) ?? "";
  if (/^## Tesna\s*$/m.test(agents)) add("ok", "AGENTS.md tells your agent about Tesna");
  else add("warn", "AGENTS.md has no Tesna section, so your agent doesn't know to use it", `${CLI} init`);
  const settings = root && existsSync(join(root, ".claude", "settings.json")) ? ((await readText(join(root, ".claude", "settings.json"))) ?? "") : "";
  const forms = stopHooks(settings);
  const form = (f: string) => forms.filter((h) => h.form === f);
  if (form("old").length) add("warn", "The Claude Code Stop hook is the old command, which can wait over a minute and print an npm error when npm can't be reached", `${CLI} init --hooks replaces it`);
  if (form("pinned").length) add("warn", "The Claude Code Stop hook names one CLI version, and does nothing when npm's cached package list does not have it", `${CLI} init --hooks replaces it`);
  if (form("custom").length) add("warn", "The Claude Code Stop hook is written by hand in an older form, which can wait on npm", `Replace its command with: ${STOP_HOOK}`);
  if ((form("current").length || form("kept").length) && !form("old").length && !form("pinned").length && !form("custom").length) add("ok", "Claude Code Stop hook is installed");

  return { out, ci };
}

export async function doctor(json: boolean) {
  const { out: all, ci } = await checks();
  const ok = all.every((c) => c.level !== "fail");
  if (json) console.log(JSON.stringify({ ok, ci, checks: all }, null, 2));
  else {
    const glyph = { ok: "✓", warn: "!", fail: "✗" } as const;
    for (const c of all) {
      console.log(`${glyph[c.level]} ${c.text}`);
      if (c.fix) console.log(`    ${c.fix}`);
    }
    const count = (level: Check["level"]) => all.filter((c) => c.level === level).length;
    console.log(`\n${ok ? (count("warn") ? `Ready, with ${count("warn")} thing${count("warn") === 1 ? "" : "s"} worth a look.` : "Everything is set up.") : `${count("fail")} problem${count("fail") === 1 ? "" : "s"} to fix.`}`);
  }
  return ok ? EXIT.ok : EXIT.failed;
}
