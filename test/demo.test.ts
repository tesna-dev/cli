import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { EXIT, run } from "../src/cli.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_") || key === "NODE_TEST_CONTEXT") delete process.env[key];

async function capture(fn: () => Promise<unknown>) {
  const log = console.log;
  const error = console.error;
  const write = process.stderr.write;
  let out = "";
  let err = "";
  console.log = (...args: unknown[]) => void (out += `${args.join(" ")}\n`);
  console.error = (...args: unknown[]) => void (err += `${args.join(" ")}\n`);
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    return { code: await fn(), out, err };
  } finally {
    console.log = log;
    console.error = error;
    process.stderr.write = write;
  }
}

const sandbox = mkdtempSync(join(tmpdir(), "tesna-t-sandbox-"));
for (const key of ["TMPDIR", "TMP", "TEMP"]) process.env[key] = sandbox;
after(() => rmSync(sandbox, { recursive: true, force: true }));

const leftovers = () => readdirSync(tmpdir()).filter((name) => /^tesna-demo-/.test(name));

async function outsideAnyRepo(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-t-cwd-"));
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
}

test("demo proves a change with no account, no repository and no network, then cleans up", async () => {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(String(req.url));
    res.writeHead(500).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.TESNA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TESNA_TOKEN = "tsn_should_not_be_used";
  process.env.GITHUB_BASE_REF = "nonexistent";
  const before = leftovers();
  try {
    await outsideAnyRepo(async (dir) => {
      const { code, out } = await capture(() => run(["demo"]));
      assert.equal(code, EXIT.ok);
      assert.match(out, /✓ proven +SAVE10 takes 10% off the price +failed → passed/);
      assert.match(out, /✓ guard: still passes +A price with no code stays the same +passed → passed/);
      assert.match(out, /✗ proves nothing +A price is never negative +passed → passed/);
      assert.match(out, /1 of 2 agreed tests proven/);
      assert.match(out, /the demo exits 0\./);
      assert.match(out, /npx @tesna-dev\/cli init/);
      const tail = out.trimEnd().split("\n").slice(-4);
      assert.deepEqual(tail.map((line) => line.split(/[:,]/)[0]), ["That was a sample change", "proven", "proves nothing", "Try it on your own project"]);
      assert.equal(process.cwd(), await realpath(dir));
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(leftovers(), before);
  } finally {
    delete process.env.GITHUB_BASE_REF;
    delete process.env.TESNA_TOKEN;
    delete process.env.TESNA_URL;
    server.close();
  }
});

test("demo --json gives the verdicts as data", async () => {
  await outsideAnyRepo(async () => {
    const { code, out } = await capture(() => run(["demo", "--json"]));
    assert.equal(code, EXIT.ok);
    const body = JSON.parse(out);
    assert.deepEqual(body.verdicts.map((v: { verdict: string }) => v.verdict), ["proven", "guard", "proves_nothing"]);
    assert.deepEqual(body.verdicts.map((v: { before: string; after: string }) => `${v.before} ${v.after}`), ["failed passed", "passed passed", "passed passed"]);
    assert.equal(body.uploaded, undefined);
  });
});

test("demo --keep leaves two commits and the tests, and says where", async () => {
  await outsideAnyRepo(async () => {
    const { out } = await capture(() => run(["demo", "--keep"]));
    const dir = out.match(/Kept the demo repository: (.+)\n/)?.[1];
    assert.ok(dir && existsSync(join(dir, "price.test.mjs")));
    try {
      assert.deepEqual(execFileSync("git", ["log", "--format=%s"], { cwd: dir, encoding: "utf8" }).trim().split("\n"), ["SAVE10 takes 10% off", "Add price"]);
      assert.match(await readFile(join(dir, "price.mjs"), "utf8"), /SAVE10/);
    } finally {
      await rm(dirname(dir), { recursive: true, force: true });
    }
  });
});

test("demo leaves another repository alone when GIT_DIR points at it", async () => {
  const other = await mkdtemp(join(tmpdir(), "tesna-t-other-"));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: other, encoding: "utf8" }).trim();
  sh("init", "-q");
  await writeFile(join(other, "a.txt"), "mine\n");
  sh("add", "-A");
  sh("-c", "user.name=T", "-c", "user.email=t@test.dev", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", "Mine");
  const head = sh("rev-parse", "HEAD");
  process.env.GIT_DIR = join(other, ".git");
  try {
    await outsideAnyRepo(async () => {
      const { code } = await capture(() => run(["demo"]));
      assert.equal(code, EXIT.ok);
    });
    assert.equal(process.env.GIT_DIR, join(other, ".git"));
    delete process.env.GIT_DIR;
    assert.equal(sh("rev-parse", "HEAD"), head);
    assert.equal(sh("status", "--porcelain"), "");
  } finally {
    delete process.env.GIT_DIR;
    await rm(other, { recursive: true, force: true });
  }
});

test("demo runs with global git hooks that fail", async () => {
  const home = await mkdtemp(join(tmpdir(), "tesna-t-home-"));
  const hooks = join(home, "hooks");
  await mkdir(hooks);
  for (const name of ["prepare-commit-msg", "post-checkout", "pre-commit"]) await writeFile(join(hooks, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await writeFile(join(home, ".gitconfig"), `[core]\n\thooksPath = ${hooks}\n`);
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  const before = leftovers();
  try {
    await outsideAnyRepo(async () => {
      const { code } = await capture(() => run(["demo"]));
      assert.equal(code, EXIT.ok);
    });
    assert.deepEqual(leftovers(), before);
  } finally {
    Object.assign(process.env, saved);
    await rm(home, { recursive: true, force: true });
  }
});

test("demo without git says what it needs and leaves nothing behind", async () => {
  const empty = await mkdtemp(join(tmpdir(), "tesna-t-nogit-"));
  const path = process.env.PATH;
  process.env.PATH = empty;
  const before = leftovers();
  try {
    await outsideAnyRepo(async () => {
      await assert.rejects(capture(() => run(["demo"])), (e: { code: number; message: string }) => e.code === EXIT.failed && /couldn't run/.test(e.message) && /needs git and Node 20\.9/.test(e.message));
    });
    assert.deepEqual(leftovers(), before);
  } finally {
    process.env.PATH = path;
    await rm(empty, { recursive: true, force: true });
  }
});

test("demo writes nothing for CI: no step summary, no outputs", async () => {
  const summary = join(tmpdir(), `tesna-t-summary-${process.pid}`);
  process.env.GITHUB_STEP_SUMMARY = summary;
  process.env.GITHUB_OUTPUT = summary;
  try {
    await outsideAnyRepo(async () => {
      await capture(() => run(["demo"]));
    });
    assert.equal(existsSync(summary), false);
  } finally {
    delete process.env.GITHUB_STEP_SUMMARY;
    delete process.env.GITHUB_OUTPUT;
    await rm(summary, { force: true });
  }
});

test("--help and the sign-in message point to the demo", async () => {
  const { out } = await capture(() => run(["--help"]));
  assert.match(out.split("\n").slice(0, 4).join("\n"), /npx @tesna-dev\/cli demo/);
  assert.match(out, /--keep/);
  delete process.env.TESNA_TOKEN;
  process.env.XDG_CONFIG_HOME = "/nonexistent-tesna-test";
  await assert.rejects(run(["todo"]), (e: Error) => /Not signed in\./.test(e.message) && /npx @tesna-dev\/cli demo/.test(e.message));
});

test("demo fails with a clear message, and cleans up, when the tests can't run here", async () => {
  const bin = await mkdtemp(join(tmpdir(), "tesna-t-bin-"));
  await writeFile(join(bin, "node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const before = leftovers();
  try {
    await outsideAnyRepo(async () => {
      await assert.rejects(capture(() => run(["demo"])), (e: { code: number; message: string }) => e.code === EXIT.failed && /three verdicts/.test(e.message));
      const { code, out, err } = await capture(() => run(["demo", "--json"]));
      assert.equal(code, EXIT.failed);
      assert.equal(typeof JSON.parse(out).ok, "boolean");
      assert.match(err, /three verdicts/);
    });
    assert.deepEqual(leftovers(), before);
  } finally {
    process.env.PATH = path;
    await rm(bin, { recursive: true, force: true });
  }
});
