#!/usr/bin/env node

// src/cli.ts
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
var EXIT = { ok: 0, failed: 1, usage: 2, unreachable: 3 };
var DEFAULT_URL = "https://app.tesna.dev";
var configPath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tesna", "config.json");
var HELP = `tesna: stories and their approved test cases, from your terminal and your agent

Usage: tesna <command> [options]

Commands:
  init                 Sign in, pick the project, write tesna.yaml and add a Tesna section to AGENTS.md
  login [token]        Save an agent token (create one in Tesna under Settings > Agents)
  todo                 Stories in To Do, ready to work on
  story <KEY>          A story with its acceptance criteria and test cases
  start <KEY>          Claim a To Do story and move it to In Progress
  draft <file|->       Send a drafted breakdown (JSON, see draft --help) and get its review link

Options:
  --json               Machine-readable output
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
    return JSON.parse(await readFile(configPath(), "utf8"));
  } catch {
    return {};
  }
}
async function saveConfig(config) {
  await mkdir(dirname(configPath()), { recursive: true });
  await writeFile(configPath(), `${JSON.stringify(config, null, 2)}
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
  if (res.status === 401)
    throw new CliError("This token is invalid or was revoked. Run `tesna login` with a new one.", EXIT.usage);
  if (res.status >= 500)
    throw new CliError(`Tesna answered ${res.status}. Keep working; try again later.`, EXIT.unreachable);
  return res;
}
async function callTool(name, args) {
  const res = await request("/api/v1/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  });
  const body = await res.json();
  if (body.error)
    throw new CliError(body.error.message, EXIT.failed);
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

Stories and their approved test cases live in Tesna. Use the \`tesna\` CLI (\`npx tesna --help\`):

- Before coding a story, read it with \`npx tesna story <KEY> --json\` and build until its test cases pass.
- Claim it first with \`npx tesna start <KEY>\`.
- When I describe a new feature or hand you a ticket, draft stories, test cases and open questions with \`npx tesna draft\` (see \`npx tesna draft --help\`) and give me the review link before writing code.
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
    return await readFile(path, "utf8");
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
async function login(token) {
  const { url } = await settings();
  const value = token || await ask(`Create a token at ${url} (Settings > Agents, "Can update progress"), then paste it: `);
  if (!value.startsWith("tsp_"))
    throw new CliError("That isn't an agent token. They start with tsp_.", EXIT.usage);
  await saveConfig({ ...await readConfig(), token: value });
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
  const { url } = await settings();
  const yaml = `project: ${picked.key}
${url === DEFAULT_URL ? "" : `url: ${url}
`}`;
  await writeFile("tesna.yaml", yaml);
  const files = ["AGENTS.md"];
  if (await readText("CLAUDE.md") !== null)
    files.push("CLAUDE.md");
  for (const f of files)
    await writeFile(f, withAgentsSection(await readText(f) ?? ""));
  return { project: picked.key, wrote: ["tesna.yaml", ...files] };
}
async function projectFromYaml() {
  return (await readText("tesna.yaml"))?.match(/^project:\s*(\S+)/m)?.[1];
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
    options: { json: { type: "boolean" }, help: { type: "boolean" }, project: { type: "string" } }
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
    default:
      throw new CliError(`Unknown command "${command}". Run \`tesna --help\`.`, EXIT.usage);
  }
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
