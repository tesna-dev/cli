import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { devNull, homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { existsSync, rmSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import pkg from "../package.json" with { type: "json" };
import { check } from "./check.ts";
import { carriesBinding, ciMode, tesnaWorkflow, WORKFLOW, withBinding, workflow, workflowPath } from "./ci.ts";
import { createDemo, DEMO_STORY, DEMO_VERDICTS } from "./demo.ts";
import { doctor } from "./doctor.ts";
import { publish, publishStopped } from "./github.ts";
import { artifactIdentifier, overallProof, renderHtmlReport } from "./html-report.ts";
import { type Case, DEFAULT_TESTS, detectRunner, e2eReport, frameworkOf, git, globToRegex, isOk, judge, labelOf, parseYaml, passes, prHeadSha, proveCommit, runCounts, setYamlKey, settle, storyKeys, summaryMarkdown, TEST_EXAMPLES, withFailures } from "./prove.ts";
import { BINDING_HEADER, clearPending, errorText, fetchSameOrigin, githubToken, INIT_CI, type Keyless, keylessSetup, keyReason, oidcAvailable, refuseInsecure, refusalError, repositoryFromRemote, repositoryOk } from "./keyless.ts";
import { progress, renderReport, useColor } from "./report.ts";
import { configFlags, tamperFlags, workflowFlags } from "./tamper.ts";

export const EXIT = { ok: 0, failed: 1, usage: 2, unreachable: 3 } as const;

const DEFAULT_URL = "https://app.tesna.dev";
const DEMO = "npx @tesna-dev/cli demo";
const configPath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tesna", "config.json");

const HELP = `tesna: agree on the tests first, then prove each one fails before the change and passes after it

See a proof without an account: ${DEMO}

Usage: tesna <command> [options]

Commands:
  demo [--keep]        Prove a small change in a repository made in a temp folder: no account, no network.
                       Shows what proven, guard and proves nothing look like. --keep leaves the folder
  init [--hooks] [--ci] [--repository <owner/name>] [--name <text>]
                       Sign in, pick the project (or create the first one: --name is its name, default the
                       folder name), write tesna.yaml (project and test command) and add a Tesna section
                       to AGENTS.md. With --hooks, also add a Claude Code Stop hook to
                       .claude/settings.json that sends the agent back up to three times while agreed
                       tests don't pass. With --ci,
                       also add a GitHub Actions workflow that runs prove on every pull request: it asks
                       Tesna to trust this repository (a workspace owner or admin approves the link it
                       prints), so the workflow needs no CI key and no secret. It uses a CI key only when
                       Tesna can't offer keyless CI to you, and says why; any other refusal stops with
                       the next step and writes nothing. Without a terminal or with --json it prints the
                       link and stops; run it again after approving. Run it again on a keyless workflow
                       that Tesna now refuses (a binding code works for one day): it asks again and
                       rewrites only the binding code. With --dry-run, list what it would write and
                       write nothing
  doctor               Check the setup here: sign-in, tesna.yaml, the test command, git, CI and the
                       agent files. Says what to fix for each problem
  login [token]        Sign in through your browser (or save an agent token you already have)
  todo                 Stories in To Do, ready to work on
  story <KEY>          A story with its acceptance criteria and test cases
  start <KEY>          Claim a To Do story and move it to In Progress
  link <TEST_KEY> <file>
                       Link an automated test file to its test case, marking it Automated
  draft <file|->       Send a drafted breakdown (JSON, see draft --help) and get its review link
  agree [KEY] [points...]
                       Record that test cases are agreed. Without a key, publish the pending draft (--spec
                       picks one when several are pending). With a key, agree that story's assumed test
                       cases, or only the numbered ones (tesna agree CHE-12 1 3) or those with the test
                       keys you give (tesna agree CHE-12 che-12.shows-the-balance). A person has to ask
                       for it: agents run it only after the person said so in the conversation
  check [KEY...]       Quick check: run the tests changed on this branch (uncommitted ones too) once, here,
                       and say which test cases have a passing test. Exit 0 only when all do. With
                       --hook, it is a Claude Code Stop hook: it reads the hook's JSON on stdin, stays
                       silent unless tests are missing or failing, sends the agent back up to three
                       times per session, and never blocks when Tesna is down.
  prove [KEY...]       Run the linked tests before and after this branch's change. Each must fail
                       before and pass after. Without keys, proves the stories named in the branch
                       and its commits. With a CI key (tsn_), uploads the results and commit-pinned
                       HTML proof artifacts for this commit.

Options:
  --json               Machine-readable output
  --verbose            Show the test runner's own output in prove (the run with your change)
  --html <path>        With prove, write a self-contained HTML proof report to this path
  --project <key>      Project to use (default from tesna.yaml)
  --spec <title|id>    With agree and no key, the pending draft to publish
  --name <text>        With init in a workspace without projects, the name of the first project
  --base <ref>         Branch to compare against in check and prove (default origin/main)
  --env <name>         Environment for uploaded results (default from tesna.yaml, else Web)
  --framework <name>   Test framework for link (default guessed from tesna.yaml's test command)
  --hook               Run check as an agent Stop hook (see check)
  --hooks              With init, add the Stop hook to .claude/settings.json
  --ci                 With init, add .github/workflows/tesna.yml
  --repository <name>  With init --ci, the GitHub repository to trust, owner/name (default: the origin remote)
  --dry-run            With init, list the files it would write and write nothing
  --keep               With demo, keep the temp repository and print where it is
  --help               Show help
  --version            Show the installed version

Environment:
  TESNA_TOKEN          Agent token; overrides the saved one. In CI a CI key (tsn_) wins; without one a
                       GitHub Actions job sends its own identity token (keyless CI)
  TESNA_BINDING        The one-time binding code init --ci wrote to the workflow (keyless CI)
  TESNA_URL            Tesna address (default ${DEFAULT_URL})

Exit codes: 0 ok, 1 failed, 2 wrong usage, 3 Tesna unreachable`;

const DRAFT_HELP = `tesna draft <file|->

Reads a JSON object and sends it to Tesna as a draft for a person to review.
Nothing reaches the board until it is published.

  {
    "project": "TES",
    "title": "Gift cards at checkout",          (new spec; or "spec": "<id or title>")
    "text": "Shoppers can pay with a gift card...",
    "stories": [{
      "title": "Pay part of an order with a gift card",
      "description": "As a shopper, ...\\n\\nAcceptance criteria:\\n- ...",
      "tasks": ["Gift card field on the payment step"],
      "tests": [{ "title": "Gift card covers part of the order", "preconditions": "",
                  "steps": [{ "action": "Enter GC-20", "data": "", "expected": "20.00 applied" }] }],
      "gaps": [{ "question": "What does an expired card show?",
                 "options": [{ "answer": "The date it expired", "rule": "An expired card shows the date it expired" }] }]
    }]
  }`;

export class CliError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

type Config = { token?: string; url?: string };

async function readConfig(): Promise<Config> {
  try {
    return JSON.parse(await readFile(configPath(), "utf8"));
  } catch {
    return {};
  }
}

async function saveConfig(config: Config) {
  await mkdir(dirname(configPath()), { recursive: true });
  await writeFile(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(configPath(), 0o600);
}

export async function settings() {
  const config = await readConfig();
  return {
    token: process.env.TESNA_TOKEN || config.token,
    url: (process.env.TESNA_URL || config.url || DEFAULT_URL).replace(/\/+$/, ""),
  };
}

export async function request(path: string, init: RequestInit = {}, options: { keyless?: boolean } = {}) {
  const { token, url } = await settings();
  const keyless = Boolean(options.keyless) && !token && oidcAvailable();
  if (!token && !keyless) {
    const inJob = process.env.GITHUB_ACTIONS === "true" || oidcAvailable();
    throw new CliError(
      !inJob
        ? `Not signed in. Run \`tesna init\`, or set TESNA_TOKEN.\nTo see a proof without an account: ${DEMO}`
        : options.keyless
          ? `This job has no credentials for Tesna. Add \`permissions: id-token: write\` to the job and run \`${INIT_CI}\` to trust this repository, or set the TESNA_TOKEN secret. Pull requests from forks get no GitHub identity token, so Tesna prove can't run on them.`
          : "Agent commands need a Tesna sign-in (`tesna login`) or an agent token in TESNA_TOKEN. A GitHub Actions job's identity token only works for `tesna prove`.",
      EXIT.usage,
    );
  }
  if (keyless) refuseInsecure(url);
  const bearer = token ?? (await githubToken(url));
  const binding = keyless ? process.env.TESNA_BINDING?.trim() : undefined;
  let res: Response;
  try {
    res = await (keyless ? fetchSameOrigin : fetch)(`${url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", ...(binding && { [BINDING_HEADER]: binding }), ...init.headers },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError(`Can't reach Tesna at ${url}. Keep working; try again later.`, EXIT.unreachable);
  }
  if (keyless && [401, 403, 429, 503].includes(res.status)) {
    const refused = refusalError(res.status, (await res.clone().json().catch(() => ({}))) as { error?: unknown; code?: unknown });
    if (refused) throw refused;
  }
  if (res.status === 401) {
    throw new CliError(
      process.env.TESNA_TOKEN
        ? "Tesna rejected the TESNA_TOKEN key: it's invalid, revoked or from another Tesna. Create a new one in Settings > API keys (CI) or Settings > Agents."
        : "Your saved sign-in was revoked. Run `tesna login` again.",
      EXIT.usage,
    );
  }
  if (res.status >= 500) throw new CliError(`Tesna answered ${res.status}. Keep working; try again later.`, EXIT.unreachable);
  return res;
}

export function failureText(body: { error?: unknown }, status: number) {
  const e = body.error;
  if (typeof e === "string" && e) return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  return String(status);
}

export async function callTool(name: string, args: Record<string, unknown>) {
  const res = await request("/api/v1/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  let body: { error?: { message: string } | string; result?: { isError?: boolean; content: { type: string; text?: string }[] } };
  try {
    body = await res.json();
  } catch {
    throw new CliError(`Tesna answered ${res.status} with something that isn't JSON. Is TESNA_URL right?`, EXIT.failed);
  }
  if (body.error) throw new CliError(typeof body.error === "string" ? body.error : body.error.message, EXIT.failed);
  if (!res.ok) throw new CliError(`Tesna answered ${res.status}`, EXIT.failed);
  const text = body.result?.content.find((c) => c.type === "text")?.text ?? "";
  if (body.result?.isError) throw new CliError(text || `${name} failed`, EXIT.failed);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { message: text };
  }
}

export type Workspace = { name: string; slug: string; url: string; role?: string };

export async function listProjects(keyless = false) {
  const res = await request("/api/v1/projects", {}, { keyless });
  if (!res.ok) throw new CliError(`Couldn't list projects (${res.status})`, EXIT.failed);
  return (await res.json()) as { projects: { key: string; name: string; agree_in_chat?: boolean }[]; workspace?: Workspace };
}

export const STORE_SECRET = "Store it as a repository secret:  gh secret set TESNA_TOKEN";

export function ciKeyLink(workspace: Workspace | undefined) {
  if (!workspace?.url) return undefined;
  return `${workspace.url.replace(/\/+$/, "")}/settings/api-keys?new=ci&name=${encodeURIComponent(repoName())}`;
}

function notSupported(e: unknown, tool: string) {
  return e instanceof CliError && e.message.trim() === `Unknown tool: ${tool}`;
}

export const AGENTS_SECTION = `## Tesna

Stories and their approved test cases live in Tesna. Use the \`tesna\` CLI (\`npx @tesna-dev/cli --help\`, or \`tesna\` after \`npm install -g @tesna-dev/cli\`):

- When I describe a new feature or hand you a ticket, draft stories, test cases and open questions with \`npx @tesna-dev/cli draft\` (see \`npx @tesna-dev/cli draft --help\`) and give me the review link before writing code. Once I publish the draft, its stories are in To Do: list them with \`npx @tesna-dev/cli todo\`.
- When I agree test cases in this chat, record it with \`npx @tesna-dev/cli agree\` (a draft) or \`npx @tesna-dev/cli agree <KEY> [points]\` (a story). Only run it after I said so in this conversation, and tell me what you recorded. If it is refused, tell me what it says.
- Before coding a story, claim it with \`npx @tesna-dev/cli start <KEY>\` and read it with \`npx @tesna-dev/cli story <KEY> --json\`. Build until its test cases pass.
- While you work, run \`npx @tesna-dev/cli check\`: it runs the tests you changed and lists the test cases that still have no passing test. Don't call the work done before it passes.
- Write an automated test for each test case and put its test key in the test's name, e.g. \`test("tes-12.shows-the-balance shows the balance", ...)\`. Then link the file with \`npx @tesna-dev/cli link <TEST_KEY> <file>\`.
- Before opening a pull request, commit and run \`npx @tesna-dev/cli prove <KEY>\`. Keep going until every test case is proven: it must fail without your change and pass with it.
- Never change, delete, skip or weaken a test to get green; propose the change in Tesna instead. A test that passes even without your change proves nothing, unless I marked its test case as a guard.
`;

export function withAgentsSection(existing: string) {
  if (/^## Tesna\s*$/m.test(existing)) return existing;
  return existing.trim() ? `${existing.trimEnd()}\n\n${AGENTS_SECTION}` : AGENTS_SECTION;
}

export const STOP_HOOK = 'npx -y --prefer-offline --no-audit --fetch-retries=0 --fetch-timeout=5000 "@tesna-dev/cli@>=0.5.0" check --hook 2>/dev/null || true';

export const OLD_STOP_HOOK = 'npx -y "@tesna-dev/cli@>=0.5.0" check --hook';
const PINNED_STOP_HOOK = /^npx -y --prefer-offline --fetch-retries=0 --fetch-timeout=5000 @tesna-dev\/cli@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? check --hook 2>\/dev\/null \|\| true$/;

export type HookForm = "current" | "old" | "pinned" | "kept" | "custom";

export function hookForm(command: string): HookForm | undefined {
  if (command === STOP_HOOK) return "current";
  if (command === OLD_STOP_HOOK) return "old";
  if (PINNED_STOP_HOOK.test(command)) return "pinned";
  if (command.includes(STOP_HOOK)) return "kept";
  if (!/check --hook/.test(command) || !/@tesna-dev\/cli|\btesna\b/.test(command)) return undefined;
  return /\bnpx\b/.test(command) && command.includes("@tesna-dev/cli") ? "custom" : "kept";
}

type Hook = { type?: string; command?: string; timeout?: number };
type Settings = { hooks?: { Stop?: { hooks?: Hook[] }[] } };

export function stopHooks(text: string) {
  try {
    const stop = (JSON.parse(text) as Settings).hooks?.Stop;
    return (Array.isArray(stop) ? stop : []).flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : [])).flatMap((h) => {
      const form = typeof h?.command === "string" ? hookForm(h.command) : undefined;
      return form ? [{ form, command: h.command as string }] : [];
    });
  } catch {
    return [];
  }
}

export function withStopHook(existing: string) {
  const unusable = () => new CliError(".claude/settings.json doesn't have the shape Claude Code expects, so --hooks left it alone. Fix it, or add the Stop hook yourself (see the README).", EXIT.usage);
  let settings: Settings = {};
  if (existing.trim()) {
    try {
      settings = JSON.parse(existing);
    } catch {
      throw unusable();
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw unusable();
  }
  const hooks = (settings.hooks ??= {});
  if (typeof hooks !== "object" || Array.isArray(hooks) || (hooks.Stop !== undefined && !Array.isArray(hooks.Stop))) throw unusable();
  const stop = (hooks.Stop ??= []);
  let found = false;
  let kept = false;
  let added = false;
  let removed = 0;
  const replaced: ("old" | "pinned")[] = [];
  const custom: string[] = [];
  const groups = stop.filter((group) => {
    if (!Array.isArray(group?.hooks)) return true;
    const before = group.hooks.length;
    group.hooks = group.hooks.filter((h) => {
      const form = typeof h?.command === "string" ? hookForm(h.command) : undefined;
      if (form === "custom") custom.push(h.command as string);
      if (form === "kept") kept = true;
      if (form !== "current" && form !== "old" && form !== "pinned") return true;
      if (found) {
        removed++;
        return false;
      }
      found = true;
      if (form !== "current") {
        h.command = STOP_HOOK;
        replaced.push(form);
      }
      return true;
    });
    return group.hooks.length > 0 || before === 0;
  });
  if (!found && !kept && !custom.length) {
    groups.push({ hooks: [{ type: "command", command: STOP_HOOK, timeout: 300 }] });
    added = true;
  }
  hooks.Stop = groups;
  const changed = added || replaced.length > 0 || removed > 0;
  const indent = existing.match(/^([ \t]+)\S/m)?.[1].slice(0, 10) ?? 2;
  const text = changed ? `${JSON.stringify(settings, null, indent)}${existing.trim() && !existing.endsWith("\n") ? "" : "\n"}` : null;
  return { text, added, replaced, removed, custom, kept: found || kept };
}

export async function readText(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function ask(question: string) {
  if (!process.stdin.isTTY) throw new CliError(`${question.trim()} Run it in a terminal, or pass it as an option.`, EXIT.usage);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function openBrowser(url: string) {
  if (process.env.CI) return;
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {}
}

async function browserLogin() {
  const { url } = await settings();
  const post = async (path: string, body: unknown) => {
    try {
      return await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new CliError(`Can't reach Tesna at ${url}. Try again later.`, EXIT.unreachable);
    }
  };
  const started = await post("/api/v1/cli/login", { client: `${hostname().replace(/\.local$/, "")} · tesna CLI` });
  if (!started.ok) throw new CliError(`Tesna couldn't start a sign-in (${started.status}).`, EXIT.failed);
  const s = (await started.json()) as { device_code: string; user_code: string; verification_url: string; interval: number; expires_in: number };
  process.stderr.write(`\nSign in to Tesna in your browser:\n  ${s.verification_url}\n\nEnter this code there:  ${s.user_code}\nthen pick the workspace and approve. Waiting…\n`);
  openBrowser(s.verification_url);
  const deadline = Date.now() + s.expires_in * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, Math.max(1, s.interval) * 1000));
    const res = await post("/api/v1/cli/login/token", { device_code: s.device_code });
    if (res.status === 202) continue;
    const body = (await res.json().catch(() => ({}))) as { token?: string; workspace?: { name: string }; error?: string };
    if (res.ok && body.token) {
      process.stderr.write(`Signed in to ${body.workspace?.name ?? "Tesna"}.\n`);
      return body.token;
    }
    throw new CliError(typeof body.error === "string" && body.error ? body.error : `Sign-in failed (${res.status}).`, EXIT.failed);
  }
  throw new CliError("The sign-in link expired. Run the command again.", EXIT.failed);
}

async function login(token: string | undefined) {
  const { url } = await settings();
  const value = token || (await browserLogin());
  if (!value.startsWith("tsp_")) throw new CliError("That isn't an agent token. They start with tsp_.", EXIT.usage);
  await saveConfig({ ...(await readConfig()), token: value, ...(process.env.TESNA_URL && { url }) });
  process.env.TESNA_TOKEN = value;
  await listProjects();
  return { saved: configPath() };
}

async function findRunner() {
  try {
    return detectRunner(JSON.parse((await readText("package.json")) ?? "null"));
  } catch {
    return undefined;
  }
}

async function init(project: string | undefined, json: boolean, opts: { hooks: boolean; ci: boolean; dryRun: boolean; name?: string; repository?: string }) {
  if (!(await settings()).token) await login(undefined);
  const here = await readText("tesna.yaml");
  const above = here === null ? await findConfig() : undefined;
  if (above?.config.project && !project) {
    throw new CliError(`tesna.yaml is in ${relative(process.cwd(), above.dir) || "."}. Run init there, or pass --project to set up another project in this folder.`, EXIT.usage);
  }
  const existing = here ?? "";
  const config = parseYaml(existing);
  const wanted = project ?? config.project;
  const root = gitRoot();
  if (opts.ci && !root) throw new CliError("--ci needs a git repository: the workflow goes in .github/workflows at its root.", EXIT.usage);
  if (opts.repository !== undefined && !repositoryOk(opts.repository)) throw new CliError("--repository must be the full name of a GitHub repository, like acme/shop.", EXIT.usage);
  const hookPath = join(root ?? process.cwd(), ".claude", "settings.json");
  const hookBefore = (await readText(hookPath)) ?? "";
  const hookChange = opts.hooks ? withStopHook(hookBefore) : undefined;
  const { projects, workspace } = await listProjects();
  let created: string | undefined;
  let picked: { key: string; name: string; agree_in_chat?: boolean } | undefined;
  if (!projects.length) {
    if (wanted) throw new CliError(`This workspace${workspace?.name ? ` (${workspace.name})` : ""} doesn't have the project ${wanted}: it has no projects. You are probably signed in to another workspace. Run \`tesna login\` to switch, or remove the project line from tesna.yaml to create a new project here.`, EXIT.usage);
    picked = await firstProject(opts.name, json, opts.dryRun);
    created = picked.name;
  } else {
    picked = wanted ? projects.find((p) => p.key.toLowerCase() === wanted.toLowerCase() || p.name === wanted) : undefined;
    if (project && !picked) throw new CliError(`No project ${project}. Projects: ${projects.map((p) => p.key).join(", ")}`, EXIT.usage);
    if (!picked && projects.length === 1) picked = projects[0];
  }
  if (!picked) {
    if (json || !process.stdin.isTTY) throw new CliError(`Pass --project. Projects: ${projects.map((p) => p.key).join(", ")}`, EXIT.usage);
    projects.forEach((p, i) => console.log(`  ${i + 1}. ${p.name} (${p.key})`));
    picked = projects[Number(await ask("Project number: ")) - 1];
    if (!picked) throw new CliError("No such project.", EXIT.usage);
  }
  const runner = config.test ? undefined : await findRunner();
  const test = config.test ?? runner?.test ?? null;
  const writes: { path: string; text: string }[] = [];
  const put = async (path: string, text: string) => {
    if ((await readText(path)) !== text) writes.push({ path, text });
  };
  const yaml = setYamlKey(existing, "project", picked.key);
  await put("tesna.yaml", runner ? `${yaml.trimEnd()}\ntest: ${runner.test}\n` : yaml);
  for (const f of ["AGENTS.md", ...((await readText("CLAUDE.md")) !== null ? ["CLAUDE.md"] : [])]) await put(f, withAgentsSection((await readText(f)) ?? ""));
  const ignored = runner?.ignore ? await ignoreLine(runner.ignore) : undefined;
  if (ignored) writes.push(ignored);
  let hookFile: { file: string; added: boolean; created: boolean; replaced: ("old" | "pinned")[]; removed: number; custom: string[]; kept: boolean } | undefined;
  if (hookChange) {
    if (hookChange.text !== null) writes.push({ path: hookPath, text: hookChange.text });
    hookFile = { file: shown(hookPath), added: hookChange.text !== null, created: hookChange.added, replaced: hookChange.replaced, removed: hookChange.removed, custom: hookChange.custom, kept: hookChange.kept };
  }
  const sub = packagePath(process.cwd(), root);
  const existingWorkflow = root ? tesnaWorkflow(root, sub) : undefined;
  const existingText = root && existingWorkflow ? ((await readText(join(root, existingWorkflow))) ?? "") : "";
  const existingMode = existingWorkflow ? ciMode(existingText) : undefined;
  const renewable = Boolean(existingMode?.idToken && !existingMode.key);
  let ci: CiResult | undefined;
  let keyless: Keyless | undefined;
  let updated = false;
  if (opts.ci && root) {
    const path = existingWorkflow ? undefined : workflowPath(root, sub);
    if ((path || renewable) && !opts.dryRun) {
      if (renewable && withBinding(existingText, "placeholder") === undefined) {
        keyless = { mode: "blocked", message: `${existingWorkflow} holds its binding code, or the step that takes it, where init can't safely rewrite it, so it asked Tesna for nothing and changed nothing. Delete the file and run \`${INIT_CI}\` to write a new one.` };
      } else {
        keyless = await keylessSetup({
          url: (await settings()).url,
          project: picked.key,
          repository: opts.repository?.trim() ?? repositoryFromRemote(gitOut(["remote", "get-url", "origin"])),
          admin: workspace?.role === undefined ? undefined : workspace.role === "owner" || workspace.role === "admin",
          interactive: !json && Boolean(process.stdin.isTTY) && !process.env.CI,
          remote: !opts.repository,
          workflow: renewable ? existingWorkflow : undefined,
          carriesBinding: renewable ? carriesBinding(existingText) : undefined,
          say: (text) => process.stderr.write(text),
          open: openBrowser,
        });
      }
    }
    const unfinished = keyless?.mode === "waiting" || keyless?.mode === "blocked";
    if (path && !unfinished) writes.push({ path: join(root, path), text: workflow(root, sub, test ?? "", keyless?.mode === "keyless" ? { binding: keyless.binding } : undefined) });
    if (renewable && existingWorkflow && keyless?.mode === "keyless" && keyless.binding) {
      const text = withBinding(existingText, keyless.binding);
      if (text !== undefined && text !== existingText) {
        writes.push({ path: join(root, existingWorkflow), text });
        updated = true;
      }
    }
    ci = {
      file: existingWorkflow ?? path ?? WORKFLOW,
      added: Boolean(path) && !unfinished,
      inTheWay: !existingWorkflow && !path,
      existing: existingWorkflow ? true : undefined,
      kept: existingMode?.key ? "key" : undefined,
      updated: updated || undefined,
      unused: keyless?.mode === "keyless" && keyless.unused ? true : undefined,
      ...(keyless && {
        mode: keyless.mode,
        repository: keyless.repository,
        project: keyless.mode === "keyless" || keyless.mode === "waiting" ? keyless.project : undefined,
        binding: keyless.mode === "keyless" ? (keyless.binding ? "written" : "not needed") : undefined,
        reason: keyless.mode === "key" ? keyReason(keyless.why) : undefined,
        approval_url: keyless.mode === "waiting" && !keyless.timedOut ? keyless.approvalUrl : undefined,
        timed_out: keyless.mode === "waiting" ? keyless.timedOut : undefined,
        message: keyless.mode === "blocked" ? keyless.message : undefined,
        next: unfinished ? `${INIT_CI}${opts.repository ? ` --repository ${opts.repository}` : ""}` : undefined,
      }),
    };
  }
  if (!opts.dryRun) {
    const written: string[] = [];
    for (const w of writes) {
      try {
        await mkdir(dirname(resolve(w.path)), { recursive: true });
        await writeFile(w.path, w.text);
      } catch (e) {
        const reason = e instanceof Error ? e.message.split(", ")[0] : String(e);
        const fix = w.path === hookPath ? `Make it writable and run \`tesna init --hooks\` again, or set the Stop hook's command to: ${STOP_HOOK}` : "Make it writable and run `tesna init` again.";
        throw new CliError(`Couldn't write ${shown(w.path)} (${reason}). ${written.length ? `Already written: ${written.join(", ")}. ` : ""}${fix}`, EXIT.usage);
      }
      written.push(shown(w.path));
    }
    if (process.env.TESNA_URL) await saveConfig({ ...(await readConfig()), url: (await settings()).url });
    if (keyless?.mode === "keyless" && (ci?.added || keyless.binding)) await clearPending();
  }
  const names = writes.map((w) => shown(w.path));
  return {
    project: picked.key || null,
    created,
    wrote: opts.dryRun ? [] : names,
    would: opts.dryRun ? names : undefined,
    hooks: hookFile,
    ci,
    ciHint: !opts.ci && Boolean(root) && !existingWorkflow,
    url: (await settings()).url,
    keyLink: ciKeyLink(workspace),
    name: picked.name,
    agree_in_chat: picked.agree_in_chat,
    agentsLink: workspace?.url && `${workspace.url.replace(/\/+$/, "")}/settings/agents`,
    admin: workspace?.role === undefined ? undefined : workspace.role === "owner" || workspace.role === "admin",
    test,
    runner: runner?.name,
    needs: runner?.needs,
  };
}

type CiResult = {
  file: string;
  added: boolean;
  inTheWay?: boolean;
  existing?: boolean;
  kept?: "key";
  updated?: boolean;
  unused?: boolean;
  mode?: Keyless["mode"];
  repository?: string;
  project?: string;
  binding?: "written" | "not needed";
  reason?: string;
  approval_url?: string;
  timed_out?: boolean;
  message?: string;
  next?: string;
};

async function firstProject(name: string | undefined, json: boolean, dryRun: boolean) {
  const folder = repoName();
  const asked = name ?? (!json && process.stdin.isTTY ? await ask(`Name for your first project [${folder}]: `) : "");
  const chosen = asked.trim() || folder;
  if (dryRun) return { key: "", name: chosen };
  let res: Record<string, unknown>;
  try {
    res = await callTool("create_project", { name: chosen });
  } catch (e) {
    if (!(e instanceof CliError) || e.code !== EXIT.failed) throw e;
    const reason = notSupported(e, "create_project") ? "This Tesna can't create projects from the CLI yet." : e.message;
    throw new CliError(`${reason}\nThis workspace has no projects yet. Create one at ${(await settings()).url}, then run \`tesna init\` again.`, EXIT.failed);
  }
  if (typeof res.key !== "string") throw new CliError("Tesna created the project but didn't say its key. Run `tesna init` again to pick it up: don't create another.", EXIT.failed);
  return { key: res.key, name: String(res.name ?? chosen), agree_in_chat: typeof res.agree_in_chat === "boolean" ? res.agree_in_chat : undefined };
}

const shown = (path: string) => relative(process.cwd(), resolve(path)).split(sep).join("/");

async function ignoreLine(folder: string) {
  const report = e2eReport(process.cwd());
  const dir = report ? dirname(dirname(report)) : process.cwd();
  try {
    await git(["check-ignore", "-q", join(folder, "junit.xml")], dir);
    return undefined;
  } catch (e) {
    if ((e as { code?: number }).code !== 1) return undefined;
  }
  const path = join(dir, ".gitignore");
  const text = (await readText(path)) ?? "";
  return { path, text: `${text}${text && !text.endsWith("\n") ? "\n" : ""}${folder}\n` };
}

function printInit(res: Awaited<ReturnType<typeof init>>) {
  const names = res.would ?? res.wrote;
  const verb = res.would ? "Would write" : "Wrote";
  if (res.created) console.log(res.would ? `Would create the project "${res.created}". Nothing was created (--dry-run).` : `Created the project ${res.created} (${res.project}).`);
  const unfinished = res.ci?.mode === "waiting" || res.ci?.mode === "blocked";
  console.log(`${res.project ? `Project ${res.project}. ` : ""}${names.length ? `${verb} ${names.join(", ")}.` : unfinished ? "Nothing written yet." : "Nothing to write: everything is already set up."}${res.would ? " Nothing was written (--dry-run)." : ""}`);
  if (res.hooks) {
    const h = res.hooks;
    const duplicates = `${h.removed} duplicate Tesna Stop hook${h.removed === 1 ? "" : "s"}`;
    const message = h.created
      ? `${res.would ? "Would add" : "Added"} a Stop hook to ${h.file}: before Claude Code stops, it is sent back up to three times if a test case of a story on this branch has no passing test. The pull request check is the gate.`
      : h.replaced.length
        ? `${res.would ? "Would update" : "Updated"} the Tesna Stop hook in ${h.file}.${h.replaced.includes("old") ? " It no longer waits on npm when npm refuses connections, or once the CLI is cached." : ""}${h.replaced.includes("pinned") ? " It no longer names one CLI version, which could leave it doing nothing." : ""}${h.removed ? ` ${res.would ? "Would remove" : "Removed"} ${duplicates}.` : ""}`
        : h.removed
          ? `${res.would ? "Would remove" : "Removed"} ${duplicates} from ${h.file}; one is left.`
          : h.kept
            ? `${h.file} already has the Tesna Stop hook.`
            : "";
    if (message) console.log(`\n${message}`);
    if (h.custom.length) {
      console.log(
        `\n${h.file} has a Tesna Stop hook that is written by hand and in an older form, so init left it alone:\n${h.custom.map((c) => `  ${c}`).join("\n")}\nIt can wait on npm. ${h.kept ? "The file also has another Tesna Stop hook, so delete this one." : `Replace its command with:\n  ${STOP_HOOK}`}`,
      );
    }
  }
  if (res.ci) printCi(res.ci, res);
  if (res.runner) console.log(`\nFound ${res.runner}. tesna prove will run:\n  ${res.test}\nChange the test line in tesna.yaml if your tests run another way.`);
  if (res.needs) console.log(`${res.runner} needs ${res.needs} to write its report: npm install -D ${res.needs}`);
  if (!res.test) console.log(`\nNo test runner found. Before tesna prove, add your test command to tesna.yaml, e.g.\n${TEST_EXAMPLES}`);
  if (res.agree_in_chat !== undefined && res.admin !== undefined && !res.would) {
    console.log(
      !res.admin
        ? "\nOnly a workspace owner or admin can agree test cases, in Tesna or from the agent's chat. Your agent can still draft them."
        : res.agree_in_chat
          ? `\nAgreeing from your agent's chat is on for ${res.name}: when you say you agree, your agent records it with tesna agree, in your name.${res.agentsLink ? `\n  Turn it off: ${res.agentsLink}` : ""}`
          : `\nAgreeing from your agent's chat is off for ${res.name}: you approve drafts in Tesna, and tesna agree is refused.${res.agentsLink ? `\n  To let your agent record your agreement, turn it on: ${res.agentsLink}` : ""}`,
    );
  }
  if (res.ciHint) console.log("\nTo prove every pull request in CI, run `tesna init --ci`. Check the setup any time with `tesna doctor`.");
  console.log(
    "\nNext: tell your coding agent what to build. It drafts the stories and test cases in Tesna and gives you a link to approve them.\n" +
      "See what's ready to build with `tesna todo`.",
  );
}

function printCi(ci: CiResult, res: { would?: string[]; keyLink?: string; url: string }) {
  const would = Boolean(res.would);
  const keyText = res.keyLink
    ? `  Create the CI key: ${res.keyLink}\n  ${STORE_SECRET}`
    : `  1. Create one in Tesna under Settings > API keys (${res.url})\n  2. ${STORE_SECRET}`;
  if (!ci.added && ci.inTheWay) {
    console.log(`\n${ci.file} is already there and doesn't run tesna prove for this folder, so init left it alone. Add the action to it yourself (see the README).`);
  } else if (ci.mode === "waiting") {
    const verb = ci.existing ? "update" : "write";
    console.log(
      ci.timed_out
        ? `\nNot finished: nobody approved the request in time, and its link has expired. Run this again for a new link, then approve that one:\n  ${ci.next}`
        : `\nNot finished: Tesna is waiting for a workspace owner or admin to approve it. Approving lets GitHub Actions runs in ${ci.repository} send proof to project ${ci.project} with no CI key.\n  Approve: ${ci.approval_url}\nThen run this again to ${verb} ${ci.file}:\n  ${ci.next}`,
    );
  } else if (ci.mode === "blocked") {
    console.log(`\nNot finished: ${ci.message}`);
  } else if (ci.mode === "left") {
    console.log(`\n${ci.file} already runs tesna prove, so init left it as it is. When a run is refused, a workspace owner or admin renews the binding code with \`${INIT_CI}\`.`);
  } else if (ci.kept === "key") {
    console.log(`\n${ci.file} already runs tesna prove with a CI key, so init left it alone. To switch to keyless CI, delete ${ci.file} and run \`${INIT_CI}\` again.`);
  } else if (ci.updated) {
    console.log(
      `\nUpdated ${ci.file}: just the binding code changed. Commit it as it is, push, and open or update a pull request. The code works for one day: if no run uses it by then, run \`${INIT_CI}\` again.`,
    );
  } else if (ci.mode === "keyless" && ci.existing && ci.unused) {
    console.log(
      `\n${ci.file} already runs tesna prove. Tesna has an approval for ${ci.repository} that no run has used yet, and the binding code in the workflow works for one day after it was issued, so nothing changed. Commit and push the workflow. If no run uses the code in time, run \`${INIT_CI}\` again.`,
    );
  } else if (ci.mode === "keyless" && ci.existing) {
    console.log(
      `\n${ci.file} already runs tesna prove, and Tesna already trusts ${ci.repository} for project ${ci.project}, so nothing changed. If runs are still refused as not trusted or as changed owner (the repository was deleted and re-created, or moved to another owner), a workspace owner or admin revokes its entry in Settings > API keys, then run \`${INIT_CI}\` again.`,
    );
  } else if (!ci.added) {
    console.log(`\n${ci.file} already runs tesna prove.`);
  } else if (ci.mode === "keyless") {
    console.log(
      `\nAdded ${ci.file}: it runs tesna prove on every pull request.\nTrusted ${ci.repository} to send proof to project ${ci.project}. No key or secret needed: GitHub vouches for each run.` +
        (ci.binding === "written" ? `\nThe workflow holds a one-time binding code that ties it to ${ci.repository} on its first run. Commit the file as it is.` : "") +
        "\nPull requests from forks get no GitHub identity token, so Tesna prove can't run on them.\nNext: commit the workflow, push a branch and open a pull request.",
    );
  } else if (would) {
    console.log(`\nWould add ${ci.file}: it runs tesna prove on every pull request. Without --dry-run, init first asks Tesna to trust this repository, so no CI key is needed when that works.`);
  } else {
    console.log(`\n${ci.reason ? `${ci.reason}\n` : ""}Added ${ci.file}: it runs tesna prove on every pull request. It needs a CI key:\n${keyText}`);
  }
}

function gitOut(args: string[]) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function repoName() {
  const fromRemote = gitOut(["remote", "get-url", "origin"]).replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:\\]/).pop();
  if (fromRemote) return fromRemote;
  const common = gitOut(["rev-parse", "--git-common-dir"]);
  return basename(common ? dirname(resolve(common)) : process.cwd());
}

export function gitRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const packagePath = (dir: string, root = gitRoot()) => (root ? relative(root, dir).split(sep).join("/") : "");

export async function findConfig() {
  const root = gitRoot();
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const text = await readText(join(dir, "tesna.yaml"));
    if (text !== null) return { config: parseYaml(text), dir, sub: packagePath(dir, root) };
    if (dir === root || dirname(dir) === dir) return { config: parseYaml(""), dir: process.cwd(), sub: "" };
  }
}

async function projectFromYaml() {
  return (await findConfig()).config.project;
}

type TestCase = { title: string; test_key?: string | null; agreed?: { by: string | null; via: string; at: string } | null; assumed?: boolean; preconditions?: string; steps?: { action: string; test_data?: string; expected: string }[] };

function agreement(t: TestCase) {
  if (t.agreed) return `Agreed${t.agreed.by ? ` by ${t.agreed.by}` : ""} ${t.agreed.via === "chat" ? "in the agent's chat" : "in Tesna"} on ${String(t.agreed.at).slice(0, 10)}`;
  if (t.assumed) return "Assumed: nobody has agreed it yet";
}

function printStory(story: Record<string, unknown>, cases: Record<string, unknown>) {
  const s = (story.story ?? story) as Record<string, unknown>;
  console.log(`${s.key ?? ""} ${s.title ?? ""}`.trim());
  if (s.status) console.log(`Status: ${s.status}`);
  if (s.description) console.log(`\n${s.description}`);
  const tests = (cases.test_cases ?? cases.tests ?? []) as TestCase[];
  console.log(`\nTest cases (${tests.length})`);
  tests.forEach((t, i) => {
    console.log(`\n${i + 1}. ${t.title}`);
    const agreed = agreement(t);
    if (agreed) console.log(`   ${agreed}`);
    if (t.test_key) console.log(`   Test key: ${t.test_key}`);
    if (t.preconditions) console.log(`   Preconditions: ${t.preconditions}`);
    (t.steps ?? []).forEach((step, n) =>
      console.log(`   ${n + 1}) ${step.action}${step.test_data ? ` [${step.test_data}]` : ""} -> ${step.expected}`),
    );
  });
}

async function testKeys(story: string, items: string[]) {
  const isPoint = (item: string) => /^\d+$/.test(item);
  if (!items.some(isPoint)) return items;
  const cases = (await callTool("get_story_test_cases", { story_key: story })) as { test_cases?: TestCase[]; tests?: TestCase[] };
  const tests = cases.test_cases ?? cases.tests ?? [];
  return items.map((item) => {
    if (!isPoint(item)) return item;
    const point = Number(item);
    const keyed = tests.find((t) => t.test_key === item);
    if (keyed && tests[point - 1] && tests[point - 1] !== keyed) {
      throw new CliError(`${item} could mean test case ${point} or the test case whose test key is ${item}. Use the test key of the one you mean, or change the test key ${item} in Tesna.`, EXIT.usage);
    }
    if (keyed) return item;
    if (point < 1 || point > tests.length) {
      throw new CliError(`Test case ${item} doesn't exist: ${story} has ${tests.length ? `test cases 1 to ${tests.length}` : "no test cases"}. \`tesna story ${story}\` lists them.`, EXIT.usage);
    }
    const key = tests[point - 1].test_key;
    if (!key) throw new CliError(`Test case ${point} of ${story} has no test key. Run \`tesna story ${story}\` first, then use the test key it shows.`, EXIT.failed);
    return key;
  });
}

async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

export async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      verbose: { type: "boolean" },
      help: { type: "boolean" },
      project: { type: "string" },
      base: { type: "string" },
      hook: { type: "boolean" },
      hooks: { type: "boolean" },
      ci: { type: "boolean" },
      "dry-run": { type: "boolean" },
      repository: { type: "string" },
      keep: { type: "boolean" },
      name: { type: "string" },
      spec: { type: "string" },
      env: { type: "string" },
      html: { type: "string" },
      framework: { type: "string" },
      version: { type: "boolean" },
    },
  });
  const [command, arg] = positionals;
  const json = Boolean(values.json);
  const out = (data: unknown, text: () => void) => (json ? console.log(JSON.stringify(data, null, 2)) : text());

  if (values.version) {
    console.log(pkg.version);
    return EXIT.ok;
  }
  if (!command || command === "help" || (values.help && command !== "draft")) {
    console.log(HELP);
    return command || values.help ? EXIT.ok : EXIT.usage;
  }

  if ((values.ci || values["dry-run"] || values.repository !== undefined) && command !== "init") throw new CliError("--ci, --repository and --dry-run only work with init.", EXIT.usage);
  if (values.repository !== undefined && !values.ci) throw new CliError("--repository only works with init --ci.", EXIT.usage);
  if (values.html && command !== "prove") throw new CliError("--html only works with prove.", EXIT.usage);

  switch (command) {
    case "login": {
      const res = await login(arg);
      out(res, () => console.log(`Signed in. Token saved to ${res.saved}.`));
      return EXIT.ok;
    }
    case "init": {
      const dryRun = Boolean(values["dry-run"]);
      const res = await init(values.project, json, { hooks: Boolean(values.hooks), ci: Boolean(values.ci), dryRun, name: values.name, repository: values.repository });
      out(res, () => printInit(res));
      return res.ci?.mode === "waiting" || res.ci?.mode === "blocked" ? EXIT.failed : EXIT.ok;
    }
    case "doctor":
      return doctor(json);
    case "todo": {
      const project = values.project ?? (await projectFromYaml());
      const res = await callTool("list_todo_stories", project ? { project } : {});
      out(res, () => {
        const stories = (res.stories ?? []) as { key: string; title: string; priority?: string }[];
        if (!stories.length) console.log("Nothing in To Do.");
        stories.forEach((s) => console.log(`${s.key}  ${s.title}${s.priority && s.priority !== "none" ? `  (${s.priority})` : ""}`));
      });
      return EXIT.ok;
    }
    case "story": {
      if (!arg) throw new CliError("Usage: tesna story <KEY>", EXIT.usage);
      const [story, cases] = await Promise.all([
        callTool("get_story_context", { story_key: arg }),
        callTool("get_story_test_cases", { story_key: arg }),
      ]);
      out({ ...story, ...cases }, () => printStory(story, cases));
      return EXIT.ok;
    }
    case "start": {
      if (!arg) throw new CliError("Usage: tesna start <KEY>", EXIT.usage);
      const res = await callTool("start_story", { story_key: arg });
      out(res, () => console.log(String(res.message ?? `Started ${arg}.`)));
      return EXIT.ok;
    }
    case "link": {
      const file = positionals[2];
      if (!arg || !file) throw new CliError("Usage: tesna link <TEST_KEY> <file> [--framework <name>]", EXIT.usage);
      if (!existsSync(file)) throw new CliError(`No file ${file}`, EXIT.usage);
      const framework = values.framework ?? frameworkOf((await findConfig()).config.test ?? "");
      if (!framework) throw new CliError("Can't tell the test framework: pass --framework, e.g. --framework Playwright", EXIT.usage);
      const path = relative(gitRoot() ?? process.cwd(), resolve(file)).split(sep).join("/");
      const res = await callTool("link_automation", { test_key: arg, file_path: path, framework });
      out(res, () => console.log(String(res.message ?? `Linked ${arg} to ${path}.`)));
      return EXIT.ok;
    }
    case "draft": {
      if (values.help || !arg) {
        console.log(DRAFT_HELP);
        return values.help ? EXIT.ok : EXIT.usage;
      }
      const raw = arg === "-" ? await readStdin() : await readText(arg);
      if (raw === null) throw new CliError(`Can't read ${arg}`, EXIT.usage);
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new CliError("The draft isn't valid JSON. See `tesna draft --help`.", EXIT.usage);
      }
      if (!payload.project) payload.project = await projectFromYaml();
      const res = await callTool("draft_breakdown", payload);
      out(res, () => console.log(`${res.message ?? "Drafted."}\nReview: ${res.review_url}\nOnce it's published, find the stories with \`tesna todo\`.`));
      return EXIT.ok;
    }
    case "agree": {
      const [key, ...rest] = positionals.slice(1);
      if (key && /^\d+$/.test(key)) throw new CliError("Usage: tesna agree [KEY] [points...]. Start with the story key, e.g. tesna agree CHE-12 1 3", EXIT.usage);
      if (key && values.spec) throw new CliError("--spec picks a draft to publish, so it only works without a story key.", EXIT.usage);
      const args = key ? { story_key: key, ...(rest.length && { test_keys: await testKeys(key, rest) }) } : { project: values.project ?? (await projectFromYaml()), spec: values.spec };
      let res: Record<string, unknown>;
      try {
        res = await callTool("agree", args);
      } catch (e) {
        if (notSupported(e, "agree")) throw new CliError("This Tesna doesn't support agreeing from the chat yet.", EXIT.failed);
        throw e;
      }
      out(res, () => {
        console.log(String(res.message ?? "Agreed."));
        const stories = (res.stories ?? []) as { key: string; title: string }[];
        if (!stories.length) return;
        console.log(`\n${stories.map((s) => `${s.key}  ${s.title}`).join("\n")}\n\nNext: tesna start ${stories[0].key}`);
      });
      return EXIT.ok;
    }
    case "check": {
      const input = values.hook && !process.stdin.isTTY ? await Promise.race([readStdin(), new Promise<string>((r) => setTimeout(r, 2000, ""))]) : "";
      return check(positionals.slice(1), { base: values.base, project: values.project, json, hook: Boolean(values.hook), input });
    }
    case "prove":
      return prove(positionals.slice(1), values, json);
    case "demo":
      return demo(json, Boolean(values.keep));
    default:
      throw new CliError(`Unknown command "${command}". Run \`tesna --help\`.`, EXIT.usage);
  }
}

async function prove(keys: string[], values: ProveValues, json: boolean) {
  const live = progress(process.stderr, !values.verbose);
  try {
    return await proveWith(keys, values, json, live);
  } catch (e) {
    const { dir } = await findConfig().catch(() => ({ dir: process.cwd() }));
    await publishStopped(e instanceof Error ? e.message : String(e), process.env, packagePath(dir));
    throw e;
  } finally {
    live.stop();
  }
}

type ProveValues = { base?: string; env?: string; html?: string; project?: string; verbose?: boolean };
type ProvePlan = {
  project: string;
  sub: string;
  config: { test: string; tests?: string; install?: string; env?: string };
  cases: (refs: string) => Promise<{ stories: string[]; cases: Case[] }>;
  local?: boolean;
};

const DEMO_NEEDS = "The demo needs git and Node 20.9 or newer.";

async function demo(json: boolean, keep: boolean) {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || (major === 20 && minor < 9)) throw new CliError(`${DEMO_NEEDS} This is Node ${process.versions.node}.`, EXIT.failed);
  const live = progress(process.stderr);
  const cwd = process.cwd();
  const env = { ...process.env };
  const root = await mkdtemp(join(tmpdir(), "tesna-demo-"));
  const dir = join(root, "repo");
  const interrupted = () => {
    rmSync(root, { recursive: true, force: true });
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  let kept = false;
  try {
    for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
    Object.assign(process.env, { TMPDIR: root, TMP: root, TEMP: root, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: devNull });
    const repo = await createDemo(dir);
    process.chdir(dir);
    const plan: ProvePlan = { project: "DEMO", sub: "", config: { test: repo.test }, local: true, cases: async () => ({ stories: [DEMO_STORY], cases: repo.cases }) };
    const { verdicts } = await proveRun(plan, { base: repo.base }, json, live);
    const good = verdicts.map((v) => v.verdict).join() === DEMO_VERDICTS;
    if (good && !json) {
      console.log(
        "\nThat was a sample change, a SAVE10 discount code, proved on your machine.\n" +
          "proven: failed before the change, passes after it. guard: must keep passing.\n" +
          "proves nothing: passes without the change too. That row is on purpose, and the demo exits 0.\n" +
          "Try it on your own project: npx @tesna-dev/cli init",
      );
    }
    if (keep) {
      (json ? console.error : console.log)(`\nKept the demo repository: ${dir}`);
      kept = true;
    }
    if (good) return EXIT.ok;
    if (!json) throw new CliError(`The demo didn't give the three verdicts it should. ${DEMO_NEEDS}`, EXIT.failed);
    console.error(`tesna: The demo didn't give the three verdicts it should. ${DEMO_NEEDS}`);
    return EXIT.failed;
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError(`The demo couldn't run: ${String(e instanceof Error ? e.message : e).split("\n")[0]}\n${DEMO_NEEDS}`, EXIT.failed);
  } finally {
    process.off("SIGINT", interrupted);
    live.stop();
    process.chdir(cwd);
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
    Object.assign(process.env, env);
    if (!kept) await rm(root, { recursive: true, force: true });
  }
}

async function preflight() {
  const res = await request("/api/v1/projects", {}, { keyless: true });
  if (res.ok) return;
  const detail = errorText((await res.json().catch(() => ({}))) as { error?: unknown });
  const sent = res.status === 401 || res.status === 403;
  throw new CliError(
    sent ? `Tesna refused the credentials this run sends before any test ran (it answered ${res.status}${detail ? `: ${detail}` : ""}).` : `Tesna answered ${res.status} to the first check, before any test ran${detail ? `: ${detail}` : ""}.`,
    EXIT.failed,
  );
}

async function proveWith(keys: string[], values: ProveValues, json: boolean, live: ReturnType<typeof progress>) {
  const { config, sub } = await findConfig();
  const project = values.project ?? config.project;
  if (!project) throw new CliError("No project. Run `tesna init` first.", EXIT.usage);
  if (!config.test) {
    throw new CliError(
      "tesna.yaml has no test command. Run `tesna init` to detect it, or add one with {files} for the test files and {junit} for a JUnit report, e.g.\n" +
        TEST_EXAMPLES,
      EXIT.usage,
    );
  }
  await preflight();
  const plan: ProvePlan = {
    project,
    sub,
    config: { ...config, test: config.test },
    cases: async (refs) => {
      const stories = keys.length ? keys.map((k) => k.toUpperCase()) : storyKeys(refs, project);
      if (!stories.length) {
        throw new CliError(`No story to prove. Pass keys (tesna prove ${project}-12), or name the story in the branch or a commit.`, EXIT.usage);
      }
      const cases: Case[] = [];
      for (const story of stories) {
        const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/test-cases`, {}, { keyless: true });
        const body = (await res.json().catch(() => ({}))) as {
          error?: unknown;
          title?: string;
          test_cases?: { title: string; test_key: string | null; guard?: boolean; assumed?: boolean }[];
        };
        if (!res.ok) throw new CliError(`${story}: ${failureText(body, res.status)}`, EXIT.failed);
        for (const t of body.test_cases ?? []) {
          cases.push({ story, story_title: body.title, title: t.title, test_key: t.test_key, guard: t.guard, assumed: t.assumed });
        }
      }
      return { stories, cases };
    },
  };
  return (await proveRun(plan, values, json, live)).ok ? EXIT.ok : EXIT.failed;
}

async function proveRun(plan: ProvePlan, values: ProveValues, json: boolean, live: ReturnType<typeof progress>) {
  const say = json ? () => {} : live.set;
  const { project, sub, config, local } = plan;
  say("Setting up checkouts of the base commit and of yours");
  let proof;
  try {
    proof = await proveCommit({
      base: values.base,
      sub,
      template: config.test,
      tests: globToRegex(config.tests ?? DEFAULT_TESTS),
      install: config.install,
      quiet: json || !values.verbose,
      cases: plan.cases,
      rerun: !local,
      onPhase: say,
    });
  } catch (e) {
    throw e instanceof CliError ? e : new CliError(e instanceof Error ? e.message : String(e), EXIT.usage);
  }
  const { stories: wanted, cases } = proof.planned;
  const verdicts = withFailures(settle(judge(cases, proof.before, proof.after), proof.reruns), proof.failures, proof.baseFailures);
  const automated = verdicts.filter((v) => v.verdict !== "not_automated");
  const reportable = automated.filter((v) => v.after && v.after !== "missing");
  const ok = passes(verdicts);

  const token = local ? undefined : (await settings()).token;
  const commit = (!local && prHeadSha()) || proof.head;
  const envName = values.env ?? config.env ?? "Web";
  let uploaded: number | undefined;
  const canUpload = Boolean((token?.startsWith("tsn_") || (!local && !token && oidcAvailable())) && reportable.length);
  if (canUpload) {
    say("Sending the results to Tesna");
    const query = new URLSearchParams({ project, env: envName, sha: commit });
    const rows = reportable.map((v) => ({
      key: v.test_key,
      status: v.after === "errored" ? "failed" : isOk(v) || v.after !== "passed" ? v.after : "skipped",
      message: isOk(v) ? undefined : `tesna prove: ${labelOf(v)}${v.runs ? ` (${runCounts(v)})` : ""}`,
      proof: v.verdict as string,
      fallback: v.after === "passed" ? "no_baseline" : "fails",
    }));
    const send = (older: boolean) =>
      request(
        `/api/v1/runs/ingest?${query}`,
        {
          method: "POST",
          body: JSON.stringify({ results: rows.map(({ fallback, ...row }) => (older && row.proof === "flaky" ? { ...row, proof: fallback } : row)) }),
        },
        { keyless: true },
      );
    let res = await send(false);
    let body = (await res.json().catch(() => ({}))) as { matched?: number; error?: unknown };
    if (res.status === 400 && /proof/i.test(JSON.stringify(body.error ?? "")) && rows.some((r) => r.proof === "flaky")) {
      res = await send(true);
      body = (await res.json().catch(() => ({}))) as { matched?: number; error?: unknown };
    }
    if (!res.ok) throw new CliError(`Tesna didn't accept the results: ${failureText(body, res.status)}`, EXIT.failed);
    uploaded = body.matched ?? 0;
  }

  const flags = [...tamperFlags(proof.testDiff, cases.map((c) => c.test_key)), ...workflowFlags(proof.workflows), ...configFlags(proof.configs)];
  const result = { commit, base: proof.mergeBase, stories: wanted, ok, uploaded, verdicts, flags: flags.length ? flags : undefined, notes: proof.notes.length ? proof.notes : undefined };
  if (values.html) {
    await mkdir(dirname(resolve(values.html)), { recursive: true });
    await writeFile(values.html, renderHtmlReport(result, { sub, env: envName }));
  }
  if (!local && canUpload && process.env.TESNA_ARTIFACT !== "false") {
    for (const story of wanted) {
      const storyVerdicts = verdicts.filter((v) => v.story === story);
      if (!storyVerdicts.length) continue;
      const storyResult = { ...result, stories: [story], verdicts: storyVerdicts, ok: passes(storyVerdicts) };
      try {
        const res = await request(
          `/api/v1/stories/${encodeURIComponent(story)}/artifacts`,
          {
            method: "POST",
            body: JSON.stringify({
              identifier: artifactIdentifier(sub),
              title: sub ? `Tesna prove HTML report (${sub})` : "Tesna prove HTML report",
              kind: "embedded_html",
              body: renderHtmlReport(storyResult, { sub, env: envName }),
              ...(/^[0-9a-f]{7,40}$/i.test(commit) ? { commit_sha: commit } : {}),
              proof: overallProof(storyVerdicts),
              environment: envName,
            }),
          },
          { keyless: true },
        );
        if (!res.ok && res.status !== 404) {
          const err = ((await res.json().catch(() => ({}))) as { error?: unknown }).error;
          process.stderr.write(`tesna: couldn't upload HTML artifact for ${story}: ${failureText({ error: err }, res.status)}\n`);
        }
      } catch (e) {
        process.stderr.write(`tesna: couldn't upload HTML artifact for ${story}: ${e instanceof Error ? e.message : e}\n`);
      }
    }
  }
  const count = (kind: string) => verdicts.filter((v) => v.verdict === kind).length;
  if (!local && process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(result));
  if (!local && process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `proven=${count("proven")}\ntotal=${verdicts.length - count("guard")}\nassumed=${verdicts.filter((v) => v.assumed).length}\nguards=${count("guard")}\nuploaded=${uploaded ?? 0}\ncommit=${commit}\n`,
    );
  }
  live.stop();
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(renderReport(result, { color: useColor(process.stdout), width: process.stdout.columns || 80 }));
    if (uploaded !== undefined) console.log(`\nUploaded ${uploaded} results for ${commit.slice(0, 7)}.`);
    else if (token?.startsWith("tsp_")) console.log("\nResults are recorded when this runs in CI with a CI key (tsn_).");
  }
  if (!local) await publish(result, { ...process.env, TESNA_ENV: envName }, sub);
  return result;
}
