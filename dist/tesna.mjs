#!/usr/bin/env node

// src/cli.ts
import { appendFile, chmod, mkdir as mkdir2, readFile as readFile2, writeFile as writeFile2 } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname as dirname2, join as join2, relative, resolve, sep } from "node:path";
import { existsSync as existsSync2 } from "node:fs";
import { execFileSync, spawn as spawn2 } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

// src/prove.ts
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
var exec = promisify(execFile);
function parseYaml(text) {
  const out = {};
  for (const line of text.split(`
`)) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m)
      continue;
    const quoted = m[2].match(/^(["'])(.*?)\1/);
    const value = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, "").trim();
    if (value)
      out[m[1]] = value;
  }
  return out;
}
function setYamlKey(text, key, value) {
  const line = `${key}: ${value}`;
  const re = new RegExp(`^${key}:.*$`, "m");
  if (re.test(text))
    return text.replace(re, line);
  return `${line}
${text}`;
}
function parseJUnit(xml) {
  const results = new Map;
  const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]?.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") ?? "";
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = attr(m[1], "name").trim();
    const classname = attr(m[1], "classname").trim();
    const body = m[3] ?? "";
    const outcome = /<(failure|error)\b/.test(body) ? "failed" : /<skipped\b/.test(body) ? "skipped" : "passed";
    for (const key of [name, classname ? `${classname}.${name}` : ""]) {
      if (!key)
        continue;
      const prev = results.get(key);
      if (prev !== "failed")
        results.set(key, prev === "passed" && outcome !== "failed" ? "passed" : outcome);
    }
  }
  return results;
}
var find = (results, c) => (c.test_key && results.get(c.test_key)) ?? results.get(c.title.trim());
function judge(cases, before, after) {
  return cases.map((c) => {
    if (!c.test_key)
      return { ...c, verdict: "not_automated" };
    const b = find(before, c) ?? "missing";
    const a = find(after, c) ?? "missing";
    if (a === "missing" || a === "skipped")
      return { ...c, verdict: "not_run", before: b, after: a };
    if (a === "failed")
      return { ...c, verdict: "fails", before: b, after: a };
    const verdict = b === "failed" ? "proven" : b === "passed" ? "proves_nothing" : "no_baseline";
    return { ...c, verdict, before: b, after: a };
  });
}
var LABEL = {
  proven: "proven: fails without the change, passes with it",
  proves_nothing: "proves nothing: passes even without the change",
  no_baseline: "not proven: it couldn't run without the change, so nothing showed it failing there",
  fails: "fails on this commit",
  not_run: "no test ran for it",
  not_automated: "not automated yet"
};
function storyKeys(text, projectKey) {
  const escaped = projectKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}-(\\d+)\\b`, "gi");
  return [...new Set([...text.matchAll(re)].map((m) => `${projectKey.toUpperCase()}-${m[1]}`))];
}
function testCommand(template, files, junit, platform = process.platform) {
  const quote = (s) => platform === "win32" ? `"${s.replaceAll('"', '""')}"` : `'${s.replaceAll("'", `'\\''`)}'`;
  return template.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
}
async function git(args, cwd = process.cwd()) {
  return (await exec("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
}
async function baseRef(explicit, env = process.env) {
  if (explicit)
    return explicit;
  if (env.GITHUB_BASE_REF) {
    const ref = `origin/${env.GITHUB_BASE_REF}`;
    await git(["rev-parse", "--verify", "--quiet", ref]).catch(() => git(["fetch", "--no-tags", "origin", `${env.GITHUB_BASE_REF}:refs/remotes/${ref}`]));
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
function shell(command, cwd, quiet) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, stdio: quiet ? "ignore" : ["ignore", "inherit", "inherit"] });
    child.on("close", (code) => resolve(code ?? 1));
  });
}
function prHeadSha(env = process.env, read = (p) => readFileSync(p, "utf8")) {
  if (!env.GITHUB_EVENT_PATH || !/^pull_request/.test(env.GITHUB_EVENT_NAME ?? ""))
    return;
  try {
    const sha = JSON.parse(read(env.GITHUB_EVENT_PATH)).pull_request?.head?.sha;
    return typeof sha === "string" && /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
  } catch {
    return;
  }
}
async function checkout(commit, root, sub, overlay, install) {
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
      if (existsSync(from) && !existsSync(to))
        await symlink(from, to, "dir");
    }
  }
  return dir;
}
async function runTests(dir, template, files, quiet) {
  const junit = join(dir, ".tesna-junit.xml");
  await shell(testCommand(template, files, junit), dir, quiet);
  try {
    return parseJUnit(await readFile(junit, "utf8"));
  } catch {
    return new Map;
  }
}
async function proveCommit(opts) {
  const root = await git(["rev-parse", "--show-toplevel"]);
  if (await git(["status", "--porcelain"], root)) {
    throw new Error("Commit your work first. prove tests commits, so its results match what you push.");
  }
  if (await git(["rev-parse", "--is-shallow-repository"], root) === "true")
    await git(["fetch", "--unshallow", "--no-tags", "origin"], root);
  const base = await baseRef(opts.base);
  const head = await git(["rev-parse", "HEAD"], root);
  const mergeBase = await git(["merge-base", base, head], root);
  const prefix = opts.sub ? `${opts.sub}/` : "";
  const changed = (await git(["diff", "--name-only", "--diff-filter=AMR", mergeBase, head], root)).split(`
`).filter((f) => f.startsWith(prefix) && opts.tests.test(f.slice(prefix.length)));
  const files = changed.map((f) => f.slice(prefix.length));
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..${head}`], root);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const dirs = [];
  try {
    const beforeDir = await checkout(mergeBase, root, opts.sub, changed.map((path) => ({ path, from: head })), opts.install);
    dirs.push(beforeDir);
    const afterDir = await checkout(head, root, opts.sub, [], opts.install);
    dirs.push(afterDir);
    const before = await runTests(join(beforeDir, opts.sub), opts.template, files, true);
    const after = await runTests(join(afterDir, opts.sub), opts.template, files, opts.quiet);
    return { root, head, mergeBase, changed, before, after, refs: `${branch}
${log}` };
  } finally {
    for (const d of dirs)
      await git(["worktree", "remove", "--force", d], root).catch(() => rm(d, { recursive: true, force: true }));
  }
}
function globToRegex(glob) {
  const parts = glob.split(/\s+/).filter(Boolean).map((g) => {
    let re = "";
    for (let i = 0;i < g.length; i++) {
      const c = g[i];
      if (c === "*" && g[i + 1] === "*") {
        re += g[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += g[i + 2] === "/" ? 2 : 1;
      } else if (c === "*")
        re += "[^/]*";
      else if (c === "?")
        re += "[^/]";
      else
        re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return re;
  });
  return new RegExp(`^(?:${parts.join("|")})$`);
}
var DEFAULT_TESTS = "**/*.test.* **/*.spec.* **/__tests__/** **/tests/** **/test/**";
function summaryMarkdown(r) {
  const proven = r.verdicts.filter((v) => v.verdict === "proven").length;
  const icon = (v) => v.verdict === "proven" ? "✅" : v.verdict === "not_automated" ? "➖" : "❌";
  const cell = (s) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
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
    ""
  ].join(`
`);
}
var FRAMEWORKS = [
  ["playwright", "Playwright"],
  ["cypress", "Cypress"],
  ["vitest", "Vitest"],
  ["jest", "Jest"],
  ["mocha", "Mocha"],
  ["pytest", "pytest"],
  ["node --test", "node:test"],
  ["bun test", "bun test"]
];
var frameworkOf = (command) => FRAMEWORKS.find(([word]) => command.includes(word))?.[1];

// src/cli.ts
var EXIT = { ok: 0, failed: 1, usage: 2, unreachable: 3 };
var DEFAULT_URL = "https://app.tesna.dev";
var configPath = () => join2(process.env.XDG_CONFIG_HOME || join2(homedir(), ".config"), "tesna", "config.json");
var HELP = `tesna: stories and their approved test cases, from your terminal and your agent

Usage: tesna <command> [options]

Commands:
  init                 Sign in, pick the project, write tesna.yaml and add a Tesna section to AGENTS.md
  login [token]        Sign in through your browser (or save an agent token you already have)
  todo                 Stories in To Do, ready to work on
  story <KEY>          A story with its acceptance criteria and test cases
  start <KEY>          Claim a To Do story and move it to In Progress
  link <TEST_KEY> <file>
                       Link an automated test file to its test case, marking it Automated
  draft <file|->       Send a drafted breakdown (JSON, see draft --help) and get its review link
  prove [KEY...]       Run the linked tests before and after this branch's change. Each must fail
                       before and pass after. Without keys, proves the stories named in the branch
                       and its commits. With a CI key (tsn_), uploads the results for this commit.

Options:
  --json               Machine-readable output
  --base <ref>         Branch to compare against in prove (default origin/main)
  --env <name>         Environment for uploaded results (default from tesna.yaml, else Web)
  --framework <name>   Test framework for link (default guessed from tesna.yaml's test command)
  --help               Show help

Environment:
  TESNA_TOKEN          Agent token; overrides the saved one (use it in CI)
  TESNA_URL            Tesna address (default ${DEFAULT_URL})

Exit codes: 0 ok, 1 failed, 2 wrong usage, 3 Tesna unreachable`;
var DRAFT_HELP = `tesna draft <file|->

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

class CliError extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}
async function readConfig() {
  try {
    return JSON.parse(await readFile2(configPath(), "utf8"));
  } catch {
    return {};
  }
}
async function saveConfig(config) {
  await mkdir2(dirname2(configPath()), { recursive: true });
  await writeFile2(configPath(), `${JSON.stringify(config, null, 2)}
`, { mode: 384 });
  await chmod(configPath(), 384);
}
async function settings() {
  const config = await readConfig();
  return {
    token: process.env.TESNA_TOKEN || config.token,
    url: (process.env.TESNA_URL || config.url || DEFAULT_URL).replace(/\/+$/, "")
  };
}
async function request(path, init = {}) {
  const { token, url } = await settings();
  if (!token)
    throw new CliError("Not signed in. Run `tesna init`, or set TESNA_TOKEN.", EXIT.usage);
  let res;
  try {
    res = await fetch(`${url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new CliError(`Can't reach Tesna at ${url}. Keep working; try again later.`, EXIT.unreachable);
  }
  if (res.status === 401) {
    throw new CliError(process.env.TESNA_TOKEN ? "Tesna rejected the TESNA_TOKEN key: it's invalid, revoked or from another Tesna. Create a new one in Settings > API keys (CI) or Settings > Agents." : "Your saved sign-in was revoked. Run `tesna login` again.", EXIT.usage);
  }
  if (res.status >= 500)
    throw new CliError(`Tesna answered ${res.status}. Keep working; try again later.`, EXIT.unreachable);
  return res;
}
async function callTool(name, args) {
  const res = await request("/api/v1/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  });
  let body;
  try {
    body = await res.json();
  } catch {
    throw new CliError(`Tesna answered ${res.status} with something that isn't JSON. Is TESNA_URL right?`, EXIT.failed);
  }
  if (body.error)
    throw new CliError(typeof body.error === "string" ? body.error : body.error.message, EXIT.failed);
  if (!res.ok)
    throw new CliError(`Tesna answered ${res.status}`, EXIT.failed);
  const text = body.result?.content.find((c) => c.type === "text")?.text ?? "";
  if (body.result?.isError)
    throw new CliError(text || `${name} failed`, EXIT.failed);
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}
async function listProjects() {
  const res = await request("/api/v1/projects");
  if (!res.ok)
    throw new CliError(`Couldn't list projects (${res.status})`, EXIT.failed);
  return (await res.json()).projects;
}
var AGENTS_SECTION = `## Tesna

Stories and their approved test cases live in Tesna. Use the \`tesna\` CLI (\`npx @tesna-dev/cli --help\`, or \`tesna\` after \`npm install -g @tesna-dev/cli\`):

- Before coding a story, read it with \`npx @tesna-dev/cli story <KEY> --json\` and build until its test cases pass.
- Claim it first with \`npx @tesna-dev/cli start <KEY>\`.
- Write an automated test for each test case, named with its test key, and link it with \`npx @tesna-dev/cli link <TEST_KEY> <file>\`.
- Before opening a pull request, run \`npx @tesna-dev/cli prove <KEY>\` and keep going until every test case is proven: it must fail without your change and pass with it.
- When I describe a new feature or hand you a ticket, draft stories, test cases and open questions with \`npx @tesna-dev/cli draft\` (see \`npx @tesna-dev/cli draft --help\`) and give me the review link before writing code.
- Never change or delete a test case to get green; propose the change in Tesna instead.
`;
function withAgentsSection(existing) {
  if (/^## Tesna\s*$/m.test(existing))
    return existing;
  return existing.trim() ? `${existing.trimEnd()}

${AGENTS_SECTION}` : AGENTS_SECTION;
}
async function readText(path) {
  try {
    return await readFile2(path, "utf8");
  } catch {
    return null;
  }
}
async function ask(question) {
  if (!process.stdin.isTTY)
    throw new CliError(`${question.trim()} Run it in a terminal, or pass it as an option.`, EXIT.usage);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
function openBrowser(url) {
  if (process.env.CI)
    return;
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn2(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {}
}
async function browserLogin() {
  const { url } = await settings();
  const post = async (path, body) => {
    try {
      return await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw new CliError(`Can't reach Tesna at ${url}. Try again later.`, EXIT.unreachable);
    }
  };
  const started = await post("/api/v1/cli/login", { client: `${hostname().replace(/\.local$/, "")} · tesna CLI` });
  if (!started.ok)
    throw new CliError(`Tesna couldn't start a sign-in (${started.status}).`, EXIT.failed);
  const s = await started.json();
  process.stderr.write(`
Sign in to Tesna in your browser:
  ${s.verification_url}

Enter this code there:  ${s.user_code}
then pick the workspace and approve. Waiting…
`);
  openBrowser(s.verification_url);
  const deadline = Date.now() + s.expires_in * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, Math.max(1, s.interval) * 1000));
    const res = await post("/api/v1/cli/login/token", { device_code: s.device_code });
    if (res.status === 202)
      continue;
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.token) {
      process.stderr.write(`Signed in to ${body.workspace?.name ?? "Tesna"}.
`);
      return body.token;
    }
    throw new CliError(body.error ?? `Sign-in failed (${res.status}).`, EXIT.failed);
  }
  throw new CliError("The sign-in link expired. Run the command again.", EXIT.failed);
}
async function login(token) {
  const { url } = await settings();
  const value = token || await browserLogin();
  if (!value.startsWith("tsp_"))
    throw new CliError("That isn't an agent token. They start with tsp_.", EXIT.usage);
  await saveConfig({ ...await readConfig(), token: value, ...process.env.TESNA_URL && { url } });
  process.env.TESNA_TOKEN = value;
  await listProjects();
  return { saved: configPath() };
}
async function init(project, json) {
  if (!(await settings()).token)
    await login(undefined);
  const projects = await listProjects();
  if (!projects.length)
    throw new CliError("This workspace has no projects yet. Create one in Tesna first.", EXIT.failed);
  let picked = project ? projects.find((p) => p.key.toLowerCase() === project.toLowerCase() || p.name === project) : undefined;
  if (project && !picked)
    throw new CliError(`No project ${project}. Projects: ${projects.map((p) => p.key).join(", ")}`, EXIT.usage);
  if (!picked && projects.length === 1)
    picked = projects[0];
  if (!picked) {
    if (json || !process.stdin.isTTY)
      throw new CliError(`Pass --project. Projects: ${projects.map((p) => p.key).join(", ")}`, EXIT.usage);
    projects.forEach((p, i) => console.log(`  ${i + 1}. ${p.name} (${p.key})`));
    picked = projects[Number(await ask("Project number: ")) - 1];
    if (!picked)
      throw new CliError("No such project.", EXIT.usage);
  }
  const existing = await readText("tesna.yaml") ?? "";
  await writeFile2("tesna.yaml", setYamlKey(existing, "project", picked.key));
  if (process.env.TESNA_URL)
    await saveConfig({ ...await readConfig(), url: (await settings()).url });
  const files = ["AGENTS.md"];
  if (await readText("CLAUDE.md") !== null)
    files.push("CLAUDE.md");
  for (const f of files)
    await writeFile2(f, withAgentsSection(await readText(f) ?? ""));
  return { project: picked.key, wrote: ["tesna.yaml", ...files] };
}
function gitRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
async function findConfig() {
  const root = gitRoot();
  for (let dir = process.cwd();; dir = dirname2(dir)) {
    const text = await readText(join2(dir, "tesna.yaml"));
    if (text !== null)
      return { config: parseYaml(text), dir, sub: root ? relative(root, dir).split(sep).join("/") : "" };
    if (dir === root || dirname2(dir) === dir)
      return { config: parseYaml(""), dir: process.cwd(), sub: "" };
  }
}
async function projectFromYaml() {
  return (await findConfig()).config.project;
}
function printStory(story, cases) {
  const s = story.story ?? story;
  console.log(`${s.key ?? ""} ${s.title ?? ""}`.trim());
  if (s.status)
    console.log(`Status: ${s.status}`);
  if (s.description)
    console.log(`
${s.description}`);
  const tests = cases.test_cases ?? cases.tests ?? [];
  console.log(`
Test cases (${tests.length})`);
  tests.forEach((t, i) => {
    console.log(`
${i + 1}. ${t.title}`);
    if (t.preconditions)
      console.log(`   Preconditions: ${t.preconditions}`);
    (t.steps ?? []).forEach((step, n) => console.log(`   ${n + 1}) ${step.action}${step.test_data ? ` [${step.test_data}]` : ""} -> ${step.expected}`));
  });
}
async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin)
    data += chunk;
  return data;
}
async function run(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean" },
      project: { type: "string" },
      base: { type: "string" },
      env: { type: "string" },
      framework: { type: "string" }
    }
  });
  const [command, arg] = positionals;
  const json = Boolean(values.json);
  const out = (data, text) => json ? console.log(JSON.stringify(data, null, 2)) : text();
  if (!command || command === "help" || values.help && command !== "draft") {
    console.log(HELP);
    return command || values.help ? EXIT.ok : EXIT.usage;
  }
  switch (command) {
    case "login": {
      const res = await login(arg);
      out(res, () => console.log(`Signed in. Token saved to ${res.saved}.`));
      return EXIT.ok;
    }
    case "init": {
      const res = await init(values.project, json);
      out(res, () => console.log(`Project ${res.project}. Wrote ${res.wrote.join(", ")}.`));
      return EXIT.ok;
    }
    case "todo": {
      const project = values.project ?? await projectFromYaml();
      const res = await callTool("list_todo_stories", project ? { project } : {});
      out(res, () => {
        const stories = res.stories ?? [];
        if (!stories.length)
          console.log("Nothing in To Do.");
        stories.forEach((s) => console.log(`${s.key}  ${s.title}${s.priority && s.priority !== "none" ? `  (${s.priority})` : ""}`));
      });
      return EXIT.ok;
    }
    case "story": {
      if (!arg)
        throw new CliError("Usage: tesna story <KEY>", EXIT.usage);
      const [story, cases] = await Promise.all([
        callTool("get_story_context", { story_key: arg }),
        callTool("get_story_test_cases", { story_key: arg })
      ]);
      out({ ...story, ...cases }, () => printStory(story, cases));
      return EXIT.ok;
    }
    case "start": {
      if (!arg)
        throw new CliError("Usage: tesna start <KEY>", EXIT.usage);
      const res = await callTool("start_story", { story_key: arg });
      out(res, () => console.log(String(res.message ?? `Started ${arg}.`)));
      return EXIT.ok;
    }
    case "link": {
      const file = positionals[2];
      if (!arg || !file)
        throw new CliError("Usage: tesna link <TEST_KEY> <file> [--framework <name>]", EXIT.usage);
      if (!existsSync2(file))
        throw new CliError(`No file ${file}`, EXIT.usage);
      const framework = values.framework ?? frameworkOf((await findConfig()).config.test ?? "");
      if (!framework)
        throw new CliError("Can't tell the test framework: pass --framework, e.g. --framework Playwright", EXIT.usage);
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
      if (raw === null)
        throw new CliError(`Can't read ${arg}`, EXIT.usage);
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new CliError("The draft isn't valid JSON. See `tesna draft --help`.", EXIT.usage);
      }
      if (!payload.project)
        payload.project = await projectFromYaml();
      const res = await callTool("draft_breakdown", payload);
      out(res, () => console.log(`${res.message ?? "Drafted."}
Review: ${res.review_url}`));
      return EXIT.ok;
    }
    case "prove":
      return prove(positionals.slice(1), values, json);
    default:
      throw new CliError(`Unknown command "${command}". Run \`tesna --help\`.`, EXIT.usage);
  }
}
async function prove(keys, values, json) {
  const { config, sub } = await findConfig();
  const project = values.project ?? config.project;
  if (!project)
    throw new CliError("No project. Run `tesna init` first.", EXIT.usage);
  if (!config.test) {
    throw new CliError(`Add a test command to tesna.yaml, with {files} for the test files and {junit} for a JUnit report, e.g.
` + `  test: npx vitest run {files} --reporter=junit --outputFile={junit}
` + "  test: node --test --test-reporter=junit --test-reporter-destination={junit} {files}", EXIT.usage);
  }
  let proof;
  try {
    proof = await proveCommit({
      base: values.base,
      sub,
      template: config.test,
      tests: globToRegex(config.tests ?? DEFAULT_TESTS),
      install: config.install,
      quiet: json
    });
  } catch (e) {
    throw new CliError(e instanceof Error ? e.message : String(e), EXIT.usage);
  }
  const wanted = keys.length ? keys.map((k) => k.toUpperCase()) : storyKeys(proof.refs, project);
  if (!wanted.length) {
    throw new CliError(`No story to prove. Pass keys (tesna prove ${project}-12), or name the story in the branch or a commit.`, EXIT.usage);
  }
  const cases = [];
  for (const story of wanted) {
    const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/test-cases`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new CliError(`${story}: ${body.error ?? res.status}`, EXIT.failed);
    for (const t of body.test_cases ?? []) {
      cases.push({ story, title: t.title, test_key: t.test_key });
    }
  }
  const verdicts = judge(cases, proof.before, proof.after);
  const automated = verdicts.filter((v) => v.verdict !== "not_automated");
  const reportable = automated.filter((v) => v.after && v.after !== "missing");
  const ok = automated.length > 0 && automated.every((v) => v.verdict === "proven");
  const { token } = await settings();
  const commit = prHeadSha() ?? proof.head;
  let uploaded;
  if (token?.startsWith("tsn_") && reportable.length) {
    const env = values.env ?? config.env ?? "Web";
    const query = new URLSearchParams({ project, env, sha: commit });
    const res = await request(`/api/v1/runs/ingest?${query}`, {
      method: "POST",
      body: JSON.stringify({
        results: reportable.map((v) => ({
          key: v.test_key,
          status: v.after,
          message: v.verdict === "proven" ? undefined : `tesna prove: ${LABEL[v.verdict]}`
        }))
      })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new CliError(`Tesna didn't accept the results: ${body.error ?? res.status}`, EXIT.failed);
    uploaded = body.matched ?? 0;
  }
  const result = { commit, base: proof.mergeBase, stories: wanted, ok, uploaded, verdicts };
  const proven = verdicts.filter((v) => v.verdict === "proven").length;
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(result));
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `proven=${proven}
total=${verdicts.length}
uploaded=${uploaded ?? 0}
commit=${commit}
`);
  }
  if (json)
    console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Proving ${wanted.join(", ")} on ${commit.slice(0, 7)} against ${proof.mergeBase.slice(0, 7)}
`);
    for (const v of verdicts)
      console.log(`${v.verdict === "proven" ? "✓" : v.verdict === "not_automated" ? "·" : "✗"} ${v.story}  ${v.title}
    ${LABEL[v.verdict]}`);
    console.log(`
${proven} of ${verdicts.length} test cases proven.${uploaded === undefined ? " Results upload from CI (a tsn_ key)." : ` Uploaded ${uploaded} results for ${commit.slice(0, 7)}.`}`);
  }
  return ok ? EXIT.ok : EXIT.failed;
}

// src/bin.ts
run(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
  if (e instanceof CliError) {
    if (process.argv.includes("--json"))
      console.log(JSON.stringify({ error: e.message, code: e.code }));
    else
      console.error(`tesna: ${e.message}`);
    process.exit(e.code);
  }
  if (e instanceof TypeError && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS")) {
    console.error(`tesna: ${e.message}`);
    process.exit(EXIT.usage);
  }
  console.error(e);
  process.exit(EXIT.failed);
});
