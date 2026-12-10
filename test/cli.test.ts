import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENTS_SECTION, EXIT, run, withAgentsSection } from "../src/cli.ts";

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

async function fakeTesna(tools: Record<string, unknown> = {}) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const reply = (data: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.url === "/api/v1/projects") return reply({ projects: [{ key: "TES", name: "Tesna" }] });
      const name = JSON.parse(body).params.name;
      reply({ result: { content: [{ type: "text", text: JSON.stringify(tools[name] ?? {}) }] } });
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
  for (const option of ["--json", "--project", "--base", "--env", "--framework", "--help", "--version"]) assert.match(help, new RegExp(option));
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
