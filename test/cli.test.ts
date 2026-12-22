import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { AGENTS_SECTION, EXIT, run, withAgentsSection } from "../src/cli.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_")) delete process.env[key];

test("adds the Tesna section once, after existing content", () => {
  const once = withAgentsSection("# My repo\n\nRules.\n");
  assert.match(once, /^# My repo\n\nRules\.\n\n## Tesna/);
  assert.equal(withAgentsSection(once), once);
  assert.equal(withAgentsSection(""), AGENTS_SECTION);
});

test("unknown commands and missing keys are usage errors", async () => {
  await assert.rejects(run(["nope"]), (e: { code: number }) => e.code === EXIT.usage);
  await assert.rejects(run(["story"]), (e: { code: number }) => e.code === EXIT.usage);
});

test("without a token it asks you to sign in instead of calling Tesna", async () => {
  delete process.env.TESNA_TOKEN;
  process.env.XDG_CONFIG_HOME = "/nonexistent-tesna-test";
  await assert.rejects(run(["todo"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /tesna init/.test(e.message));
});

test("an unreachable Tesna exits with 3 so agents keep working", async () => {
  process.env.TESNA_TOKEN = "tsp_test";
  process.env.TESNA_URL = "http://127.0.0.1:9";
  await assert.rejects(run(["todo"]), (e: { code: number }) => e.code === EXIT.unreachable);
});

async function capture(fn: () => Promise<unknown>) {
  const log = console.log;
  let out = "";
  console.log = (...args: unknown[]) => {
    out += `${args.join(" ")}\n`;
  };
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return out;
}

type Call = { name: string; args: Record<string, unknown> };
const unknownTool = (name: string) => ({ rpcError: `Unknown tool: ${name}` });
const toolError = (text: string) => ({ toolError: text });

async function fakeTesna(tools: Record<string, unknown> = {}, opts: { projects?: unknown; calls?: Call[] } = {}) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const reply = (data: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.url === "/api/v1/projects") return reply(opts.projects ?? { projects: [{ key: "TES", name: "Tesna" }] });
      const { name, arguments: args } = JSON.parse(body).params;
      opts.calls?.push({ name, args });
      const answer = (tools[name] ?? {}) as { rpcError?: string; toolError?: string };
      if (answer.rpcError) return reply({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: answer.rpcError } });
      if (answer.toolError) return reply({ result: { isError: true, content: [{ type: "text", text: answer.toolError }] } });
      reply({ result: { content: [{ type: "text", text: JSON.stringify(answer) }] } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.TESNA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TESNA_TOKEN = "tsp_test";
  return server;
}

async function inRepo(files: Record<string, string>, fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-cli-test-"));
  const cwd = process.cwd();
  process.env.XDG_CONFIG_HOME = join(dir, ".config");
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
}

test("--version prints the installed version", async () => {
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal((await capture(() => run(["--version"]))).trim(), version);
});

test("the help text lists every option", async () => {
  const help = await capture(() => run(["--help"]));
  assert.match(help, /check \[KEY\.\.\.\]\s+Quick check: run the tests changed on this branch/);
  assert.doesNotMatch(help, /gate/i);
  for (const option of ["--json", "--verbose", "--project", "--base", "--env", "--framework", "--hook", "--hooks", "--help", "--version"]) assert.match(help, new RegExp(option));
});

test("init writes the test command for the runner it finds and says what to do next", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }) }, async (dir) => {
      const out = await capture(() => run(["init"]));
      assert.equal(await readFile(join(dir, "tesna.yaml"), "utf8"), "project: TES\ntest: npx vitest run {files} --reporter=junit --outputFile={junit}\n");
      assert.match(out, /Found Vitest\. tesna prove will run:\n {2}npx vitest run \{files\}/);
      assert.match(out, /Next: tell your coding agent what to build[\s\S]*tesna todo/);
      assert.match(await readFile(join(dir, "AGENTS.md"), "utf8"), /^## Tesna/);
    });
  } finally {
    server.close();
  }
});

test("init for e2e keeps its results folder out of git, once", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { e2e: "0.26.1" } }), ".gitignore": "node_modules/" }, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      const out = await capture(() => run(["init"]));
      assert.match(await readFile(join(dir, "tesna.yaml"), "utf8"), /test: npx e2e run \{files\} --reporter junit --retries 0 --output \.e2e\n/);
      assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "node_modules/\n.e2e/\n");
      assert.match(out, /Wrote tesna\.yaml, AGENTS\.md, \.gitignore\./);
      await rm(join(dir, "tesna.yaml"));
      await capture(() => run(["init"]));
      assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "node_modules/\n.e2e/\n");
    });
  } finally {
    server.close();
  }
});

test("init --ci adds the workflow once and says how to give it a key", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }), "package-lock.json": "{}" }, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      const out = await capture(() => run(["init", "--ci", "--repository", "acme/shop"]));
      const yml = await readFile(join(dir, ".github", "workflows", "tesna.yml"), "utf8");
      assert.match(yml, /- run: npm ci\n {6}- uses: tesna-dev\/cli@v0/);
      assert.match(out, /Wrote tesna\.yaml, AGENTS\.md, \.github\/workflows\/tesna\.yml\./);
      assert.match(out, /Added \.github\/workflows\/tesna\.yml[\s\S]*Settings > API keys[\s\S]*gh secret set TESNA_TOKEN/);
      const again = await capture(() => run(["init", "--ci"]));
      assert.match(again, /Nothing to write: everything is already set up\./);
      assert.match(again, /\.github\/workflows\/tesna\.yml already runs tesna prove with a CI key, so init left it alone\./);
    });
  } finally {
    server.close();
  }
});

test("init --ci leaves a tesna.yml it doesn't recognise alone and says so", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }) }, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      const mine = "on: push\njobs:\n  build:\n    steps:\n      - run: make\n";
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), mine);
      const out = await capture(() => run(["init", "--ci"]));
      assert.equal(await readFile(join(dir, ".github", "workflows", "tesna.yml"), "utf8"), mine);
      assert.match(out, /\.github\/workflows\/tesna\.yml is already there and doesn't run tesna prove for this folder, so init left it alone/);
    });
  } finally {
    server.close();
  }
});

test("init --dry-run lists what it would write and writes nothing", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }) }, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      const out = await capture(() => run(["init", "--ci", "--hooks", "--dry-run"]));
      assert.match(out, /Would write tesna\.yaml, AGENTS\.md, \.claude\/settings\.json, \.github\/workflows\/tesna\.yml\. Nothing was written/);
      for (const file of ["tesna.yaml", "AGENTS.md", ".claude/settings.json", ".github/workflows/tesna.yml"]) assert.equal(existsSync(join(dir, file)), false, file);
      const body = JSON.parse(await capture(() => run(["init", "--dry-run", "--json"])));
      assert.deepEqual(body.would, ["tesna.yaml", "AGENTS.md"]);
      assert.deepEqual(body.wrote, []);
    });
  } finally {
    server.close();
  }
});

test("--ci and --dry-run are refused by every command but init", async () => {
  await assert.rejects(run(["todo", "--dry-run"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /only work with init/.test(e.message));
  await assert.rejects(run(["start", "TES-1", "--ci"]), (e: { code: number }) => e.code === EXIT.usage);
});

test("init below the folder that has tesna.yaml points there instead of making a second project", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "tesna.yaml": "project: TES\ntest: node --test {files}\n" }, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      await mkdir(join(dir, "src"));
      process.chdir(join(dir, "src"));
      await assert.rejects(run(["init", "--ci"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /tesna\.yaml is in \.\.\. Run init there/.test(e.message));
      assert.equal(existsSync(join(dir, "src", "tesna.yaml")), false);
      assert.match(await capture(() => run(["doctor"])), /init --ci, from \.\./);
      await capture(() => run(["init", "--project", "TES"]));
      assert.equal(existsSync(join(dir, "src", "tesna.yaml")), true);
    });
  } finally {
    server.close();
  }
});

test("init without --ci points to it, and --ci outside a git repository is a usage error", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({}, async (dir) => {
      await assert.rejects(run(["init", "--ci"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /needs a git repository/.test(e.message));
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      assert.match(await capture(() => run(["init"])), /tesna init --ci/);
    });
  } finally {
    server.close();
  }
});

test("doctor says what is set up and what to fix", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { jest: "^29" } }) }, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      let code = 0;
      const before = await capture(async () => void (code = await run(["doctor"])));
      assert.equal(code, EXIT.failed);
      assert.match(before, /✓ Signed in to Tesna \(1 project\)/);
      assert.match(before, /✗ No tesna\.yaml with a project here\n {4}npx @tesna-dev\/cli init/);
      assert.match(before, /2 problems to fix\./);
      await capture(() => run(["init", "--ci", "--hooks", "--repository", "acme/shop"]));
      await writeFile(join(dir, "playwright.config.ts"), "export default {\n  // webServer: { command: 'npm start' },\n};\n");
      const pw = "project: TES\ntest: npx playwright test {files} --reporter=junit\n";
      const jest = await readFile(join(dir, "tesna.yaml"), "utf8");
      await writeFile(join(dir, "tesna.yaml"), pw);
      assert.match(await capture(() => run(["doctor"])), /! Playwright doesn't start your app \(no webServer in playwright\.config\)/);
      await writeFile(join(dir, "playwright.config.ts"), "export default {\n  testMatch: '**/*.spec.ts',\n  webServer: { command: 'npm start', url: 'http://127.0.0.1:3000' }, // starts the app\n  testIgnore: '**/fixtures/**',\n};\n");
      assert.doesNotMatch(await capture(() => run(["doctor"])), /Playwright doesn't start your app/);
      await writeFile(join(dir, "tesna.yaml"), jest);
      const body = JSON.parse(await capture(async () => void (code = await run(["doctor", "--json"]))));
      assert.equal(code, EXIT.failed);
      const texts = body.checks.map((c: { level: string; text: string }) => `${c.level}: ${c.text}`);
      assert.deepEqual(texts, [
        "ok: Signed in to Tesna (1 project)",
        "ok: tesna.yaml: project TES",
        "ok: Test command: Jest",
        "fail: Jest needs jest-junit to write its report",
        "warn: No base branch found (origin/main, origin/master, main, master)",
        "ok: CI: .github/workflows/tesna.yml runs tesna prove",
        "ok: CI uses a CI key (the TESNA_TOKEN secret)",
        "ok: AGENTS.md tells your agent about Tesna",
        "ok: Claude Code Stop hook is installed",
      ]);
      await mkdir(join(dir, "node_modules", "jest-junit"), { recursive: true });
      assert.equal(await run(["doctor", "--json"]).then((c) => c, () => -1), EXIT.ok);
    });
  } finally {
    server.close();
  }
});

test("init keeps a test command that is already there", async () => {
  const server = await fakeTesna();
  try {
    await inRepo(
      { "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }), "tesna.yaml": "project: OLD\ntest: make test\n" },
      async (dir) => {
        const out = await capture(() => run(["init"]));
        assert.equal(await readFile(join(dir, "tesna.yaml"), "utf8"), "project: TES\ntest: make test\n");
        assert.doesNotMatch(out, /Found|No test runner/);
      },
    );
  } finally {
    server.close();
  }
});

test("init says what to add when it finds no runner", async () => {
  const server = await fakeTesna();
  try {
    await inRepo({}, async (dir) => {
      const out = await capture(() => run(["init"]));
      assert.equal(await readFile(join(dir, "tesna.yaml"), "utf8"), "project: TES\n");
      assert.match(out, /No test runner found[\s\S]*test: npx vitest run/);
    });
  } finally {
    server.close();
  }
});

test("story shows the key of every test case", async () => {
  const server = await fakeTesna({
    get_story_context: { key: "TES-12", title: "Pay with a gift card", status: "todo" },
    get_story_test_cases: {
      test_cases: [
        { title: "Shows the balance", test_key: "tes-12.shows-the-balance", steps: [] },
        { title: "Rejects an expired card", test_key: "tes-12.rejects-an-expired-card", steps: [] },
      ],
    },
  });
  try {
    const out = await capture(() => run(["story", "TES-12"]));
    assert.match(out, /1\. Shows the balance\n {3}Test key: tes-12\.shows-the-balance/);
    assert.match(out, /2\. Rejects an expired card\n {3}Test key: tes-12\.rejects-an-expired-card/);
  } finally {
    server.close();
  }
});

test("prove points to init when there is no test command", async () => {
  await inRepo({ "tesna.yaml": "project: TES\n" }, async () => {
    await assert.rejects(run(["prove"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /Run `tesna init` to detect it/.test(e.message));
  });
});

const proveRequests: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
type UploadedArtifact = { url: string; identifier: string; title?: string; kind: string; body: string; commit_sha?: string; proof?: string; environment?: string };

async function provedRepo(
  fn: (
    dir: string,
    uploads: { results: { key: string; status: string; message?: string; proof?: string }[] }[],
    artifacts: UploadedArtifact[],
  ) => Promise<void>,
  assumed: string[] = [],
) {
  const uploads: { results: { key: string; status: string; message?: string; proof?: string }[] }[] = [];
  const artifacts: UploadedArtifact[] = [];
  proveRequests.length = 0;
  const server = createServer((req, res) => {
    let sent = "";
    req.on("data", (c) => (sent += c));
    req.on("end", () => {
      proveRequests.push({ method: req.method, url: req.url, headers: req.headers, body: sent });
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url?.startsWith("/repos/")) return res.end("{}");
      if (req.method === "POST" && req.url?.endsWith("/artifacts")) {
        artifacts.push({ url: req.url, ...JSON.parse(sent) });
        return res.end(JSON.stringify({ artifact_id: "art-1", replaced: false }));
      }
      if (req.method === "POST") {
        uploads.push(JSON.parse(sent));
        return res.end(JSON.stringify({ matched: uploads.at(-1)!.results.length }));
      }
      res.end(
        JSON.stringify({
          title: "Pay with a gift card",
          test_cases: [
            { title: "Covers part of the order", test_key: "tes-1.part" },
            { title: "Totals keep two decimals", test_key: "tes-1.decimals", guard: true },
            { title: "Rejects an expired card", test_key: "tes-1.expired" },
            { title: "Pays in full", test_key: "tes-1.full" },
            { title: "Keeps a zero total", test_key: "tes-1.zero" },
          ]
            .slice(0, req.url?.includes("/TES-2/") ? 2 : 5)
            .map((t) => (assumed.includes(t.test_key) ? { ...t, assumed: true } : t)),
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.TESNA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TESNA_TOKEN = "tsp_test";
  delete process.env.NODE_TEST_CONTEXT;
  const test = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "./shop.js";
test("tes-1.part covers part of the order", () => assert.equal(total(50, 20), 30));
test("tes-1.decimals keeps two decimals", () => assert.equal(total(10, 0), 10));
test("tes-1.expired rejects an expired card", () => assert.equal(total(50, 20, true), "expired"));
test("tes-1.full pays in full", () => assert.equal(total(10, 10), 1));
test("tes-1.zero keeps a zero total", () => assert.equal(total(0, 0), 0));
`;
  const old = (lines: string) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "./shop.js";
test("keeps the total without a card", () => {
${lines}});
`;
  try {
    await inRepo({}, async (dir) => {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
      await writeFile(join(dir, "package.json"), '{"type":"module"}');
      await writeFile(join(dir, "tesna.yaml"), "project: TES\ntest: node --test --test-reporter=junit --test-reporter-destination={junit} {files}\n");
      await writeFile(join(dir, "shop.js"), "export const total = (t, card) => t;\n");
      await writeFile(join(dir, "old.test.js"), old("  assert.equal(total(10, 0), 10);\n  assert.equal(total(5, 0), 5);\n"));
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("commit", "-q", "-m", "start");
      git("checkout", "-q", "-b", "tes-1-gift-cards");
      await writeFile(join(dir, "shop.js"), "export const total = (t, card, expired) => (expired ? 'expired' : t - card);\n");
      await writeFile(join(dir, "shop.test.js"), test);
      await writeFile(join(dir, "old.test.js"), old("  assert.equal(total(10, 0), 10);\n"));
      git("add", "-A");
      git("commit", "-q", "-m", "TES-1");
      await fn(dir, uploads, artifacts);
    });
  } finally {
    server.close();
  }
}

async function stderrOf(fn: () => Promise<unknown>) {
  const write = process.stderr.write;
  let out = "";
  process.stderr.write = ((s: string) => ((out += s), true)) as typeof process.stderr.write;
  try {
    await fn();
  } finally {
    process.stderr.write = write;
  }
  return out;
}

test("prove reports phases on stderr, groups results by story and hides the runner's output", async () => {
  await provedRepo(async () => {
    let code = 0;
    let out = "";
    const err = await stderrOf(async () => {
      out = await capture(async () => (code = await run(["prove"])));
    });
    assert.equal(code, EXIT.failed);
    assert.equal(err, "Setting up checkouts of the base commit and of yours\nWithout your change: running the tests (1 of 2)\nWith your change: running the tests (2 of 2)\nRunning the tests again to check they are stable (1 of 2)\nRunning the tests again to check they are stable (2 of 2)\n");
    assert.match(out, /^tesna prove: TES-1 on [0-9a-f]{7}, base [0-9a-f]{7}\n\nTES-1 {2}Pay with a gift card\n/);
    assert.match(out, /✓ proven +Covers part of the order +failed 3\/3 → passed 3\/3/);
    assert.match(out, /✓ guard: still passes +Totals keep two decimals +passed → passed/);
    assert.match(out, /✓ proven +Rejects an expired card +failed 3\/3 → passed 3\/3/);
    assert.match(out, /✗ fails +Pays in full +failed → failed\n +Expected values to be strictly equal:\s*0 !== 1\n/);
    assert.match(out, /✗ proves nothing +Keeps a zero total +passed → passed/);
    assert.match(out, /Changed tests worth a look\n +! old\.test\.js[^\n]*\n +1 assertion removed, 0 added/);
    assert.match(out, /2 of 4 agreed tests proven: failed before your change, pass with it\.\n1 guard still passes\.\n\nNext:\n/);
    assert.match(out, /Results are recorded when this runs in CI/);
    assert.doesNotMatch(out, /# tests|ok 1|TAP/);
  });
});

test("on a pull request, a prove that stops early sets the commit status to error with the reason, under the package's own name, and still exits 2", async () => {
  await provedRepo(async (dir) => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
    git("checkout", "-q", "-b", "docs", "main");
    git("commit", "-q", "--allow-empty", "-m", "Fix a typo");
    const event = join(await mkdtemp(join(tmpdir(), "tesna-event-")), "event.json");
    await writeFile(event, JSON.stringify({ pull_request: { number: 7, head: { sha: "abc1234def" } } }));
    const github = { GITHUB_API_URL: process.env.TESNA_URL!, GITHUB_REPOSITORY: "acme/shop", GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, TESNA_GITHUB_TOKEN: "ghs_test" };
    Object.assign(process.env, github);
    try {
      await stderrOf(() => assert.rejects(run(["prove"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /^No story to prove/.test(e.message)));
      process.env.TESNA_URL = "me:s3cret@tesna.invalid";
      await assert.rejects(run(["prove"]), (e: { code: number; message: string }) => e.code === EXIT.unreachable && e.message.startsWith("Can't reach Tesna at me:s3cret@tesna.invalid."));
      await mkdir(join(dir, "packages/web"), { recursive: true });
      process.chdir(join(dir, "packages/web"));
      await writeFile("tesna.yaml", "project: TES\n");
      await assert.rejects(run(["prove"]), /tesna\.yaml has no test command\./);
      await rm("tesna.yaml");
      await rm(join(dir, "tesna.yaml"));
      await assert.rejects(run(["prove"]), /No project\. Run `tesna init` first\./);
    } finally {
      for (const key of Object.keys(github)) delete process.env[key];
      process.env.TESNA_URL = github.GITHUB_API_URL;
      await rm(dirname(event), { recursive: true, force: true });
    }
    const posted = proveRequests.filter((r) => r.url?.startsWith("/repos/"));
    assert.deepEqual(posted.map((r) => `${r.method} ${r.url}`), Array(4).fill("POST /repos/acme/shop/statuses/abc1234def"));
    assert.deepEqual(JSON.parse(posted[0].body), {
      state: "error",
      context: "Tesna prove",
      description: "No story to prove. Pass keys (tesna prove TES-12), or name the story in the branch or a commit.",
    });
    assert.deepEqual(posted.slice(1).map((r) => JSON.parse(r.body)).map((b) => [b.context, b.description.split(". ")[0]]), [
      ["Tesna prove", "Can't reach Tesna at [address]"],
      ["Tesna prove (packages/web)", "tesna.yaml has no test command"],
      ["Tesna prove (packages/web)", "No project"],
    ]);
  });
});

test("prove --json keeps its shape and adds story titles", async () => {
  await provedRepo(async () => {
    let out = "";
    const err = await stderrOf(async () => {
      out = await capture(() => run(["prove", "--json"]));
    });
    assert.equal(err, "");
    const result = JSON.parse(out);
    assert.deepEqual(Object.keys(result), ["commit", "base", "stories", "ok", "verdicts", "flags"]);
    assert.equal(result.ok, false);
    assert.deepEqual(result.verdicts.map((v: { verdict: string }) => v.verdict), ["proven", "guard", "proven", "fails", "proves_nothing"]);
    assert.equal(result.verdicts[0].story_title, "Pay with a gift card");
    assert.deepEqual(result.flags, [{ kind: "assertions_removed", file: "old.test.js", detail: "1 assertion removed, 0 added" }]);
  });
});

test("in CI, a test that proves nothing is uploaded as skipped, so it never counts as proof", async () => {
  await provedRepo(async (_dir, uploads) => {
    process.env.TESNA_TOKEN = "tsn_test";
    process.env.GITHUB_OUTPUT = join(_dir, "outputs.txt");
    try {
      await stderrOf(() => capture(() => run(["prove", "--json"])));
      assert.match(await readFile(process.env.GITHUB_OUTPUT, "utf8"), /^proven=2\ntotal=4\nassumed=0\nguards=1\nuploaded=5\ncommit=[0-9a-f]{40}\n$/);
    } finally {
      process.env.TESNA_TOKEN = "tsp_test";
      delete process.env.GITHUB_OUTPUT;
    }
    assert.deepEqual(
      uploads[0].results.map((r) => [r.key, r.status, r.proof]),
      [
        ["tes-1.part", "passed", "proven"],
        ["tes-1.decimals", "passed", "guard"],
        ["tes-1.expired", "passed", "proven"],
        ["tes-1.full", "failed", "fails"],
        ["tes-1.zero", "skipped", "proves_nothing"],
      ],
    );
    assert.equal(uploads[0].results[4].message, "tesna prove: proves nothing: passes even without the change");
    assert.equal(uploads[0].results[1].message, undefined);
  });
});

test("in a keyless CI job, prove sends GitHub's token with the binding code on every request and uploads the same results", async () => {
  const asked: { audience: string | null; authorization: string | undefined }[] = [];
  const github = createServer((req, res) => {
    asked.push({ audience: new URL(req.url ?? "", "http://x").searchParams.get("audience"), authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ value: "eyJhbGciOiJSUzI1NiJ9.eyJmYWtlIjoxfQ.c2ln" }));
  });
  await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
  try {
    await provedRepo(async (_dir, uploads, artifacts) => {
      delete process.env.TESNA_TOKEN;
      Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}/token?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret", TESNA_BINDING: "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA" });
      let out = "";
      try {
        await stderrOf(async () => void (out = await capture(() => run(["prove"]))));
      } finally {
        for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING"]) delete process.env[key];
        process.env.TESNA_TOKEN = "tsp_test";
      }
      assert.deepEqual(
        uploads[0].results.map((r) => [r.key, r.status, r.proof]),
        [
          ["tes-1.part", "passed", "proven"],
          ["tes-1.decimals", "passed", "guard"],
          ["tes-1.expired", "passed", "proven"],
          ["tes-1.full", "failed", "fails"],
          ["tes-1.zero", "skipped", "proves_nothing"],
        ],
      );
      assert.equal(artifacts.length, 1);
      assert.ok(proveRequests.length >= 3);
      for (const sent of proveRequests) {
        assert.equal(sent.headers.authorization, "Bearer eyJhbGciOiJSUzI1NiJ9.eyJmYWtlIjoxfQ.c2ln", sent.url);
        assert.equal(sent.headers["x-tesna-binding"], "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA", sent.url);
      }
      assert.equal(asked.length, proveRequests.length);
      assert.ok(asked.every((a) => a.audience === process.env.TESNA_URL && a.authorization === "Bearer request-secret"));
      assert.match(out, /Uploaded 5 results for [0-9a-f]{7}\./);
      assert.doesNotMatch(out, /eyJhbGci|request-secret|Zm9vYmFy/);
    });
  } finally {
    github.close();
  }
});

test("prove --html writes a self-contained report and CI syncs commit-pinned HTML artifacts to Tesna", async () => {
  await provedRepo(async (dir, _uploads, artifacts) => {
    const htmlPath = join(dir, "reports", "proof.html");
    process.env.TESNA_TOKEN = "tsn_test";
    try {
      await stderrOf(() => capture(() => run(["prove", "--html", htmlPath, "--env", "iOS", "--json"])));
    } finally {
      process.env.TESNA_TOKEN = "tsp_test";
    }
    const localHtml = await readFile(htmlPath, "utf8");
    assert.match(localHtml, /^<!doctype html>/);
    assert.match(localHtml, /Pays in full/);
    assert.match(localHtml, /iOS/);
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].url, "/api/v1/stories/TES-1/artifacts");
    assert.equal(artifacts[0].identifier, "tesna-prove");
    assert.equal(artifacts[0].kind, "embedded_html");
    assert.equal(artifacts[0].proof, "fails");
    assert.equal(artifacts[0].environment, "iOS");
    assert.match(artifacts[0].commit_sha ?? "", /^[0-9a-f]{40}$/);
    assert.match(artifacts[0].body, /^<!doctype html>/);
  });
});

test("each story's uploaded report carries that story's own verdict, and none when only assumed test cases hold it up", async () => {
  const uploaded = async (assumed: string[]) => {
    let reports: (string | undefined)[][] = [];
    await provedRepo(async (_dir, _uploads, artifacts) => {
      process.env.TESNA_TOKEN = "tsn_test";
      try {
        await stderrOf(() => capture(() => run(["prove", "TES-1", "TES-2"])));
      } finally {
        process.env.TESNA_TOKEN = "tsp_test";
      }
      reports = artifacts.map((a) => [a.url.split("/")[4], a.proof, a.body.match(/<span class="chip \w+">([^<]*)<\/span>\s*<\/div>\s*<div class="meta">/)?.[1]]);
    }, assumed);
    return reports;
  };
  assert.deepEqual(await uploaded([]), [["TES-1", "fails", "fails"], ["TES-2", "proven", "Proven"]]);
  assert.deepEqual(await uploaded(["tes-1.part"]), [["TES-1", "fails", "fails"], ["TES-2", undefined, "not agreed yet"]]);
});

test("prove says which test cases are assumed, counts only the agreed ones, and judges, uploads and exits as before", async () => {
  const asked = async () => {
    let code = 0;
    const out = await capture(async () => (code = await run(["prove"])));
    const json = JSON.parse(await capture(() => run(["prove", "--json"])));
    return { code, out, json };
  };
  let plain: Awaited<ReturnType<typeof asked>> | undefined;
  let plainUploads: unknown;
  await provedRepo(async (_dir, uploads) => {
    process.env.TESNA_TOKEN = "tsn_test";
    try {
      await stderrOf(async () => void (plain = await asked()));
    } finally {
      process.env.TESNA_TOKEN = "tsp_test";
    }
    plainUploads = uploads[0];
  });
  await provedRepo(async (_dir, uploads) => {
    process.env.TESNA_TOKEN = "tsn_test";
    const out = await mkdtemp(join(tmpdir(), "tesna-assumed-"));
    process.env.GITHUB_OUTPUT = join(out, "outputs.txt");
    process.env.GITHUB_STEP_SUMMARY = join(out, "summary.md");
    try {
      let got: Awaited<ReturnType<typeof asked>> | undefined;
      await stderrOf(async () => void (got = await asked()));
      assert.equal(got!.code, plain!.code);
      assert.deepEqual(uploads[0], plainUploads);
      assert.deepEqual(got!.json.verdicts.map((v: { verdict: string }) => v.verdict), plain!.json.verdicts.map((v: { verdict: string }) => v.verdict));
      assert.deepEqual(got!.json.verdicts.map((v: { assumed?: boolean }) => v.assumed), [true, undefined, undefined, true, undefined]);
      assert.match(got!.out, /✓ proven \(assumed\) +Covers part of the order +failed 3\/3 → passed 3\/3/);
      assert.match(got!.out, /✗ fails \(assumed\) +Pays in full +failed → failed/);
      assert.match(got!.out, /✓ proven +Rejects an expired card +failed 3\/3 → passed 3\/3/);
      assert.match(got!.out, /\n1 of 2 agreed tests proven\.\n2 test cases are assumed: nobody has agreed them yet\. Once a person says they are right: tesna agree TES-1\n1 guard still passes\.\n\nNext:\n {2}1 proves nothing: .*\n {2}1 fails: fix the code, not the test case\n/);
      assert.match(await readFile(process.env.GITHUB_OUTPUT, "utf8"), /^proven=2\ntotal=4\nassumed=2\nguards=1\nuploaded=5\ncommit=[0-9a-f]{40}\n/);
      const markdown = await readFile(process.env.GITHUB_STEP_SUMMARY, "utf8");
      assert.match(markdown, /^### Tesna prove · 1 of 2 agreed test cases proven · 2 assumed, not agreed yet · 1 proves nothing · 1 fails · 1 guard still passes\n/);
      assert.match(markdown, /\| ✅ \| TES-1 Pay with a gift card \| Covers part of the order \| proven: fails without the change, passes with it \(failed 3\/3 → passed 3\/3\) \(assumed, not agreed yet\) \|/);
      assert.match(markdown, /2 test cases are assumed: nobody has agreed them yet\. Once a person says they are right: `tesna agree TES-1`\n/);
    } finally {
      process.env.TESNA_TOKEN = "tsp_test";
      delete process.env.GITHUB_OUTPUT;
      delete process.env.GITHUB_STEP_SUMMARY;
      await rm(out, { recursive: true, force: true });
    }
  }, ["tes-1.part", "tes-1.full"]);
});

const CHAT_DRAFT = {
  spec: "Gift cards",
  stories: [
    { key: "TES-12", title: "Pay with a gift card" },
    { key: "TES-13", title: "Check a card's balance" },
  ],
  agreed: 5,
  message: "Published Gift cards: 2 stories, 5 test cases agreed.",
};

test("agree publishes the pending draft, lists the stories and says what to run next", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ agree: CHAT_DRAFT }, { calls });
  try {
    await inRepo({ "tesna.yaml": "project: TES\n" }, async () => {
      const out = await capture(() => run(["agree"]));
      assert.equal(out, "Published Gift cards: 2 stories, 5 test cases agreed.\n\nTES-12  Pay with a gift card\nTES-13  Check a card's balance\n\nNext: tesna start TES-12\n");
      assert.deepEqual(calls.at(-1), { name: "agree", args: { project: "TES" } });
      await capture(() => run(["agree", "--spec", "Gift cards", "--project", "OTH"]));
      assert.deepEqual(calls.at(-1)?.args, { project: "OTH", spec: "Gift cards" });
      assert.deepEqual(JSON.parse(await capture(() => run(["agree", "--json"]))), CHAT_DRAFT);
    });
  } finally {
    server.close();
  }
});

const THREE_CASES = {
  test_cases: [
    { title: "Shows the balance", test_key: "tes-12.shows-the-balance" },
    { title: "Rejects an expired card", test_key: "tes-12.rejects-an-expired-card" },
    { title: "Keeps a zero total", test_key: "tes-12.keeps-a-zero-total" },
  ],
};
const AGREED = { story: "TES-12", agreed: [1, 3], already: [], assumed: [2], message: "Agreed 2 test cases of TES-12. 1 is still assumed." };

test("agree KEY agrees the assumed test cases and looks nothing up", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ agree: AGREED }, { calls });
  try {
    assert.equal(await capture(() => run(["agree", "TES-12"])), "Agreed 2 test cases of TES-12. 1 is still assumed.\n");
    assert.deepEqual(calls, [{ name: "agree", args: { story_key: "TES-12" } }]);
    assert.equal(JSON.parse(await capture(() => run(["agree", "TES-12", "--json"]))).story, "TES-12");
  } finally {
    server.close();
  }
});

test("agree KEY 1 3 turns the points into test keys, in the order tesna story prints them", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ agree: AGREED, get_story_test_cases: THREE_CASES }, { calls });
  try {
    await capture(() => run(["agree", "TES-12", "3", "1"]));
    assert.deepEqual(calls, [
      { name: "get_story_test_cases", args: { story_key: "TES-12" } },
      { name: "agree", args: { story_key: "TES-12", test_keys: ["tes-12.keeps-a-zero-total", "tes-12.shows-the-balance"] } },
    ]);
  } finally {
    server.close();
  }
});

test("agree KEY accepts test keys straight away, and mixes them with points", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ agree: AGREED, get_story_test_cases: THREE_CASES }, { calls });
  try {
    await capture(() => run(["agree", "TES-12", "tes-12.shows-the-balance", "tes-12.keeps-a-zero-total"]));
    assert.deepEqual(calls, [{ name: "agree", args: { story_key: "TES-12", test_keys: ["tes-12.shows-the-balance", "tes-12.keeps-a-zero-total"] } }]);
    calls.length = 0;
    await capture(() => run(["agree", "TES-12", "2", "tes-12.shows-the-balance"]));
    assert.deepEqual(calls.at(-1), { name: "agree", args: { story_key: "TES-12", test_keys: ["tes-12.rejects-an-expired-card", "tes-12.shows-the-balance"] } });
  } finally {
    server.close();
  }
});

test("a point outside the story's test cases is refused by the CLI, naming the range, before agree is called", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ agree: AGREED, get_story_test_cases: THREE_CASES }, { calls });
  try {
    for (const point of ["9", "0", "4"]) {
      await assert.rejects(run(["agree", "TES-12", "1", point]), (e: { code: number; message: string }) => e.code === EXIT.usage && /Test case \d+ doesn't exist: TES-12 has test cases 1 to 3/.test(e.message), point);
    }
    assert.equal(calls.filter((c) => c.name === "agree").length, 0);
  } finally {
    server.close();
  }
});

test("a test key made of digits is taken as a key, and refused when it could also be another test case's number", async () => {
  const calls: Call[] = [];
  const cases = { test_cases: [{ title: "A", test_key: "tes-12.a" }, { title: "B", test_key: "3" }, { title: "C", test_key: "4521" }] };
  const server = await fakeTesna({ agree: AGREED, get_story_test_cases: cases }, { calls });
  try {
    await capture(() => run(["agree", "TES-12", "4521", "1"]));
    assert.deepEqual(calls.at(-1), { name: "agree", args: { story_key: "TES-12", test_keys: ["4521", "tes-12.a"] } });
    await assert.rejects(run(["agree", "TES-12", "3"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /3 could mean test case 3 or the test case whose test key is 3/.test(e.message));
    assert.equal(calls.filter((c) => c.name === "agree").length, 1);
  } finally {
    server.close();
  }
});

test("a test case without a test key in the answer says to run tesna story first, and agree is not called", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ agree: AGREED, get_story_test_cases: { test_cases: [{ title: "Shows the balance", test_key: "tes-12.shows-the-balance" }, { title: "Rejects an expired card" }] } }, { calls });
  try {
    await assert.rejects(run(["agree", "TES-12", "1", "2"]), (e: { code: number; message: string }) => e.code === EXIT.failed && /Test case 2 of TES-12 has no test key\. Run `tesna story TES-12` first/.test(e.message));
    assert.equal(calls.filter((c) => c.name === "agree").length, 0);
  } finally {
    server.close();
  }
});

test("a point before the story key, or --spec with a story key, is a usage error before any request", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({}, { calls });
  try {
    for (const args of [["1", "3"], ["TES-12", "--spec", "Gift cards"]]) {
      await assert.rejects(run(["agree", ...args]), (e: { code: number }) => e.code === EXIT.usage, args.join(" "));
    }
    assert.equal(calls.length, 0);
  } finally {
    server.close();
  }
});

test("agree shows the server's refusal as is, and says plainly when the server is too old", async () => {
  let server = await fakeTesna({ agree: toolError("Agreeing from the chat is off for TES. Ask an admin to turn it on in Settings.") });
  try {
    await assert.rejects(run(["agree", "TES-12"]), (e: { code: number; message: string }) => e.code === EXIT.failed && e.message === "Agreeing from the chat is off for TES. Ask an admin to turn it on in Settings.");
  } finally {
    server.close();
  }
  server = await fakeTesna({ agree: unknownTool("agree") });
  try {
    await assert.rejects(run(["agree"]), (e: { code: number; message: string }) => e.code === EXIT.failed && e.message === "This Tesna doesn't support agreeing from the chat yet.");
  } finally {
    server.close();
  }
});

test("only the server's exact missing-tool text counts as an old server, not any refusal that mentions agree", async () => {
  for (const refusal of ['Spec "User agreement page" not found', "No such draft: agree it again after publishing"]) {
    const server = await fakeTesna({ agree: toolError(refusal) });
    try {
      await assert.rejects(run(["agree", "--spec", "User agreement page"]), (e: { code: number; message: string }) => e.code === EXIT.failed && e.message === refusal);
    } finally {
      server.close();
    }
  }
  const server = await fakeTesna({ create_project: toolError("Unsupported plan for create_project: upgrade to add projects") }, { projects: NO_PROJECTS });
  try {
    await inRepo({}, async () => {
      await assert.rejects(run(["init"]), (e: { code: number; message: string }) => e.message.startsWith("Unsupported plan for create_project: upgrade to add projects\nThis workspace has no projects yet."));
    });
  } finally {
    server.close();
  }
});

test("the help text lists agree, says a person has to ask for it, and lists --spec and --name", async () => {
  const help = await capture(() => run(["--help"]));
  assert.match(help, /agree \[KEY\] \[points\.\.\.\]/);
  assert.match(help, /A person has to ask\s+for\s+it/);
  for (const option of ["--spec", "--name"]) assert.match(help, new RegExp(option));
});

test("init puts the agree rule in the agent's file", () => {
  assert.match(AGENTS_SECTION, /When I agree test cases in this chat, record it with `npx @tesna-dev\/cli agree` \(a draft\) or `npx @tesna-dev\/cli agree <KEY> \[points\]` \(a story\)\. Only run it after I said so in this conversation, and tell me what you recorded\./);
});

test("story says who agreed each test case and where, or that it is only assumed", async () => {
  const server = await fakeTesna({
    get_story_context: { key: "TES-12", title: "Pay with a gift card", status: "todo" },
    get_story_test_cases: {
      test_cases: [
        { title: "Shows the balance", agreed: { by: "Ana", via: "web", at: "2026-12-10T09:30:00.000Z" }, assumed: false },
        { title: "Rejects an expired card", agreed: { by: "Ben", via: "chat", at: "2026-12-11T18:02:00.000Z" }, assumed: false },
        { title: "Keeps a zero total", agreed: null, assumed: true },
        { title: "Rounds to cents", agreed: null, assumed: false },
      ],
    },
  });
  try {
    const out = await capture(() => run(["story", "TES-12"]));
    assert.match(out, /1\. Shows the balance\n {3}Agreed by Ana in Tesna on 2026-12-10\n/);
    assert.match(out, /2\. Rejects an expired card\n {3}Agreed by Ben in the agent's chat on 2026-12-11\n/);
    assert.match(out, /3\. Keeps a zero total\n {3}Assumed: nobody has agreed it yet\n/);
    assert.match(out, /4\. Rounds to cents\n$/);
  } finally {
    server.close();
  }
});

test("story prints no agreement line for a server that sends no such fields", async () => {
  const server = await fakeTesna({
    get_story_context: { key: "TES-12", title: "Pay with a gift card" },
    get_story_test_cases: { test_cases: [{ title: "Shows the balance", test_key: "tes-12.shows-the-balance", steps: [] }] },
  });
  try {
    const out = await capture(() => run(["story", "TES-12"]));
    assert.doesNotMatch(out, /Agreed|Assumed/);
    assert.match(out, /1\. Shows the balance\n {3}Test key: tes-12\.shows-the-balance/);
  } finally {
    server.close();
  }
});

test("init says whether agreeing from the agent's chat is on for the project, with the link to change it", async () => {
  const workspace = { name: "Acme", slug: "acme", url: "https://app.tesna.dev/w/acme", role: "admin" };
  for (const [agree, expected] of [
    [false, /Agreeing from your agent's chat is off for Tesna[\s\S]*tesna agree is refused[\s\S]*https:\/\/app\.tesna\.dev\/w\/acme\/settings\/agents/],
    [true, /Agreeing from your agent's chat is on for Tesna[\s\S]*https:\/\/app\.tesna\.dev\/w\/acme\/settings\/agents/],
  ] as const) {
    const server = await fakeTesna({}, { projects: { projects: [{ key: "TES", name: "Tesna", agree_in_chat: agree }], workspace } });
    try {
      await inRepo({}, async () => {
        assert.match(await capture(() => run(["init"])), expected);
        assert.equal(JSON.parse(await capture(() => run(["init", "--json"]))).agree_in_chat, agree);
      });
    } finally {
      server.close();
    }
  }
  for (const projects of [
    { projects: [{ key: "TES", name: "Tesna" }], workspace },
    { projects: [{ key: "TES", name: "Tesna", agree_in_chat: true }], workspace: { ...workspace, role: undefined } },
  ]) {
    const server = await fakeTesna({}, { projects });
    try {
      await inRepo({}, async () => {
        assert.doesNotMatch(await capture(() => run(["init"])), /agent's chat/);
      });
    } finally {
      server.close();
    }
  }
});

test("init tells a member who is not an admin that only an owner or admin can agree, whatever the switch says", async () => {
  for (const agree of [true, false]) {
    const projects = { projects: [{ key: "TES", name: "Tesna", agree_in_chat: agree }], workspace: { name: "Acme", slug: "acme", url: "https://app.tesna.dev/w/acme", role: "member" } };
    const server = await fakeTesna({}, { projects });
    try {
      await inRepo({}, async () => {
        const out = await capture(() => run(["init"]));
        assert.match(out, /Only a workspace owner or admin can agree test cases/);
        assert.doesNotMatch(out, /is on for|is off for|settings\/agents/);
      });
    } finally {
      server.close();
    }
  }
});

test("init says how a project it has just created is set", async () => {
  const projects = { projects: [], workspace: { name: "Acme", slug: "acme", url: "https://app.tesna.dev/w/acme", role: "owner" } };
  const server = await fakeTesna({ create_project: { id: "p1", key: "GS", name: "Gift Shop", agree_in_chat: false } }, { projects });
  try {
    await inRepo({}, async () => {
      assert.match(await capture(() => run(["init", "--name", "Gift Shop"])), /Agreeing from your agent's chat is off for Gift Shop/);
    });
  } finally {
    server.close();
  }
});

const NO_PROJECTS = { projects: [] };

test("init creates the first project from --name and carries on with it", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ create_project: { id: "p1", key: "GS", name: "Gift Shop" } }, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }) }, async (dir) => {
      const out = await capture(() => run(["init", "--name", "Gift Shop"]));
      assert.deepEqual(calls, [{ name: "create_project", args: { name: "Gift Shop" } }]);
      assert.match(out, /^Created the project Gift Shop \(GS\)\.\nProject GS\. Wrote tesna\.yaml, AGENTS\.md\./);
      assert.match(await readFile(join(dir, "tesna.yaml"), "utf8"), /^project: GS\n/);
    });
  } finally {
    server.close();
  }
});

test("init without a terminal or --name names the first project after the folder", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ create_project: { id: "p1", key: "TCT", name: "x" } }, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({}, async (dir) => {
      await capture(() => run(["init"]));
      assert.deepEqual(calls, [{ name: "create_project", args: { name: basename(dir) } }]);
      assert.match(await readFile(join(dir, "tesna.yaml"), "utf8"), /^project: TCT\n/);
    });
  } finally {
    server.close();
  }
});

test("init --dry-run says which project it would create and creates nothing", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({}, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({}, async (dir) => {
      const out = await capture(() => run(["init", "--dry-run", "--name", "Gift Shop"]));
      assert.equal(calls.length, 0);
      assert.match(out, /^Would create the project "Gift Shop"\. Nothing was created \(--dry-run\)\.\nWould write tesna\.yaml, AGENTS\.md\. Nothing was written/);
      assert.equal(existsSync(join(dir, "tesna.yaml")), false);
      const body = JSON.parse(await capture(() => run(["init", "--dry-run", "--json"])));
      assert.equal(body.project, null);
      assert.equal(body.created, basename(dir));
    });
  } finally {
    server.close();
  }
});

test("init creates no project when --ci or --hooks can't go ahead", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ create_project: { id: "p1", key: "GS", name: "Gift Shop" } }, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({}, async (dir) => {
      await assert.rejects(run(["init", "--ci", "--name", "Gift Shop"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /needs a git repository/.test(e.message));
      await mkdir(join(dir, ".claude"));
      await writeFile(join(dir, ".claude", "settings.json"), "[1]");
      await assert.rejects(run(["init", "--hooks", "--name", "Gift Shop"]));
      assert.deepEqual(calls, []);
      assert.equal(existsSync(join(dir, "tesna.yaml")), false);
    });
  } finally {
    server.close();
  }
});

test("when the server refuses to create a project, init gives its reason and points to the web app", async () => {
  for (const [answer, reason] of [
    [toolError("Only admins can create projects."), "Only admins can create projects."],
    [unknownTool("create_project"), "This Tesna can't create projects from the CLI yet."],
  ] as const) {
    const server = await fakeTesna({ create_project: answer }, { projects: NO_PROJECTS });
    try {
      await inRepo({}, async (dir) => {
        await assert.rejects(
          run(["init"]),
          (e: { code: number; message: string }) => e.code === EXIT.failed && e.message.startsWith(`${reason}\nThis workspace has no projects yet. Create one at http://127.0.0.1:`) && /then run `tesna init` again\.$/.test(e.message),
        );
        assert.equal(existsSync(join(dir, "tesna.yaml")), false);
      });
    } finally {
      server.close();
    }
  }
});

test("when the project was created but its key is missing, init says so and does not send you to create another", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ create_project: { id: "p1", name: "Gift Shop" } }, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({}, async (dir) => {
      await assert.rejects(
        run(["init", "--name", "Gift Shop"]),
        (e: { code: number; message: string }) =>
          e.code === EXIT.failed && e.message === "Tesna created the project but didn't say its key. Run `tesna init` again to pick it up: don't create another." && !/no projects yet/.test(e.message),
      );
      assert.equal(calls.length, 1);
      assert.equal(existsSync(join(dir, "tesna.yaml")), false);
    });
  } finally {
    server.close();
  }
});

test("init --project in a workspace without projects does not create one behind your back", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({}, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({}, async () => {
      await assert.rejects(run(["init", "--project", "TES"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /doesn't have the project TES/.test(e.message));
      assert.equal(calls.length, 0);
    });
  } finally {
    server.close();
  }
});

test("init in a repo whose tesna.yaml names a project refuses in an empty workspace and changes nothing", async () => {
  const calls: Call[] = [];
  const server = await fakeTesna({ create_project: { id: "p1", key: "NEW", name: "x" } }, { projects: NO_PROJECTS, calls });
  try {
    await inRepo({ "tesna.yaml": "project: TES\ntest: npm test\n" }, async (dir) => {
      await assert.rejects(run(["init"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /workspace doesn't have the project TES.*another workspace/.test(e.message));
      assert.equal(calls.length, 0);
      assert.equal(await readFile(join(dir, "tesna.yaml"), "utf8"), "project: TES\ntest: npm test\n");
      assert.equal(existsSync(join(dir, "AGENTS.md")), false);
    });
  } finally {
    server.close();
  }
});

test("the first project is named after the repository: its origin remote, else the folder holding the shared git directory, else the folder", async () => {
  const server = await fakeTesna({}, { projects: NO_PROJECTS });
  const nameIn = async () => JSON.parse(await capture(() => run(["init", "--dry-run", "--json"]))).created;
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, stdio: "ignore" });
  try {
    for (const [remote, name] of [["https://github.com/acme/gift-shop.git", "gift-shop"], ["git@github.com:acme/gift-shop.git", "gift-shop"], ["https://github.com/acme/gift-shop/", "gift-shop"], ["ssh://git@host:2222/acme/gift-shop", "gift-shop"]]) {
      await inRepo({}, async (dir) => {
        git(dir, "init", "-q", "-b", "main");
        git(dir, "remote", "add", "origin", remote);
        assert.equal(await nameIn(), name, remote);
      });
    }
    await inRepo({}, async (root) => {
      const main = join(root, "gift-main");
      await mkdir(main);
      git(main, "init", "-q", "-b", "main");
      git(main, "commit", "-q", "--allow-empty", "-m", "x");
      git(main, "worktree", "add", "-q", join(root, "fix-abc"));
      process.chdir(join(root, "fix-abc"));
      assert.equal(await nameIn(), "gift-main");
    });
    await inRepo({}, async (dir) => {
      assert.equal(await nameIn(), basename(dir));
    });
  } finally {
    server.close();
  }
});

test("the CI key link names the repository, not the worktree folder", async () => {
  const server = await fakeTesna({}, { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace: WORKSPACE } });
  try {
    await inRepo({}, async (root) => {
      const main = join(root, "gift-main");
      await mkdir(main);
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: main, stdio: "ignore" });
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "x");
      git("worktree", "add", "-q", join(root, "fix-abc"));
      process.chdir(join(root, "fix-abc"));
      const body = JSON.parse(await capture(() => run(["init", "--dry-run", "--json"])));
      assert.match(body.keyLink, /&name=gift-main$/);
    });
  } finally {
    server.close();
  }
});

const WORKSPACE = { name: "Acme", slug: "acme", url: "https://app.example.test/acme" };

test("init --ci links to the prefilled CI key dialog when the server names the workspace, and keeps the two steps when it doesn't", async () => {
  let server = await fakeTesna({}, { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace: WORKSPACE } });
  try {
    await inRepo({}, async (root) => {
      const dir = join(root, "my app");
      await mkdir(dir);
      process.chdir(dir);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      const out = await capture(() => run(["init", "--ci", "--repository", "acme/shop"]));
      assert.match(out, /It needs a CI key:\n {2}Create the CI key: https:\/\/app\.example\.test\/acme\/settings\/api-keys\?new=ci&name=my%20app\n {2}Store it as a repository secret: {2}gh secret set TESNA_TOKEN\n/);
      assert.doesNotMatch(out, /1\. Create one/);
    });
  } finally {
    server.close();
  }
  server = await fakeTesna();
  try {
    await inRepo({}, async (dir) => {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      const out = await capture(() => run(["init", "--ci", "--repository", "acme/shop"]));
      assert.match(out, /1\. Create one in Tesna under Settings > API keys[\s\S]*2\. Store it as a repository secret: {2}gh secret set TESNA_TOKEN/);
      assert.doesNotMatch(out, /Create the CI key/);
    });
  } finally {
    server.close();
  }
});

test("doctor links to the prefilled CI key dialog when the TESNA_TOKEN secret is missing", async () => {
  const bin = await mkdtemp(join(tmpdir(), "tesna-cli-gh-"));
  await writeFile(join(bin, "gh"), "#!/bin/sh\necho OTHER_SECRET\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    for (const workspace of [WORKSPACE, undefined]) {
      const server = await fakeTesna({}, { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace } });
      try {
        await inRepo({}, async (dir) => {
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
          execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/app.git"], { cwd: dir });
          await capture(() => run(["init", "--ci"]));
          const out = await capture(() => run(["doctor"]));
          assert.match(out, /! No TESNA_TOKEN among the repository's secrets\n/);
          if (workspace) assert.match(out, new RegExp(`Create the CI key: ${WORKSPACE.url.replace(/[./]/g, "\\$&")}/settings/api-keys\\?new=ci&name=app\\n {4}Store it as a repository secret: {2}gh secret set TESNA_TOKEN`));
          else assert.match(out, /create a CI key in Tesna \(Settings > API keys\), then gh secret set TESNA_TOKEN/);
        });
      } finally {
        server.close();
      }
    }
  } finally {
    process.env.PATH = path;
    await rm(bin, { recursive: true, force: true });
  }
});
