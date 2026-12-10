import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT, run, STOP_HOOK, withStopHook } from "../src/cli.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_")) delete process.env[key];

type Cases = Record<string, { title: string; test_key: string | null }[]>;

const GIFT: Cases = {
  "TES-12": [
    { title: "Shows the balance", test_key: "tes-12.shows-the-balance" },
    { title: "Rejects an expired card", test_key: "tes-12.rejects-an-expired-card" },
    { title: "Applies the discount", test_key: "tes-12.applies-the-discount" },
  ],
};

const RUNNER = `import { readFileSync, writeFileSync } from "node:fs";
const [out, ...files] = process.argv.slice(2);
const cases = files.flatMap((f) => readFileSync(f, "utf8").split("\\n").filter(Boolean)).map((line) => {
  const [state, name] = line.split(" ");
  return state === "fail" ? \`<testcase name="\${name}"><failure>x</failure></testcase>\` : \`<testcase name="\${name}"/>\`;
});
writeFileSync(out, \`<testsuite>\${cases.join("")}</testsuite>\`);
`;

const BASE_FILES = { "tesna.yaml": "project: TES\ntest: node run.mjs {junit} {files}\n", "run.mjs": RUNNER };
const BIN = fileURLToPath(new URL("../src/bin.ts", import.meta.url));

async function fakeTesna(cases: Cases = GIFT) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    const reply = (status: number, data: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (req.url === "/api/v1/projects") return reply(200, { projects: [{ key: "TES", name: "Tesna" }] });
    const m = req.url?.match(/^\/api\/v1\/stories\/([^/]+)\/test-cases$/);
    const list = m && cases[decodeURIComponent(m[1])];
    return list ? reply(200, { test_cases: list }) : reply(404, { error: "No such story" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TESNA_URL = url;
  process.env.TESNA_TOKEN = "tsp_test";
  return { server, url, hits };
}

async function inRepo(files: Record<string, string>, fn: (dir: string) => Promise<void>, branch = "tes-12-gift", mainFiles: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-check-test-"));
  const cwd = process.cwd();
  process.env.XDG_CONFIG_HOME = join(dir, ".config");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  const put = async (all: Record<string, string>) => {
    for (const [name, text] of Object.entries(all)) {
      await mkdir(join(dir, name, ".."), { recursive: true });
      await writeFile(join(dir, name), text);
    }
  };
  await put({ "README.md": "x\n", ...mainFiles });
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", branch);
  await put(files);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "setup");
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
}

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

async function check(args: string[]) {
  let code = -1;
  const out = await capture(async () => {
    code = await run(["check", ...args]);
  });
  return { code, out };
}

function hook(dir: string, input: unknown, url = process.env.TESNA_URL ?? "") {
  return new Promise<{ code: number; stdout: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [BIN, "check", "--hook"],
      { cwd: dir, env: { ...process.env, TESNA_URL: url, TESNA_TOKEN: "tsp_test", XDG_CONFIG_HOME: join(dir, ".config") } },
      (error, stdout) => resolve({ code: error ? Number((error as { code?: number }).code) : 0, stdout }),
    );
    child.stdin?.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

const PASS_FAIL = "pass tes-12.shows-the-balance\nfail tes-12.rejects-an-expired-card\n";

test("check lists only what is failing or has no test yet, and exits 1", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async () => {
      const { code, out } = await check([]);
      assert.equal(code, EXIT.failed);
      assert.match(out, /✗ TES-12 {2}Rejects an expired card\n {4}tes-12\.rejects-an-expired-card: failing/);
      assert.match(out, /· TES-12 {2}Applies the discount\n {4}tes-12\.applies-the-discount: no test yet/);
      assert.doesNotMatch(out, /Shows the balance/);
      assert.match(out, /1 of 3 test cases have a passing test\. Fix the rest, then run: npx @tesna-dev\/cli check TES-12/);
    });
  } finally {
    server.close();
  }
});

test("check exits 0 when every test case has a passing test and points to prove", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": "pass tes-12.shows-the-balance\npass tes-12.rejects-an-expired-card\npass tes-12.applies-the-discount\n" }, async () => {
      const { code, out } = await check(["TES-12"]);
      assert.equal(code, EXIT.ok);
      assert.match(out, /All 3 test cases of TES-12 have a passing test\. Before you open a pull request: npx @tesna-dev\/cli prove TES-12/);
    });
  } finally {
    server.close();
  }
});

test("check picks up a test file that is not committed yet, and --json lists every case", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo(BASE_FILES, async (dir) => {
      assert.equal((await check([])).code, EXIT.failed);
      await writeFile(join(dir, "gift.test.js"), "pass tes-12.shows-the-balance\npass tes-12.rejects-an-expired-card\npass tes-12.applies-the-discount\n");
      const { code, out } = await check(["--json"]);
      assert.equal(code, EXIT.ok);
      const body = JSON.parse(out);
      assert.equal(body.ok, true);
      assert.equal(body.passing, 3);
      assert.deepEqual(body.cases.map((c: { status: string }) => c.status), ["passing", "passing", "passing"]);
    });
  } finally {
    server.close();
  }
});

test("a failing test that is only in the working tree is reported as failing in --json", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo(BASE_FILES, async (dir) => {
      await writeFile(join(dir, "gift.test.js"), PASS_FAIL);
      const body = JSON.parse((await check(["--json"])).out);
      assert.deepEqual(body.cases.map((c: { status: string }) => c.status), ["passing", "failing", "missing"]);
      assert.equal(body.ok, false);
    });
  } finally {
    server.close();
  }
});

test("check says there is nothing to check when no story is named, without calling Tesna", async () => {
  const { server, hits } = await fakeTesna();
  try {
    await inRepo(BASE_FILES, async () => {
      const { code, out } = await check([]);
      assert.equal(code, EXIT.ok);
      assert.match(out, /No story to check/);
      assert.equal(hits.length, 0);
    }, "feature");
  } finally {
    server.close();
  }
});

test("check exits 3 when Tesna is unreachable", async () => {
  process.env.TESNA_TOKEN = "tsp_test";
  process.env.TESNA_URL = "http://127.0.0.1:9";
  await inRepo(BASE_FILES, async () => {
    await assert.rejects(run(["check"]), (e: { code: number }) => e.code === EXIT.unreachable);
  });
});

test("the Stop hook blocks with a reason that names each failing or missing test case", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      const { code, stdout } = await hook(dir, { hook_event_name: "Stop", stop_hook_active: false, cwd: dir });
      assert.equal(code, 0);
      const body = JSON.parse(stdout);
      assert.equal(body.decision, "block");
      assert.match(body.reason, /before you call TES-12 done, 2 of 3 agreed test cases have no passing test yet/);
      assert.match(body.reason, /If you only answered a question or are waiting for the user, say so and stop/);
      assert.match(body.reason, /tes-12\.rejects-an-expired-card\): failing/);
      assert.match(body.reason, /tes-12\.applies-the-discount\): no test yet/);
      assert.doesNotMatch(body.reason, /shows-the-balance/);
      assert.match(body.reason, /npx @tesna-dev\/cli check TES-12/);
      assert.deepEqual(Object.keys(body).sort(), ["decision", "reason"]);
    });
  } finally {
    server.close();
  }
});

test("the Stop hook stays silent when every test case has a passing test", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": "pass tes-12.shows-the-balance\npass tes-12.rejects-an-expired-card\npass tes-12.applies-the-discount\n" }, async (dir) => {
      assert.deepEqual(await hook(dir, { stop_hook_active: false }), { code: 0, stdout: "" });
    });
  } finally {
    server.close();
  }
});

test("the Stop hook never blocks again when stop_hook_active is true, and does not call Tesna", async () => {
  const { server, hits } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      assert.deepEqual(await hook(dir, { stop_hook_active: true }), { code: 0, stdout: "" });
      assert.equal(hits.length, 0);
    });
  } finally {
    server.close();
  }
});

test("the Stop hook never blocks when Tesna is unreachable", async () => {
  await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
    assert.deepEqual(await hook(dir, { stop_hook_active: false }, "http://127.0.0.1:9"), { code: 0, stdout: "" });
  });
});

test("the Stop hook never blocks on input it cannot read", async () => {
  const { server } = await fakeTesna({});
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      assert.deepEqual(await hook(dir, "null"), { code: 0, stdout: "" });
    });
  } finally {
    server.close();
  }
});

test("the Stop hook is silent and makes no network call without tesna.yaml", async () => {
  const { server, hits } = await fakeTesna();
  try {
    await inRepo({ "gift.test.js": PASS_FAIL }, async (dir) => {
      assert.deepEqual(await hook(dir, { stop_hook_active: false }), { code: 0, stdout: "" });
      assert.equal(hits.length, 0);
    });
  } finally {
    server.close();
  }
});

test("the Stop hook is silent on a story branch where nothing has changed yet", async () => {
  const { server, hits } = await fakeTesna();
  try {
    await inRepo({}, async (dir) => {
      assert.deepEqual(await hook(dir, { stop_hook_active: false }), { code: 0, stdout: "" });
      assert.equal(hits.length, 0);
    }, "tes-12-gift", BASE_FILES);
  } finally {
    server.close();
  }
});

test("init adds the Stop hook only with --hooks, creating the file or merging into it, once", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ "package.json": "{}" }, async (dir) => {
      const file = join(dir, ".claude", "settings.json");
      await capture(() => run(["init"]));
      await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });

      const out = await capture(() => run(["init", "--hooks"]));
      assert.match(out, /Added a Stop hook to \.claude\/settings\.json/);
      const created = JSON.parse(await readFile(file, "utf8"));
      assert.deepEqual(created, { hooks: { Stop: [{ hooks: [{ type: "command", command: STOP_HOOK, timeout: 300 }] }] } });

      const again = await capture(() => run(["init", "--hooks"]));
      assert.match(again, /already has the Tesna Stop hook/);
      assert.deepEqual(JSON.parse(await readFile(file, "utf8")), created);
    });
    await inRepo({ "package.json": "{}" }, async (dir) => {
      const file = join(dir, ".claude", "settings.json");
      await mkdir(join(dir, ".claude"));
      await writeFile(file, JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }], PreToolUse: [] } }));
      await capture(() => run(["init", "--hooks"]));
      const merged = JSON.parse(await readFile(file, "utf8"));
      assert.deepEqual(merged.permissions, { allow: ["Bash(ls)"] });
      assert.deepEqual(merged.hooks.PreToolUse, []);
      assert.deepEqual(merged.hooks.Stop.map((g: { hooks: { command: string }[] }) => g.hooks[0].command), ["echo hi", STOP_HOOK]);
      const text = await readFile(file, "utf8");
      await capture(() => run(["init", "--hooks"]));
      assert.equal(await readFile(file, "utf8"), text);
    });
  } finally {
    server.close();
  }
});

test("--hooks never overwrites a settings file it cannot read", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ".claude/settings.json": "{ not json" }, async (dir) => {
      await assert.rejects(run(["init", "--hooks"]), (e: { code: number }) => e.code === EXIT.usage);
      assert.equal(await readFile(join(dir, ".claude", "settings.json"), "utf8"), "{ not json");
    });
  } finally {
    server.close();
  }
});

test("withStopHook starts from nothing and leaves an up-to-date file alone", () => {
  const once = withStopHook("");
  assert.ok(once);
  assert.equal(withStopHook(once), null);
});
