import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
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
  if (state === "error") return \`<testcase name="\${name}"><error message="nothing answered"/></testcase>\`;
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

function hook(dir: string, input: unknown, url = process.env.TESNA_URL ?? "", env: Record<string, string> = { XDG_CONFIG_HOME: join(dir, ".config") }) {
  return new Promise<{ code: number; stdout: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [BIN, "check", "--hook"],
      { cwd: dir, timeout: 30000, env: { ...process.env, TESNA_URL: url, TESNA_TOKEN: "tsp_test", ...env } },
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

test("check and the Stop hook run the test command as the user wrote it: no reporter, no script in NODE_OPTIONS, no pytest option", async () => {
  const { server } = await fakeTesna();
  const probe = `import { readFileSync, writeFileSync } from "node:fs";\nconst [out, ...files] = process.argv.slice(2);\nconst e = process.env;\nwriteFileSync("env.json", JSON.stringify({ options: e.NODE_OPTIONS ?? null, reporter: e.PW_TEST_REPORTER ?? null, notes: e.TESNA_PLAYWRIGHT_UNHANDLED ?? null, pytest: e.PYTEST_ADDOPTS ?? null }));\nwriteFileSync(out, \`<testsuite>\${files.flatMap((f) => readFileSync(f, "utf8").split("\\n").filter(Boolean)).map((l) => \`<testcase name="\${l.split(" ")[1]}"/>\`).join("")}</testsuite>\`);\n`;
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--max-old-space-size=4096";
  try {
    await inRepo({ "tesna.yaml": "project: TES\ntest: node probe.mjs {junit} {files}\n", "probe.mjs": probe, "gift.test.js": PASS_FAIL }, async (dir) => {
      await check([]);
      const seen = () => readFile(join(dir, "env.json"), "utf8").then(JSON.parse);
      assert.deepEqual(await seen(), { options: "--max-old-space-size=4096", reporter: null, notes: null, pytest: null });
      await rm(join(dir, "env.json"));
      await hook(dir, { hook_event_name: "Stop", stop_hook_active: false, cwd: dir });
      assert.deepEqual(await seen(), { options: "--max-old-space-size=4096", reporter: null, notes: null, pytest: null });
    });
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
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

test("a test that errors is reported as failing, not as missing", async () => {
  const { server } = await fakeTesna();
  try {
    for (const command of ["node run.mjs {junit} {files}", "RUNNER=vitest node run.mjs {junit} {files}"]) {
      await inRepo({ "tesna.yaml": `project: TES\ntest: ${command}\n`, "run.mjs": RUNNER }, async (dir) => {
        await writeFile(join(dir, "gift.test.js"), "pass tes-12.shows-the-balance\nerror tes-12.rejects-an-expired-card\n");
        const body = JSON.parse((await check(["--json"])).out);
        assert.deepEqual(body.cases.map((c: { status: string }) => c.status), ["passing", "failing", "missing"], command);
      });
    }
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
      assert.match(body.reason, /before you call TES-12 done, 2 of 3 test cases have no passing test yet/);
      assert.match(body.reason, /If you only answered a question or are waiting for the user, or the person told you to stop or not to write tests, say so and stop: this check will not ask again right away\./);
      assert.doesNotMatch(body.reason, /try \d of/);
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

const SESSION_A = "11111111-aaaa-4aaa-8aaa-111111111111";
const SESSION_B = "22222222-bbbb-4bbb-8bbb-222222222222";
const stop = (session: string, extra: Record<string, unknown> = {}, active = true) => ({ hook_event_name: "Stop", session_id: session, stop_hook_active: active, ...extra });
const reasonOf = (out: { stdout: string }) => (out.stdout ? (JSON.parse(out.stdout) as { reason: string }).reason : "");
const holdsIn = async (dir: string) => readdir(join(dir, ".config", "tesna", "holds")).catch(() => [] as string[]);

test("the Stop hook sends the agent back three times, says which try it is, then lets every later stop through", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      const reasons: string[] = [];
      for (let i = 0; i < 12; i++) reasons.push(reasonOf(await hook(dir, stop(SESSION_A, {}, i === 0))));
      const blocked = reasons.filter(Boolean);
      assert.equal(blocked.length, 3);
      assert.deepEqual(reasons.map(Boolean), [true, true, true, ...Array(9).fill(false)]);
      assert.match(blocked[0], /2 of 3 test cases have no passing test yet\. This is try 1 of 3\./);
      assert.match(blocked[0], /sends you back 2 more times at most/);
      assert.match(blocked[1], /This is try 2 of 3\./);
      assert.match(blocked[1], /sends you back one more time at most/);
      assert.match(blocked[2], /^Tesna: stopping with TES-12 unproven after 3 tries\. 2 of 3 test cases have no passing test yet\./);
      assert.match(blocked[2], /tes-12\.rejects-an-expired-card\): failing/);
      assert.match(blocked[2], /Tesna will let your next stop through\. The pull request check still decides\./);
      assert.match(blocked[2], /Tell the person which agreed test case still has no passing test, and why\./);
      assert.doesNotMatch(blocked.join("\n"), /gate/i);
    });
  } finally {
    server.close();
  }
});

test("two Claude Code sessions in one repository count their own tries", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      for (let i = 0; i < 3; i++) assert.ok(reasonOf(await hook(dir, stop(SESSION_A))));
      assert.equal(reasonOf(await hook(dir, stop(SESSION_A))), "");
      assert.match(reasonOf(await hook(dir, stop(SESSION_B, {}, false))), /This is try 1 of 3\./);
      assert.match(reasonOf(await hook(dir, stop(SESSION_B))), /This is try 2 of 3\./);
      assert.equal(reasonOf(await hook(dir, stop(SESSION_A))), "");
      assert.deepEqual((await holdsIn(dir)).sort(), [`${SESSION_A}.json`, `${SESSION_B}.json`]);
    });
  } finally {
    server.close();
  }
});

test("fewer open test cases than ever before starts the count again; the same or more does not", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": "fail tes-12.shows-the-balance\nfail tes-12.rejects-an-expired-card\nfail tes-12.applies-the-discount\n" }, async (dir) => {
      const file = join(dir, "gift.test.js");
      assert.match(reasonOf(await hook(dir, stop(SESSION_A, {}, false))), /3 of 3 .* try 1 of 3/);
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /3 of 3 .* try 2 of 3/);
      await writeFile(file, "pass tes-12.shows-the-balance\nfail tes-12.rejects-an-expired-card\nfail tes-12.applies-the-discount\n");
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /2 of 3 .* try 1 of 3/);
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /try 2 of 3/);
      await writeFile(file, "fail tes-12.shows-the-balance\nfail tes-12.rejects-an-expired-card\nfail tes-12.applies-the-discount\n");
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /after 3 tries\. 3 of 3/);
      assert.equal(reasonOf(await hook(dir, stop(SESSION_A))), "");
    });
  } finally {
    server.close();
  }
});

test("a pass forgets the count, so a later failure in the same session is held again", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      const file = join(dir, "gift.test.js");
      for (let i = 0; i < 3; i++) assert.ok(reasonOf(await hook(dir, stop(SESSION_A))));
      assert.equal(reasonOf(await hook(dir, stop(SESSION_A))), "");
      await writeFile(file, "pass tes-12.shows-the-balance\npass tes-12.rejects-an-expired-card\npass tes-12.applies-the-discount\n");
      assert.equal(reasonOf(await hook(dir, stop(SESSION_A))), "");
      assert.deepEqual(await holdsIn(dir), []);
      await writeFile(file, PASS_FAIL);
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /try 1 of 3/);
    });
  } finally {
    server.close();
  }
});

test("the count lives outside the repository and old counts are swept away", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      const holds = join(dir, ".config", "tesna", "holds");
      await mkdir(holds, { recursive: true });
      const stale = join(holds, "old-session.json");
      await writeFile(stale, "{}");
      const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
      await utimes(stale, old, old);
      assert.ok(reasonOf(await hook(dir, stop(SESSION_A, {}, false))));
      assert.deepEqual(await holdsIn(dir), [`${SESSION_A}.json`]);
      assert.equal(execFileSync("git", ["status", "--porcelain", "--", "."], { cwd: dir, encoding: "utf8" }).includes("holds"), false);
    });
  } finally {
    server.close();
  }
});

test("after the last try has been given, progress does not hold the agent again", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": "fail tes-12.shows-the-balance\nfail tes-12.rejects-an-expired-card\nfail tes-12.applies-the-discount\n" }, async (dir) => {
      const file = join(dir, "gift.test.js");
      assert.match(reasonOf(await hook(dir, stop(SESSION_A, {}, false))), /try 1 of 3/);
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /try 2 of 3/);
      assert.match(reasonOf(await hook(dir, stop(SESSION_A))), /This was the last try: Tesna will let your next stop through\./);
      await writeFile(file, "pass tes-12.shows-the-balance\nfail tes-12.rejects-an-expired-card\nfail tes-12.applies-the-discount\n");
      assert.deepEqual(await hook(dir, stop(SESSION_A)), { code: 0, stdout: "" });
      await writeFile(file, "pass tes-12.shows-the-balance\npass tes-12.rejects-an-expired-card\nfail tes-12.applies-the-discount\n");
      assert.deepEqual(await hook(dir, stop(SESSION_A)), { code: 0, stdout: "" });
      assert.match(reasonOf(await hook(dir, stop(SESSION_B, {}, false))), /1 of 3 .* try 1 of 3/);
    });
  } finally {
    server.close();
  }
});

test("what the person said is never read: the agent decides, and the hook never opens the transcript", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      const transcript = join(dir, "..", `${SESSION_A}.jsonl`);
      const said = (text: string) => writeFile(transcript, `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`);
      for (const text of ["do not write any tests", "there are no tests for this yet, add them", "stop here", "that's enough refactoring, now write the tests"]) {
        await said(text);
        const reason = reasonOf(await hook(dir, stop(`${SESSION_A}-${text.length}`, { transcript_path: transcript }, false)));
        assert.match(reason, /try 1 of 3/);
        assert.match(reason, /the person told you to stop or not to write tests, say so and stop/);
      }
      const fifo = join(dir, "..", `${SESSION_B}.fifo`);
      await rm(fifo, { force: true });
      execFileSync("mkfifo", [fifo]);
      assert.match(reasonOf(await hook(dir, stop(SESSION_B, { transcript_path: fifo }, false))), /try 1 of 3/);
      assert.match(reasonOf(await hook(dir, stop(SESSION_B, { transcript_path: dir }))), /try 2 of 3/);
      await rm(transcript, { force: true });
      await rm(fifo, { force: true });
    });
  } finally {
    server.close();
  }
});

test("state is only kept under an absolute base folder, never in the repository", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      const status = () => execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir, encoding: "utf8" });
      for (const env of [{ XDG_CONFIG_HOME: ".cfg" }, { XDG_CONFIG_HOME: "", HOME: "" }, { XDG_CONFIG_HOME: "", HOME: "relative-home" }]) {
        assert.match(reasonOf(await hook(dir, stop(SESSION_A, {}, false), undefined, env)), /will not ask again right away/);
        assert.equal(reasonOf(await hook(dir, stop(SESSION_A), undefined, env)), "");
        assert.equal(status(), "");
        assert.deepEqual(await holdsIn(dir), []);
      }
    });
  } finally {
    server.close();
  }
});

test("with no session id, or counts that cannot be saved, the Stop hook holds once as before and never twice in a row", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      assert.match(reasonOf(await hook(dir, { stop_hook_active: false })), /will not ask again right away/);
      assert.equal(reasonOf(await hook(dir, { stop_hook_active: true })), "");
      assert.equal(reasonOf(await hook(dir, { stop_hook_active: true, session_id: "../../etc" })), "");
      assert.match(reasonOf(await hook(dir, { stop_hook_active: false, session_id: "../../etc" })), /will not ask again right away/);
      await writeFile(join(dir, ".config"), "a file, so nothing can be saved under it");
      assert.match(reasonOf(await hook(dir, stop(SESSION_A, {}, false))), /will not ask again right away/);
      assert.equal(reasonOf(await hook(dir, stop(SESSION_A))), "");
    });
  } finally {
    server.close();
  }
});

test("the Stop hook stays silent and keeps no count when Tesna cannot be reached", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      for (let i = 0; i < 5; i++) assert.deepEqual(await hook(dir, stop(SESSION_A, {}, i === 0), "http://127.0.0.1:9"), { code: 0, stdout: "" });
      assert.deepEqual(await holdsIn(dir), []);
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

test("the Stop hook never blocks on input it cannot read, or that is not a Stop event it knows", async () => {
  const { server, hits } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      for (const input of ["null", "abc", "", "[1]", "{}", '{"stop_hook_active":"no"}']) {
        assert.deepEqual(await hook(dir, input), { code: 0, stdout: "" }, input);
      }
      assert.deepEqual(hits, []);
      assert.match((await hook(dir, { stop_hook_active: false })).stdout, /"decision":"block"/);
    });
  } finally {
    server.close();
  }
});

test("a key in a commit message that is not a story does not switch the check off", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ ...BASE_FILES, "gift.test.js": PASS_FAIL }, async (dir) => {
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "see TES-404 for background"], { cwd: dir });
      const blocked = JSON.parse((await hook(dir, { stop_hook_active: false })).stdout);
      assert.match(blocked.reason, /before you call TES-12 done, 2 of 3 test cases have/);
      assert.doesNotMatch(blocked.reason, /TES-404/);
      const listed = await check([]);
      assert.equal(listed.code, EXIT.failed);
      assert.match(listed.out, /check TES-12\n$/);
      await assert.rejects(run(["check", "TES-404"]), (e: { code: number; message: string }) => e.code === EXIT.failed && /TES-404/.test(e.message));
    });
  } finally {
    server.close();
  }
});

test("a test that already exists and was not changed on the branch still counts", async () => {
  const { server } = await fakeTesna();
  const existing = "pass tes-12.shows-the-balance\npass tes-12.rejects-an-expired-card\npass tes-12.applies-the-discount\n";
  try {
    await inRepo(
      { "gift.js": "export const code = 1;\n" },
      async (dir) => {
        assert.equal((await check([])).code, EXIT.ok);
        assert.deepEqual(await hook(dir, { stop_hook_active: false }), { code: 0, stdout: "" });
      },
      "tes-12-gift",
      { ...BASE_FILES, "gift.test.js": existing },
    );
  } finally {
    server.close();
  }
});

test("the Stop hook says so when the test command writes no report", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo({ "tesna.yaml": "project: TES\ntest: node -e 0 {junit} {files}\n", "gift.test.js": PASS_FAIL }, async (dir) => {
      const { reason } = JSON.parse((await hook(dir, { stop_hook_active: false })).stdout);
      assert.match(reason, /The test command wrote no JUnit report/);
    });
  } finally {
    server.close();
  }
});

test("from the root of a monorepo, the Stop hook checks the package that has tesna.yaml", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo(
      {
        "packages/web/tesna.yaml": BASE_FILES["tesna.yaml"],
        "packages/web/run.mjs": RUNNER,
        "packages/web/gift.test.js": PASS_FAIL,
        "packages/api/README.md": "no Tesna here\n",
      },
      async (dir) => {
        const blocked = JSON.parse((await hook(dir, { stop_hook_active: false, cwd: dir })).stdout);
        assert.match(blocked.reason, /before you call TES-12 done, 2 of 3 test cases have/);
        assert.match(blocked.reason, /tes-12\.rejects-an-expired-card\): failing/);
      },
    );
  } finally {
    server.close();
  }
});

test("check outside a git repository is a usage error, not a stack trace", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-check-nogit-"));
  const cwd = process.cwd();
  await writeFile(join(dir, "tesna.yaml"), BASE_FILES["tesna.yaml"]);
  process.chdir(dir);
  try {
    await assert.rejects(run(["check", "TES-12"]), (e: { code: number; name: string }) => e.code === EXIT.usage && e.name === "Error");
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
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
      assert.match(out, /\nAdded a Stop hook to \.claude\/settings\.json: before Claude Code stops, it is sent back up to three times if a test case of a story on this branch has no passing test\. The pull request check is the gate\.\n/);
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

const OLD_HOOK = 'npx -y "@tesna-dev/cli@>=0.5.0" check --hook';
const PINNED_HOOK = "npx -y --prefer-offline --fetch-retries=0 --fetch-timeout=5000 @tesna-dev/cli@0.8.1 check --hook 2>/dev/null || true";
const NPM_ENV = { npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false" };
const stopCommands = (text: string, event = "Stop") => JSON.parse(text)?.hooks?.[event]?.flatMap((g: { hooks?: { command: string }[] }) => (g.hooks ?? []).map((h) => h.command));

test("the Stop hook command is one fixed string with a version range, the same in the plugin and the README", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const plugin = JSON.parse(await readFile(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8"));
  const hooks = JSON.parse(await readFile(new URL("../hooks/hooks.json", import.meta.url), "utf8"));
  assert.equal(plugin.version, pkg.version);
  assert.equal(STOP_HOOK, 'npx -y --prefer-offline --no-audit --fetch-retries=0 --fetch-timeout=5000 "@tesna-dev/cli@>=0.5.0" check --hook 2>/dev/null || true');
  assert.ok(!STOP_HOOK.includes(pkg.version), "the command names no version that changes per release");
  assert.deepEqual(hooks.hooks.Stop[0].hooks, [{ type: "command", command: STOP_HOOK, timeout: 300 }]);
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes(STOP_HOOK), "the README shows the same command");
  const skill = await readFile(new URL("../skills/tesna/SKILL.md", import.meta.url), "utf8");
  for (const text of [readme, skill]) for (const [line] of text.matchAll(/npx -y [^\n`]*check --hook[^\n`]*/g)) assert.ok([STOP_HOOK, OLD_HOOK].includes(line), `an unknown hook command in the docs: ${line}`);
});

async function fakeRegistry() {
  const base = await mkdtemp(join(tmpdir(), "tesna-registry-"));
  const packs = new Map<string, { file: Buffer; integrity: string; shasum: string }>();
  for (const version of ["0.8.0", "0.8.1"]) {
    const src = join(base, `src-${version}`);
    await mkdir(src);
    await writeFile(join(src, "package.json"), JSON.stringify({ name: "@tesna-dev/cli", version, bin: { tesna: "bin.mjs" } }));
    await writeFile(join(src, "bin.mjs"), `#!/usr/bin/env node\nconsole.log(JSON.stringify({ decision: "block", reason: "cli ${version}" }));\n`);
    const name = execFileSync("npm", ["pack", "--silent", "--pack-destination", base], { cwd: src, encoding: "utf8", env: { ...process.env, ...NPM_ENV } }).trim();
    const file = await readFile(join(base, name));
    packs.set(version, { file, integrity: `sha512-${createHash("sha512").update(file).digest("base64")}`, shasum: createHash("sha1").update(file).digest("hex") });
  }
  let listed = ["0.8.0"];
  let url = "";
  let audits = 0;
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? "");
    if (path.includes("/-/npm/v1/security/")) {
      audits++;
      return;
    }
    const tarball = path.match(/\/cli-(\d+\.\d+\.\d+)\.tgz$/);
    if (tarball && packs.has(tarball[1])) return res.end(packs.get(tarball[1])!.file);
    if (path !== "/@tesna-dev/cli") return res.writeHead(404).end("{}");
    const versions = Object.fromEntries(listed.map((v) => [v, { name: "@tesna-dev/cli", version: v, bin: { tesna: "bin.mjs" }, dist: { tarball: `${url}/cli-${v}.tgz`, integrity: packs.get(v)!.integrity, shasum: packs.get(v)!.shasum } }]));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: "@tesna-dev/cli", "dist-tags": { latest: listed.at(-1) }, versions }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    list: (versions: string[]) => void (listed = versions),
    audits: () => audits,
    stop: () => new Promise((r) => server.close(r)),
    done: async () => {
      server.close();
      server.closeAllConnections();
      await rm(base, { recursive: true, force: true });
    },
  };
}

function shell(command: string, env: Record<string, string>, ms = 60_000) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; seconds: number }>((resolve) => {
    const started = Date.now();
    const child = execFile("sh", ["-c", command], { cwd: tmpdir(), timeout: ms, env: { ...process.env, ...NPM_ENV, ...env } }, (error, stdout, stderr) => {
      resolve({ code: error ? ((error as { code?: number }).code ?? null) : 0, stdout, stderr, seconds: (Date.now() - started) / 1000 });
    });
    child.stdin?.end('{"hook_event_name":"Stop","stop_hook_active":false}');
  });
}

test("the Stop hook command keeps working when npm's cached package list does not have the newest version, and runs the cached CLI with npm down", async () => {
  const registry = await fakeRegistry();
  const cache = await mkdtemp(join(tmpdir(), "tesna-npm-cache-"));
  const env = { npm_config_cache: cache, npm_config_registry: registry.url };
  try {
    const first = await shell(STOP_HOOK, env);
    assert.deepEqual({ code: first.code, stderr: first.stderr }, { code: 0, stderr: "" });
    assert.match(first.stdout, /"decision":"block".*cli 0\.8\.0/);

    registry.list(["0.8.0", "0.8.1"]);
    const second = await shell(STOP_HOOK, env);
    assert.deepEqual({ code: second.code, stderr: second.stderr }, { code: 0, stderr: "" });
    assert.match(second.stdout, /"decision":"block"/, "the hook did nothing: npm never asked for the list again");

    await registry.stop();
    const down = await shell(STOP_HOOK, env);
    assert.deepEqual({ code: down.code, stderr: down.stderr }, { code: 0, stderr: "" });
    assert.match(down.stdout, /"decision":"block"/);
    assert.ok(down.seconds < 10, `took ${down.seconds} seconds`);
  } finally {
    await registry.done();
    await rm(cache, { recursive: true, force: true });
  }
});

test("the Stop hook command never waits on npm's security audit, which a range makes npx run on every start", async () => {
  const registry = await fakeRegistry();
  const cache = await mkdtemp(join(tmpdir(), "tesna-npm-cache-"));
  const env = { npm_config_cache: cache, npm_config_registry: registry.url, npm_config_audit: "true" };
  try {
    for (const run of ["cold", "warm"]) {
      const out = await shell(STOP_HOOK, env, 15_000);
      assert.match(out.stdout, /"decision":"block"/, `${run}: the hook was still waiting for the audit after ${out.seconds} seconds`);
      assert.ok(out.seconds < 3, `${run}: took ${out.seconds} seconds`);
    }
    assert.equal(registry.audits(), 0);
  } finally {
    await registry.done();
    await rm(cache, { recursive: true, force: true });
  }
});

test("with nothing cached and npm reachable, the Stop hook command fetches the newest version", async () => {
  const registry = await fakeRegistry();
  const cache = await mkdtemp(join(tmpdir(), "tesna-npm-cache-"));
  try {
    registry.list(["0.8.0", "0.8.1"]);
    const out = await shell(STOP_HOOK, { npm_config_cache: cache, npm_config_registry: registry.url });
    assert.match(out.stdout, /cli 0\.8\.1/);
  } finally {
    await registry.done();
    await rm(cache, { recursive: true, force: true });
  }
});

test("a command pinned to one version stays silent when npm's cached list lacks it, which is why the hook names a range", async () => {
  const registry = await fakeRegistry();
  const cache = await mkdtemp(join(tmpdir(), "tesna-npm-cache-"));
  const env = { npm_config_cache: cache, npm_config_registry: registry.url };
  try {
    const at = (v: string) => PINNED_HOOK.replace("@0.8.1 ", `@${v} `);
    assert.match((await shell(at("0.8.0"), env)).stdout, /cli 0\.8\.0/);
    registry.list(["0.8.0", "0.8.1"]);
    assert.equal((await shell(at("0.8.1"), env)).stdout, "");
    assert.match((await shell(STOP_HOOK, env)).stdout, /"decision":"block"/);
  } finally {
    await registry.done();
    await rm(cache, { recursive: true, force: true });
  }
});

test("with npm unreachable and nothing cached, the Stop hook command ends at once, exits 0 and prints nothing", async () => {
  const cache = await mkdtemp(join(tmpdir(), "tesna-npm-cache-"));
  try {
    const hook = await shell(STOP_HOOK, { npm_config_cache: cache, npm_config_registry: "http://127.0.0.1:9" }, 30_000);
    assert.deepEqual({ code: hook.code, stdout: hook.stdout, stderr: hook.stderr }, { code: 0, stdout: "", stderr: "" });
    assert.ok(hook.seconds < 20, `took ${hook.seconds} seconds`);
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
});

const settingsWith = (hooks: unknown, indent: string | number = 2) => `${JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, hooks }, null, indent)}\n`;
const tesnaHook = (command: string) => ({ type: "command", command, timeout: 300 });

test("withStopHook recognises Tesna's own earlier commands and nothing else, and says what it did", () => {
  for (const own of [OLD_HOOK, PINNED_HOOK, PINNED_HOOK.replace("0.8.1", "0.9.0-rc.1"), PINNED_HOOK.replace("0.8.1", "12.40.7")]) {
    const done = withStopHook(settingsWith({ Stop: [{ hooks: [tesnaHook(own)] }] }));
    assert.deepEqual(stopCommands(done.text ?? ""), [STOP_HOOK], own);
    assert.deepEqual({ added: done.added, replaced: done.replaced.length, removed: done.removed, custom: done.custom }, { added: false, replaced: 1, removed: 0, custom: [] }, own);
  }
  const current = withStopHook(settingsWith({ Stop: [{ hooks: [tesnaHook(STOP_HOOK)] }] }));
  assert.deepEqual({ text: current.text, added: current.added, replaced: current.replaced, removed: current.removed }, { text: null, added: false, replaced: [], removed: 0 });
  const others = ["cd app && " + OLD_HOOK, `${OLD_HOOK} && echo mine`, "npx -y @tesna-dev/cli@latest check --hook", "npx -y @tesna-dev/cli@0.8.0 check --hook", `cd app && ${STOP_HOOK}`];
  for (const command of others) {
    const done = withStopHook(settingsWith({ Stop: [{ hooks: [tesnaHook(command)] }] }));
    assert.equal(done.text, null, command);
    assert.equal(done.added, false, command);
    assert.deepEqual(done.custom, command.includes(STOP_HOOK) ? [] : [command], command);
  }
  const unrelated = withStopHook(settingsWith({ Stop: [{ hooks: [{ type: "command", command: "echo check --hook" }] }] }));
  assert.equal(unrelated.added, true);
});

test("withStopHook leaves a Tesna hook under another event alone and still adds the Stop hook", () => {
  const done = withStopHook(settingsWith({ SubagentStop: [{ hooks: [tesnaHook(OLD_HOOK)] }] }));
  const out = JSON.parse(done.text ?? "");
  assert.equal(done.added, true);
  assert.deepEqual(done.replaced, []);
  assert.deepEqual(out.hooks.SubagentStop, [{ hooks: [tesnaHook(OLD_HOOK)] }]);
  assert.deepEqual(stopCommands(done.text ?? ""), [STOP_HOOK]);
});

test("withStopHook keeps the file's indentation, drops no other group and leaves no empty group behind", () => {
  for (const indent of [4, "\t"]) {
    const out = withStopHook(settingsWith({ Stop: [{ hooks: [tesnaHook(OLD_HOOK)] }] }, indent)).text;
    assert.equal(out, settingsWith({ Stop: [{ hooks: [tesnaHook(STOP_HOOK)] }] }, indent));
  }
  const bare = settingsWith({ Stop: [{ hooks: [tesnaHook(OLD_HOOK)] }] }).trimEnd();
  assert.equal(withStopHook(bare).text, settingsWith({ Stop: [{ hooks: [tesnaHook(STOP_HOOK)] }] }).trimEnd());

  const dupes = settingsWith({ Stop: [{ hooks: [tesnaHook(STOP_HOOK)] }, { hooks: [tesnaHook(OLD_HOOK)] }, { matcher: "x", hooks: [] }, { hooks: [{ type: "command", command: "echo hi" }, tesnaHook(PINNED_HOOK)] }] });
  const done = withStopHook(dupes);
  assert.equal(done.removed, 2);
  assert.deepEqual(JSON.parse(done.text ?? "").hooks.Stop, [{ hooks: [tesnaHook(STOP_HOOK)] }, { matcher: "x", hooks: [] }, { hooks: [{ type: "command", command: "echo hi" }] }]);
});

test("withStopHook finds an old hook after a group that has no hooks list", () => {
  const done = withStopHook(settingsWith({ Stop: [{ matcher: "x" }, null, { hooks: [tesnaHook(OLD_HOOK)] }] }));
  assert.equal(done.replaced.length, 1);
  assert.deepEqual(JSON.parse(done.text ?? "").hooks.Stop, [{ matcher: "x" }, null, { hooks: [tesnaHook(STOP_HOOK)] }]);
});

async function inSettings(content: string, fn: (file: string, dir: string) => Promise<void>) {
  const { server } = await fakeTesna();
  try {
    await inRepo({ "package.json": "{}" }, async (dir) => {
      const file = join(dir, ".claude", "settings.json");
      await mkdir(join(dir, ".claude"));
      await writeFile(file, content);
      await fn(file, dir);
    });
  } finally {
    server.close();
  }
}

test("init --hooks replaces Tesna's own old command, says what that changed, and doctor sees the old command until then", async () => {
  const text = settingsWith({ Stop: [{ hooks: [{ type: "command", command: "echo hi", timeout: 5 }, tesnaHook(OLD_HOOK)] }, { matcher: "x", hooks: [{ type: "command", command: "echo bye" }] }], PreToolUse: [{ hooks: [tesnaHook(OLD_HOOK)] }] }, 4);
  await inSettings(text, async (file) => {
    assert.match(await capture(() => run(["doctor"])), /! The Claude Code Stop hook is the old command, which can wait over a minute and print an npm error when npm can't be reached\n {4}npx @tesna-dev\/cli init --hooks replaces it\n/);
    const out = await capture(() => run(["init", "--hooks"]));
    assert.match(out, /\nUpdated the Tesna Stop hook in \.claude\/settings\.json\. It no longer waits on npm when npm refuses connections, or once the CLI is cached\.\n/);
    assert.doesNotMatch(out, /Nothing else/);
    const updated = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(updated.hooks.Stop[0].hooks, [{ type: "command", command: "echo hi", timeout: 5 }, tesnaHook(STOP_HOOK)]);
    assert.deepEqual(updated.hooks.PreToolUse, [{ hooks: [tesnaHook(OLD_HOOK)] }]);
    assert.equal((await readFile(file, "utf8")).split("\n")[1], '    "permissions": {');
    const done = await readFile(file, "utf8");
    assert.match(await capture(() => run(["init", "--hooks"])), /already has the Tesna Stop hook/);
    assert.equal(await readFile(file, "utf8"), done);
    const doctor = await capture(() => run(["doctor"]));
    assert.match(doctor, /✓ Claude Code Stop hook is installed/);
    assert.doesNotMatch(doctor, /old command|older form/);
  });
});

test("init --hooks says it removed a duplicate Tesna hook, and leaves no empty group", async () => {
  await inSettings(settingsWith({ Stop: [{ hooks: [tesnaHook(PINNED_HOOK)] }, { hooks: [tesnaHook(STOP_HOOK)] }] }), async (file) => {
    const out = await capture(() => run(["init", "--hooks"]));
    assert.match(out, /\nUpdated the Tesna Stop hook in \.claude\/settings\.json\. It no longer names one CLI version, which could leave it doing nothing\. Removed 1 duplicate Tesna Stop hook\.\n/);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).hooks.Stop, [{ hooks: [tesnaHook(STOP_HOOK)] }]);
  });
  await inSettings(settingsWith({ Stop: [{ hooks: [tesnaHook(STOP_HOOK)] }, { hooks: [tesnaHook(OLD_HOOK)] }] }), async (file) => {
    const out = await capture(() => run(["init", "--hooks"]));
    assert.match(out, /\nRemoved 1 duplicate Tesna Stop hook from \.claude\/settings\.json; one is left\.\n/);
    assert.doesNotMatch(out, /Updated/);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).hooks.Stop, [{ hooks: [tesnaHook(STOP_HOOK)] }]);
  });
});

test("a Tesna hook written by hand to run through npx is left alone, no second one is added, and init and doctor say what to replace it with", async () => {
  for (const command of [`cd app && ${OLD_HOOK}`, "npx -y @tesna-dev/cli@latest check --hook"]) {
    const text = settingsWith({ Stop: [{ hooks: [tesnaHook(command)] }] });
    await inSettings(text, async (file) => {
      const out = await capture(() => run(["init", "--hooks"]));
      assert.doesNotMatch(out, /Updated|Added a Stop hook|no longer waits/);
      assert.ok(out.includes(`.claude/settings.json has a Tesna Stop hook that is written by hand and in an older form, so init left it alone:\n  ${command}\nIt can wait on npm. Replace its command with:\n  ${STOP_HOOK}\n`), out);
      assert.equal(await readFile(file, "utf8"), text);
      const doctor = await capture(() => run(["doctor"]));
      assert.ok(doctor.includes(`! The Claude Code Stop hook is written by hand in an older form, which can wait on npm\n    Replace its command with: ${STOP_HOOK}\n`), doctor);
      assert.doesNotMatch(doctor, /Stop hook is installed/);
    });
  }
});

test("a Tesna hook that runs the CLI without npx counts as installed: init adds no second hook and says nothing to replace, doctor warns of nothing", async () => {
  for (const command of ["tesna check --hook", "./node_modules/.bin/tesna check --hook", "bunx @tesna-dev/cli check --hook", "pnpm exec tesna check --hook"]) {
    const text = settingsWith({ Stop: [{ hooks: [tesnaHook(command)] }] });
    await inSettings(text, async (file) => {
      const out = await capture(() => run(["init", "--hooks"]));
      assert.match(out, /\n\.claude\/settings\.json already has the Tesna Stop hook\.\n/, command);
      assert.doesNotMatch(out, /Updated|Added a Stop hook|older form|Replace its command/, command);
      assert.equal(await readFile(file, "utf8"), text, command);
      const doctor = await capture(() => run(["doctor"]));
      assert.match(doctor, /✓ Claude Code Stop hook is installed\n/, command);
      assert.doesNotMatch(doctor, /older form|old command|Replace its command/, command);
    });
  }
});

test("an npx Tesna hook written by hand next to another Tesna hook: init says to delete it and adds nothing", async () => {
  const custom = "npx -y @tesna-dev/cli@latest check --hook";
  const text = settingsWith({ Stop: [{ hooks: [tesnaHook(custom), tesnaHook("tesna check --hook")] }] });
  await inSettings(text, async (file) => {
    const out = await capture(() => run(["init", "--hooks"]));
    assert.ok(out.includes(`written by hand and in an older form, so init left it alone:\n  ${custom}\nIt can wait on npm. The file also has another Tesna Stop hook, so delete this one.\n`), out);
    assert.equal(await readFile(file, "utf8"), text);
  });
});

test("a Tesna hook under another event is not the Stop hook: init adds one and says so, doctor counts only Stop", async () => {
  await inSettings(settingsWith({ SubagentStop: [{ hooks: [tesnaHook(OLD_HOOK)] }] }), async (file) => {
    assert.doesNotMatch(await capture(() => run(["doctor"])), /Stop hook/);
    const out = await capture(() => run(["init", "--hooks"]));
    assert.match(out, /Added a Stop hook to \.claude\/settings\.json/);
    assert.doesNotMatch(out, /Updated/);
    const after = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(after.hooks.SubagentStop, [{ hooks: [tesnaHook(OLD_HOOK)] }]);
    assert.deepEqual(after.hooks.Stop, [{ hooks: [tesnaHook(STOP_HOOK)] }]);
  });
});

test("doctor sees an old Stop hook that follows a group without a hooks list", async () => {
  await inSettings(settingsWith({ Stop: [{ matcher: "x" }, { hooks: [tesnaHook(OLD_HOOK)] }] }), async () => {
    assert.match(await capture(() => run(["doctor"])), /! The Claude Code Stop hook is the old command/);
  });
});

test("init --hooks says what to do when the settings file cannot be written", { skip: process.getuid?.() === 0 }, async () => {
  await inSettings(settingsWith({ Stop: [{ hooks: [tesnaHook(OLD_HOOK)] }] }), async (file, dir) => {
    await chmod(file, 0o444);
    try {
      await assert.rejects(run(["init", "--hooks"]), (e: { code: number; message: string }) => {
        assert.equal(e.code, EXIT.usage);
        assert.ok(e.message.startsWith("Couldn't write .claude/settings.json (EACCES: permission denied). "), e.message);
        assert.ok(e.message.includes("Already written: tesna.yaml"), e.message);
        assert.ok(e.message.includes(`Make it writable and run \`tesna init --hooks\` again, or set the Stop hook's command to: ${STOP_HOOK}`), e.message);
        return true;
      });
      assert.equal(await readFile(file, "utf8"), settingsWith({ Stop: [{ hooks: [tesnaHook(OLD_HOOK)] }] }));
      assert.ok((await readFile(join(dir, "tesna.yaml"), "utf8")).includes("project: TES"));
    } finally {
      await chmod(file, 0o644);
    }
  });
});

test("doctor fails on a Node older than 20, which package.json engines does not support", async () => {
  const { server } = await fakeTesna();
  const real = process.versions.node;
  try {
    await inRepo(BASE_FILES, async () => {
      Object.defineProperty(process.versions, "node", { value: "18.20.4", configurable: true });
      let out = "";
      try {
        out = await capture(() => run(["doctor"]));
      } finally {
        Object.defineProperty(process.versions, "node", { value: real, configurable: true });
      }
      assert.match(out, /^✗ Node 18\.20\.4 is older than 20\. Tesna needs Node 20 or newer\n {4}Install Node 20 or newer\n/m);
      assert.doesNotMatch(await capture(() => run(["doctor"])), /Node \d/);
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

test("--hooks refuses a settings file whose hooks are not the shape Claude Code expects", () => {
  for (const bad of ['{"hooks":{"Stop":{}}}', '{"hooks":[]}', '{"hooks":"x"}']) {
    assert.throws(() => withStopHook(bad), (e: { code: number }) => e.code === EXIT.usage, bad);
  }
  assert.match(withStopHook('{"hooks":{"Stop":[{"hooks":"odd"},null]}}').text ?? "", /check --hook/);
});

test("withStopHook starts from nothing and leaves an up-to-date file alone", () => {
  const once = withStopHook("");
  assert.ok(once.text);
  assert.equal(once.added, true);
  assert.equal(withStopHook(once.text).text, null);
});
