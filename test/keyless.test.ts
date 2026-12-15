import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ciMode, workflow } from "../src/ci.ts";
import { EXIT, request, run } from "../src/cli.ts";
import { collectBinding, githubToken, oidcAvailable, refusalError, repositoryFromRemote, waitForApproval, type Collected } from "../src/keyless.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_") || key.startsWith("ACTIONS_") || key === "TESNA_BINDING" || key === "CI") delete process.env[key];

const BINDING = "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA";
const WAITING = { status: "waiting_for_approval", repository: "acme/shop", project: { id: "p1", key: "TES", name: "Tesna" }, approval_url: "https://app.example.test/trust/abc", request_code: "secret-request-code", expires_in: 600, poll: { method: "POST", path: "/api/v1/trusted-repositories/token", interval: 2 } };
const APPROVED = { status: 200, body: { status: "approved", binding_code: BINDING, binding_header: "X-Tesna-Binding", repository: "acme/shop", project: { id: "p1", key: "TES", name: "Tesna" } } };
const PENDING = { status: 202, body: { status: "pending" } };
const ADMIN = { name: "Acme", slug: "acme", url: "https://app.example.test/acme", role: "owner" };

type Reply = { status: number; body: unknown };
type Script = { trust?: unknown; tokens?: Reply[]; projects?: unknown; refuse?: Reply };
type Seen = { tools: { name: string; args: Record<string, unknown> }[]; tokenPolls: { request_code: string }[]; headers: { path: string; headers: IncomingHttpHeaders }[] };

async function fakeTesna(script: Script = {}) {
  const seen: Seen = { tools: [], tokenPolls: [], headers: [] };
  const queue = [...(script.tokens ?? [])];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.headers.push({ path: req.url ?? "", headers: req.headers });
      const send = (status: number, data: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.url === "/api/v1/projects") return send(200, script.projects ?? { projects: [{ key: "TES", name: "Tesna" }], workspace: ADMIN });
      if (req.url === "/api/v1/trusted-repositories/token") {
        seen.tokenPolls.push(JSON.parse(body));
        const next = queue.length > 1 ? queue.shift()! : queue[0];
        return next ? send(next.status, next.body) : send(404, { error: "Not found" });
      }
      if (req.url === "/api/v1/refuse") return send(script.refuse?.status ?? 403, script.refuse?.body);
      if (req.url === "/api/v1/mcp") {
        const { name, arguments: args } = JSON.parse(body).params;
        seen.tools.push({ name, args });
        const answer = (name === "trust_repository" ? script.trust : {}) as { rpcError?: string; toolError?: string } | undefined;
        if (answer?.rpcError) return send(200, { jsonrpc: "2.0", id: 1, error: { code: -32602, message: answer.rpcError } });
        if (answer?.toolError) return send(200, { result: { isError: true, content: [{ type: "text", text: answer.toolError }] } });
        return send(200, { result: { content: [{ type: "text", text: JSON.stringify(answer ?? {}) }] } });
      }
      send(404, { error: "no route" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.TESNA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TESNA_TOKEN = "tsp_test";
  return { server, seen, url: process.env.TESNA_URL };
}

async function fakeGithub(reply: Reply = { status: 200, body: { value: "eyJhbGciOiJSUzI1NiJ9.eyJmYWtlIjoxfQ.c2ln" } }) {
  const calls: { audience: string | null; authorization: string | undefined }[] = [];
  const server = createServer((req, res) => {
    calls.push({ audience: new URL(req.url ?? "", "http://x").searchParams.get("audience"), authorization: req.headers.authorization });
    res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token?api-version=2.0`;
  return { server, calls, url };
}

async function inRepo(fn: (dir: string) => Promise<void>, remote: string | null = "https://github.com/acme/shop.git") {
  const dir = await mkdtemp(join(tmpdir(), "tesna-keyless-test-"));
  const cwd = process.cwd();
  process.env.XDG_CONFIG_HOME = join(dir, ".config");
  await writeFile(join(dir, "package.json"), JSON.stringify({ devDependencies: { vitest: "^3" } }));
  await writeFile(join(dir, "package-lock.json"), "{}");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  if (remote) execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir });
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
}

async function transcript(fn: () => Promise<number>) {
  const log = console.log;
  const write = process.stderr.write;
  let out = "";
  let err = "";
  let code = -1;
  console.log = (...args: unknown[]) => void (out += `${args.join(" ")}\n`);
  process.stderr.write = ((s: string) => ((err += s), true)) as typeof process.stderr.write;
  try {
    code = await fn();
  } finally {
    console.log = log;
    process.stderr.write = write;
  }
  return { out, err, code };
}

async function asTerminal<T>(fn: () => Promise<T>) {
  const before = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  const bin = await mkdtemp(join(tmpdir(), "tesna-keyless-open-"));
  const opened = join(bin, "opened.txt");
  for (const name of ["open", "xdg-open"]) await writeFile(join(bin, name), `#!/bin/sh\necho "$@" >> "${opened}"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const result = await fn();
    for (let i = 0; i < 40 && !existsSync(opened); i++) await new Promise((r) => setTimeout(r, 50));
    return { result, opened: existsSync(opened) ? await readFile(opened, "utf8") : "" };
  } finally {
    process.env.PATH = path;
    if (before) Object.defineProperty(process.stdin, "isTTY", before);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
    await rm(bin, { recursive: true, force: true });
  }
}

const pendingFile = (dir: string) => join(dir, ".git", "tesna-trust.json");
const read = (dir: string, file: string) => readFile(join(dir, file), "utf8");

test("the repository comes from every shape of GitHub remote, and only from GitHub", () => {
  for (const remote of ["https://github.com/acme/shop.git", "https://github.com/acme/shop", "git@github.com:acme/shop.git", "ssh://git@github.com/acme/shop.git", "https://x-access-token:abc@github.com/acme/shop.git/", "https://github.com/Acme/Shop"]) {
    assert.equal(repositoryFromRemote(remote)?.toLowerCase(), "acme/shop", remote);
  }
  for (const remote of ["", "https://gitlab.com/acme/shop.git", "git@bitbucket.org:acme/shop.git", "https://github.com/acme", "/home/me/shop", "https://github.example.com/acme/shop.git"]) assert.equal(repositoryFromRemote(remote), undefined, remote);
});

test("the keyless workflow asks for id-token write and carries the binding code instead of a secret", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tesna-keyless-wf-"));
  try {
    await writeFile(join(dir, "package.json"), "{}");
    await writeFile(join(dir, "package-lock.json"), "{}");
    assert.equal(
      workflow(dir, "", "npx vitest run {files} --reporter=junit --outputFile={junit}", { binding: BINDING }),
      `name: Tesna prove
on: pull_request
jobs:
  prove:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      statuses: write
      pull-requests: write
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: tesna-dev/cli@v0
        with:
          binding: "${BINDING}"
`,
    );
    const bound = workflow(dir, "", "npx vitest run {files}", {});
    assert.match(bound, /id-token: write/);
    assert.doesNotMatch(bound, /binding|token: \$\{\{|with:\n\s+binding/);
    assert.match(bound, /- uses: tesna-dev\/cli@v0\n$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a workflow is read as keyless, key-based or neither", () => {
  assert.deepEqual(ciMode(workflow("/nonexistent", "", "", { binding: BINDING })), { idToken: true, binding: true, key: false });
  assert.deepEqual(ciMode(workflow("/nonexistent", "", "")), { idToken: false, binding: false, key: true });
  assert.deepEqual(ciMode("permissions:\n  # id-token: write\n"), { idToken: false, binding: false, key: false });
  assert.deepEqual(ciMode("env:\n  TESNA_BINDING: abc\npermissions:\n  id-token: write\n"), { idToken: true, binding: true, key: false });
});

test("waiting for approval is bounded, says it is still waiting, and stops at the first answer", async () => {
  let clock = 0;
  const said: string[] = [];
  const slept: number[] = [];
  const replies: Collected[] = [{ state: "pending" }, { state: "pending" }, { state: "approved", binding: BINDING, repository: "acme/shop" }];
  const got = await waitForApproval(async () => replies.shift() ?? { state: "pending" }, {
    seconds: 600,
    interval: 2,
    say: (t) => said.push(t),
    sleep: async (ms) => void (slept.push(ms), (clock += 20_000)),
    now: () => clock,
  });
  assert.equal(got.state, "approved");
  assert.deepEqual(slept, [2000, 2000]);
  assert.deepEqual(said, ["Still waiting for approval (9:40 left)…\n"]);

  clock = 0;
  let polls = 0;
  const timedOut = await waitForApproval(async () => (polls++, { state: "pending" }), { seconds: 60, interval: 2, say: () => {}, sleep: async () => void (clock += 30_000), now: () => clock });
  assert.deepEqual(timedOut, { state: "timeout" });
  assert.equal(polls, 3);
  for (const state of ["declined", "gone", "off"] as const) assert.equal((await waitForApproval(async () => ({ state }), { seconds: 5, interval: 2, say: () => {} })).state, state);
});

test("a job can ask GitHub for an identity token for the Tesna address, and says what to check when it can't", async () => {
  const github = await fakeGithub();
  try {
    const env = { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret" };
    assert.equal(oidcAvailable(env), true);
    assert.equal(oidcAvailable({ ACTIONS_ID_TOKEN_REQUEST_URL: github.url }), false);
    assert.equal(oidcAvailable({}), false);
    assert.match(await githubToken("https://app.tesna.dev/", env), /^eyJ/);
    assert.deepEqual(github.calls, [{ audience: "https://app.tesna.dev", authorization: "Bearer request-secret" }]);
    await githubToken("http://127.0.0.1:3100/some/path", env);
    assert.equal(github.calls[1].audience, "http://127.0.0.1:3100");
  } finally {
    github.server.close();
  }
  const denied = await fakeGithub({ status: 403, body: { message: "no" } });
  try {
    await assert.rejects(githubToken("https://app.tesna.dev", { ACTIONS_ID_TOKEN_REQUEST_URL: denied.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret" }), (e: { code: number; message: string }) => {
      assert.equal(e.code, EXIT.failed);
      assert.match(e.message, /GitHub didn't give this job an identity token \(it answered 403\)\. Check that the job has `permissions: id-token: write`\./);
      assert.doesNotMatch(e.message, /request-secret/);
      return true;
    });
  } finally {
    denied.server.close();
  }
  await assert.rejects(githubToken("https://app.tesna.dev", { ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t" }), (e: { code: number }) => e.code === EXIT.unreachable);
});

const REFUSALS: [number, string, RegExp, number][] = [
  [401, "invalid_token", /^Tesna didn't accept this job's GitHub identity token\. Check that the job has `permissions: id-token: write` and that TESNA_URL is the Tesna address you ran `tesna init --ci` against\.$/, EXIT.usage],
  [403, "repository_not_trusted", /^acme\/shop isn't trusted by a Tesna project, or the binding code in the workflow is missing, wrong or already used\. Run `npx @tesna-dev\/cli init --ci` in the repository, approve the link it prints, and commit the workflow it writes\.$/, EXIT.failed],
  [403, "name_mismatch", /^acme\/shop isn't the name that was approved, so Tesna cancelled that approval\. Run `npx @tesna-dev\/cli init --ci --repository acme\/shop` with the name GitHub shows now, approve the link, and commit the workflow it writes\.$/, EXIT.failed],
  [403, "repository_changed", /^acme\/shop changed owner since Tesna trusted it, so Tesna no longer trusts it\. A workspace owner or admin revokes the old entry in Settings > API keys, then run `npx @tesna-dev\/cli init --ci` again\.$/, EXIT.failed],
  [403, "event_not_allowed", /^Tesna doesn't take results from pull_request_target runs\. Run tesna prove on pull_request, push or workflow_dispatch\.$/, EXIT.failed],
  [403, "commit_mismatch", /^Tesna only takes results from this run for the commit the run is for\. Run tesna prove on the commit the workflow checked out, before anything moves it to another one\.$/, EXIT.failed],
  [403, "keyless_ci_disabled", /^This Tesna doesn't accept GitHub identity tokens\. Create a CI key in Tesna \(Settings > API keys\) and store it as the TESNA_TOKEN secret, or ask whoever runs Tesna to turn keyless CI on\.$/, EXIT.failed],
  [429, "too_many_failures", /^Tesna has refused too many tokens from here lately\. Wait ten minutes, then run the job again\.$/, EXIT.failed],
  [503, "key_set_unavailable", /^Tesna couldn't fetch GitHub's signing keys just now\. Run the job again in a minute\.$/, EXIT.unreachable],
];

test("every refusal the server can give maps to one plain sentence that says what to do next", () => {
  const env = { GITHUB_REPOSITORY: "acme/shop", GITHUB_EVENT_NAME: "pull_request_target" };
  for (const [status, code, sentence, exit] of REFUSALS) {
    const e = refusalError(status, { code, error: "the server's own words" }, env);
    assert.match(e?.message ?? "", sentence, code);
    assert.equal(e?.code, exit, code);
    assert.doesNotMatch(e?.message ?? "", /the server's own words/, code);
  }
  assert.equal(refusalError(403, { code: "something_else", error: "x" }, env), undefined);
  assert.equal(refusalError(403, {}, env), undefined);
  assert.equal(refusalError(500, { code: "invalid_token" }, env)?.code, EXIT.usage);
  assert.match(refusalError(401, {}, env)?.message ?? "", /^Tesna refused this job's GitHub identity token\. Check that the job has `permissions: id-token: write`\.$/);
});

test("in a job without a key, request sends GitHub's token as the bearer and the binding code in the header", async () => {
  const github = await fakeGithub();
  const { server, seen } = await fakeTesna({ refuse: { status: 200, body: { ok: true } } });
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret", TESNA_BINDING: ` ${BINDING} ` });
  delete process.env.TESNA_TOKEN;
  try {
    const res = await request("/api/v1/refuse");
    assert.equal(res.status, 200);
    const sent = seen.headers.at(-1)!.headers;
    assert.equal(sent.authorization, "Bearer eyJhbGciOiJSUzI1NiJ9.eyJmYWtlIjoxfQ.c2ln");
    assert.equal(sent["x-tesna-binding"], BINDING);
    assert.equal(github.calls[0].audience, process.env.TESNA_URL);
    process.env.TESNA_BINDING = "";
    await request("/api/v1/refuse");
    assert.equal(seen.headers.at(-1)!.headers["x-tesna-binding"], undefined);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("a key still wins, and then GitHub is never asked and no binding header is sent", async () => {
  const github = await fakeGithub();
  const { server, seen } = await fakeTesna({ refuse: { status: 200, body: {} } });
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret", TESNA_BINDING: BINDING, TESNA_TOKEN: "tsn_key" });
  try {
    await request("/api/v1/refuse");
    assert.equal(seen.headers.at(-1)!.headers.authorization, "Bearer tsn_key");
    assert.equal(seen.headers.at(-1)!.headers["x-tesna-binding"], undefined);
    assert.equal(github.calls.length, 0);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("each refusal reaches the person as its sentence, and an ordinary 403 is left to the caller", async () => {
  const github = await fakeGithub();
  const refuse: Reply = { status: 403, body: {} };
  const { server } = await fakeTesna({ refuse });
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t", GITHUB_REPOSITORY: "acme/shop", GITHUB_EVENT_NAME: "pull_request_target" });
  delete process.env.TESNA_TOKEN;
  try {
    for (const [status, code, sentence, exit] of REFUSALS) {
      Object.assign(refuse, { status, body: { error: "server words", code } });
      await assert.rejects(request("/api/v1/refuse"), (e: { code: number; message: string }) => sentence.test(e.message) && e.code === exit, code);
    }
    Object.assign(refuse, { status: 403, body: { error: "This key can't reach that project" } });
    assert.equal((await request("/api/v1/refuse")).status, 403);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "GITHUB_REPOSITORY", "GITHUB_EVENT_NAME"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("a job with neither a key nor an identity token says how to get one and that forks can't", async () => {
  const { server } = await fakeTesna();
  delete process.env.TESNA_TOKEN;
  process.env.XDG_CONFIG_HOME = "/nonexistent-tesna-test";
  process.env.GITHUB_ACTIONS = "true";
  try {
    await assert.rejects(
      request("/api/v1/refuse"),
      (e: { code: number; message: string }) =>
        e.code === EXIT.usage &&
        e.message === "This job has no credentials for Tesna. Add `permissions: id-token: write` to the job and run `npx @tesna-dev/cli init --ci` to trust this repository, or set the TESNA_TOKEN secret. Pull requests from forks get no GitHub identity token, so Tesna prove can't run on them.",
    );
    delete process.env.GITHUB_ACTIONS;
    await assert.rejects(request("/api/v1/refuse"), (e: { message: string }) => /^Not signed in\./.test(e.message));
  } finally {
    delete process.env.GITHUB_ACTIONS;
    server.close();
  }
});

test("init --ci without a terminal prints the approval link, stops with exit 1, and a second run collects the code and writes the workflow", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [PENDING, APPROVED] });
  try {
    await inRepo(async (dir) => {
      const first = await transcript(() => run(["init", "--ci"]));
      assert.equal(first.code, EXIT.failed);
      assert.equal(first.err, "Asking Tesna to trust acme/shop for project TES (the name of the origin remote; if GitHub calls it something else now, run again with --repository owner/name).\n\nApprove it in your browser, signed in as a workspace owner or admin:\n  https://app.example.test/trust/abc\n");
      assert.match(first.out, /Project TES\. Wrote tesna\.yaml, AGENTS\.md\./);
      assert.equal(
        first.out.slice(first.out.indexOf("Not finished")),
        "Not finished: Tesna is waiting for a workspace owner or admin to approve it. Approving lets GitHub Actions runs in acme/shop send proof to project TES with no CI key.\n  Approve: https://app.example.test/trust/abc\nThen run this again to write .github/workflows/tesna.yml:\n  npx @tesna-dev/cli init --ci\n\nFound Vitest. tesna prove will run:\n  npx vitest run {files} --reporter=junit --outputFile={junit}\nChange the test line in tesna.yaml if your tests run another way.\n\nNext: tell your coding agent what to build. It drafts the stories and test cases in Tesna and gives you a link to approve them.\nSee what's ready to build with `tesna todo`.\n",
      );
      assert.equal(existsSync(join(dir, ".github", "workflows", "tesna.yml")), false);
      assert.equal(JSON.parse(await readFile(pendingFile(dir), "utf8")).request_code, "secret-request-code");
      assert.doesNotMatch(first.out + first.err, /secret-request-code/);
      assert.equal(seen.tokenPolls.length, 0);

      const still = await transcript(() => run(["init", "--ci"]));
      assert.equal(still.code, EXIT.failed);
      assert.match(still.out, /Not finished: Tesna is waiting for a workspace owner or admin to approve it\./);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);
      assert.equal(seen.tokenPolls.length, 1);

      const second = await transcript(() => run(["init", "--ci"]));
      assert.equal(second.code, EXIT.ok);
      assert.equal(
        second.out.slice(0, second.out.indexOf("Next: tell your")),
        "Project TES. Wrote .github/workflows/tesna.yml.\n\nAdded .github/workflows/tesna.yml: it runs tesna prove on every pull request.\nTrusted acme/shop to send proof to project TES. No key or secret needed: GitHub vouches for each run.\nThe workflow holds a one-time binding code that ties it to acme/shop on its first run. Commit the file as it is.\nPull requests from forks get no GitHub identity token, so Tesna prove can't run on them.\nNext: commit the workflow, push a branch and open a pull request.\n\n",
      );
      assert.doesNotMatch(second.out + second.err, new RegExp(BINDING));
      const yml = await read(dir, ".github/workflows/tesna.yml");
      assert.match(yml, /permissions:\n {6}contents: read\n {6}statuses: write\n {6}pull-requests: write\n {6}id-token: write\n/);
      assert.match(yml, new RegExp(`- uses: tesna-dev/cli@v0\\n {8}with:\\n {10}binding: "${BINDING}"\\n$`));
      assert.doesNotMatch(yml, /secrets\.TESNA_TOKEN/);
      assert.equal(existsSync(pendingFile(dir)), false);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);

      const third = await transcript(() => run(["init", "--ci"]));
      assert.equal(third.code, EXIT.ok);
      assert.match(third.out, /Nothing to write: everything is already set up\.\n\n\.github\/workflows\/tesna\.yml already runs tesna prove\./);
      assert.equal(seen.tokenPolls.length, 2);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), yml);
    });
  } finally {
    server.close();
  }
});

test("init --ci --json never blocks, names the shape, and keeps the request code and binding code out of it", async () => {
  const { server } = await fakeTesna({ trust: WAITING, tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const waiting = await transcript(() => run(["init", "--ci", "--json"]));
      assert.equal(waiting.code, EXIT.failed);
      assert.deepEqual(JSON.parse(waiting.out).ci, {
        file: ".github/workflows/tesna.yml",
        added: false,
        inTheWay: false,
        mode: "waiting",
        repository: "acme/shop",
        project: "TES",
        approval_url: "https://app.example.test/trust/abc",
        timed_out: false,
        next: "npx @tesna-dev/cli init --ci",
      });
      assert.doesNotMatch(waiting.out + waiting.err, /secret-request-code/);
      const done = await transcript(() => run(["init", "--ci", "--json"]));
      assert.equal(done.code, EXIT.ok);
      assert.deepEqual(JSON.parse(done.out).ci, { file: ".github/workflows/tesna.yml", added: true, inTheWay: false, mode: "keyless", repository: "acme/shop", project: "TES", binding: "written" });
      assert.doesNotMatch(done.out + done.err, new RegExp(BINDING));
      assert.match(await read(dir, ".github/workflows/tesna.yml"), new RegExp(BINDING));
    });
  } finally {
    server.close();
  }
});

test("init --ci in a terminal prints the link, opens it, waits, and writes the workflow in one run", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const { result, opened } = await asTerminal(() => transcript(() => run(["init", "--ci"])));
      assert.equal(result.code, EXIT.ok);
      assert.equal(
        result.err,
        "Asking Tesna to trust acme/shop for project TES (the name of the origin remote; if GitHub calls it something else now, run again with --repository owner/name).\n\nApprove it in your browser, signed in as a workspace owner or admin:\n  https://app.example.test/trust/abc\n\nWaiting for approval, up to 10 minutes. Ctrl+C stops waiting: run `npx @tesna-dev/cli init --ci` again to pick up where this left off.\n",
      );
      assert.match(opened, /https:\/\/app\.example\.test\/trust\/abc/);
      assert.match(result.out, /Trusted acme\/shop to send proof to project TES\./);
      assert.match(await read(dir, ".github/workflows/tesna.yml"), new RegExp(`binding: "${BINDING}"`));
      assert.equal(seen.tokenPolls[0].request_code, "secret-request-code");
      assert.equal(existsSync(pendingFile(dir)), false);
    });
  } finally {
    server.close();
  }
});

test("--repository overrides the remote, and a bad name is refused before anything happens", async () => {
  const { server, seen } = await fakeTesna({ trust: { ...WAITING, repository: "new-org/shop" }, tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      await assert.rejects(run(["init", "--ci", "--repository", "not a name"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /^--repository must be the full name of a GitHub repository, like acme\/shop\.$/.test(e.message));
      await assert.rejects(run(["init", "--repository", "new-org/shop"]), (e: { code: number; message: string }) => e.code === EXIT.usage && /^--repository only works with init --ci\.$/.test(e.message));
      await assert.rejects(run(["todo", "--repository", "new-org/shop"]), (e: { code: number }) => e.code === EXIT.usage);
      assert.equal(existsSync(join(dir, "tesna.yaml")), false);
      assert.equal(seen.tools.length, 0);
      const first = await transcript(() => run(["init", "--ci", "--repository", "new-org/shop"]));
      assert.deepEqual(seen.tools.find((t) => t.name === "trust_repository")?.args, { project: "TES", repository: "new-org/shop" });
      assert.match(first.err, /^Asking Tesna to trust new-org\/shop for project TES \(from --repository\)\./);
      assert.match(first.out, /Then run this again to write \.github\/workflows\/tesna\.yml:\n {2}npx @tesna-dev\/cli init --ci --repository new-org\/shop/);
      const second = await transcript(() => run(["init", "--ci", "--repository", "new-org/shop"]));
      assert.match(second.out, /Trusted new-org\/shop to send proof/);
    });
  } finally {
    server.close();
  }
});

test("the saved request is only picked up for the same repository and the same Tesna", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [PENDING] });
  try {
    await inRepo(async () => {
      await transcript(() => run(["init", "--ci"]));
      await transcript(() => run(["init", "--ci", "--repository", "acme/other"]));
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 2);
      assert.equal(seen.tokenPolls.length, 0);
    });
  } finally {
    server.close();
  }
});

const FALLBACKS: [string, Script, string | null, RegExp][] = [
  ["a Tesna that doesn't list the tool", { trust: { rpcError: "Unknown tool: trust_repository" } }, "https://github.com/acme/shop.git", /^This Tesna doesn't offer keyless CI, so the workflow uses a CI key\.\nAdded \.github\/workflows\/tesna\.yml: it runs tesna prove on every pull request\. It needs a CI key:\n/m],
  ["a Tesna that answers something else", {}, "https://github.com/acme/shop.git", /^This Tesna doesn't offer keyless CI, so the workflow uses a CI key\.$/m],
  ["a member who is not an admin, told by the server", { trust: { toolError: "Only workspace owners and admins can trust repositories." } }, "https://github.com/acme/shop.git", /^Only a workspace owner or admin can trust a repository, and you aren't one here, so the workflow uses a CI key\.$/m],
  ["a member who is not an admin, told by the role", { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace: { ...ADMIN, role: "member" } } }, "https://github.com/acme/shop.git", /^Only a workspace owner or admin can trust a repository, and you aren't one here, so the workflow uses a CI key\.$/m],
  ["a token that can only read", { trust: { toolError: "This token is read only. Create one that can update progress in Settings · Agents." } }, "https://github.com/acme/shop.git", /^Your saved sign-in can't ask Tesna to trust a repository\. Run `tesna login` again for that\. The workflow uses a CI key\.$/m],
  ["a repository trusted by another project", { trust: { toolError: "acme/shop is already trusted by project CHE. A repository can be trusted by one project per workspace: revoke it in Settings > API keys first." } }, "https://github.com/acme/shop.git", /^Tesna wouldn't take the request to trust acme\/shop: acme\/shop is already trusted by project CHE\. A repository can be trusted by one project per workspace: revoke it in Settings > API keys first\. The workflow uses a CI key\.$/m],
  ["a folder with no GitHub remote", { trust: WAITING }, null, /^Keyless CI needs the GitHub repository's name, and this folder has no github\.com remote called origin \(pass --repository owner\/name\), so the workflow uses a CI key\.$/m],
  ["a remote that is not GitHub", { trust: WAITING }, "https://gitlab.com/acme/shop.git", /^Keyless CI needs the GitHub repository's name/m],
  ["a request declined in the browser", { trust: WAITING, tokens: [{ status: 403, body: { error: "declined" } }] }, "https://github.com/acme/shop.git", /^The request to trust acme\/shop was declined in the browser, so the workflow uses a CI key\.$/m],
];

test("init --ci falls back to the key instructions and says why in one line", async () => {
  for (const [name, script, remote, why] of FALLBACKS) {
    const { server } = await fakeTesna(script);
    try {
      await inRepo(async (dir) => {
        let res = await transcript(() => run(["init", "--ci"]));
        if (res.code !== EXIT.ok) res = await transcript(() => run(["init", "--ci"]));
        assert.equal(res.code, EXIT.ok, name);
        assert.match(res.out, why, name);
        assert.match(res.out, /It needs a CI key:\n {2}Create the CI key: https:\/\/app\.example\.test\/acme\/settings\/api-keys\?new=ci&name=[^\n]+\n {2}Store it as a repository secret: {2}gh secret set TESNA_TOKEN/, name);
        const yml = await read(dir, ".github/workflows/tesna.yml");
        assert.match(yml, /token: \$\{\{ secrets\.TESNA_TOKEN \}\}/, name);
        assert.doesNotMatch(yml, /id-token|binding/, name);
        assert.equal(existsSync(pendingFile(dir)), false, name);
      }, remote);
    } finally {
      server.close();
    }
  }
});

test("an expired saved request asks again, and a trust that already exists is not asked for twice", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [{ status: 410, body: { error: "gone" } }] });
  try {
    await inRepo(async (dir) => {
      await transcript(() => run(["init", "--ci"]));
      assert.equal(existsSync(pendingFile(dir)), true);
      const again = await transcript(() => run(["init", "--ci"]));
      assert.equal(again.code, EXIT.failed);
      assert.match(again.out, /Not finished: Tesna is waiting/);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 2);
      assert.equal(seen.tokenPolls.length, 1);
    });
  } finally {
    server.close();
  }
  const bound = await fakeTesna({ trust: { id: "e1", status: "active", repository: "acme/shop", project: { id: "p1", key: "TES", name: "Tesna" }, repository_id: 812734551, owner_id: 1, note: "Already trusted." } });
  try {
    await inRepo(async (dir) => {
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.ok);
      assert.match(res.out, /Trusted acme\/shop to send proof to project TES\. No key or secret needed/);
      assert.doesNotMatch(res.out, /binding code/);
      const yml = await read(dir, ".github/workflows/tesna.yml");
      assert.match(yml, /id-token: write/);
      assert.doesNotMatch(yml, /binding|secrets\.TESNA_TOKEN/);
      assert.equal(bound.seen.tokenPolls.length, 0);
    });
  } finally {
    bound.server.close();
  }
});

test("an approval whose one-time code is already gone is reported, not papered over", async () => {
  const { server } = await fakeTesna({ trust: { id: "e1", status: "active", repository: "acme/shop", project: { id: "p1", key: "TES", name: "Tesna" }, repository_id: null, owner_id: null } });
  try {
    await inRepo(async (dir) => {
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.failed);
      assert.match(res.out, /Not finished: Tesna already has an approval for acme\/shop that no workflow has used yet, and its one-time binding code was handed out earlier, so it can't be given again\. A workspace owner or admin revokes it in Settings > API keys, then run `npx @tesna-dev\/cli init --ci` again\./);
      assert.equal(existsSync(join(dir, ".github", "workflows", "tesna.yml")), false);
    });
  } finally {
    server.close();
  }
});

test("a binding code that is not shaped like one is never written to a file", async () => {
  const { server } = await fakeTesna({ trust: WAITING, tokens: [{ status: 200, body: { ...APPROVED.body, binding_code: "abc\n  run: curl evil" } }] });
  try {
    await inRepo(async (dir) => {
      await transcript(() => run(["init", "--ci"]));
      await assert.rejects(run(["init", "--ci"]), (e: { code: number; message: string }) => e.code === EXIT.failed && /binding code in a shape the CLI doesn't accept, so it wrote nothing/.test(e.message));
      assert.equal(existsSync(join(dir, ".github", "workflows", "tesna.yml")), false);
    });
  } finally {
    server.close();
  }
});

test("init --ci --dry-run asks Tesna for nothing and an existing workflow is left alone", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING });
  try {
    await inRepo(async (dir) => {
      const dry = await transcript(() => run(["init", "--ci", "--dry-run"]));
      assert.equal(dry.code, EXIT.ok);
      assert.match(dry.out, /Would add \.github\/workflows\/tesna\.yml: it runs tesna prove on every pull request\. Without --dry-run, init first asks Tesna to trust this repository, so no CI key is needed when that works\./);
      assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false);
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      const mine = workflow(dir, "", "", { binding: BINDING });
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), mine);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.ok);
      assert.match(res.out, /\.github\/workflows\/tesna\.yml already runs tesna prove\./);
      assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), mine);
    });
  } finally {
    server.close();
  }
});

test("doctor says whether CI is keyless or key-based and flags what is missing", async () => {
  const { server } = await fakeTesna();
  try {
    await inRepo(async (dir) => {
      await writeFile(join(dir, "tesna.yaml"), "project: TES\ntest: npx vitest run {files} --reporter=junit --outputFile={junit}\n");
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      const file = join(dir, ".github", "workflows", "tesna.yml");
      const check = async () => {
        const json = JSON.parse((await transcript(() => run(["doctor", "--json"]))).out) as { ci?: { workflow: string; mode: string }; checks: { level: string; text: string; fix?: string }[] };
        return { ci: json.ci, texts: json.checks.map((c) => `${c.level}: ${c.text}`).filter((t) => /CI|workflow/.test(t)), fixes: json.checks.map((c) => c.fix ?? "") };
      };

      await writeFile(file, workflow(dir, "", "x"));
      let got = await check();
      assert.deepEqual(got.ci, { workflow: ".github/workflows/tesna.yml", mode: "key" });
      assert.deepEqual(got.texts, ["ok: CI: .github/workflows/tesna.yml runs tesna prove", "ok: CI uses a CI key (the TESNA_TOKEN secret)"]);

      await writeFile(file, workflow(dir, "", "x", { binding: BINDING }));
      got = await check();
      assert.deepEqual(got.ci, { workflow: ".github/workflows/tesna.yml", mode: "keyless" });
      assert.deepEqual(got.texts, ["ok: CI: .github/workflows/tesna.yml runs tesna prove", "ok: CI is keyless: GitHub vouches for each run, so there is no CI key and no secret"]);

      await writeFile(file, workflow(dir, "", "x", {}));
      got = await check();
      assert.deepEqual(got.texts, [
        "ok: CI: .github/workflows/tesna.yml runs tesna prove",
        "ok: CI is keyless: GitHub vouches for each run, so there is no CI key and no secret",
        "warn: The workflow has no binding code. Without one, a repository that Tesna hasn't bound yet is refused on its first run",
      ]);
      assert.ok(got.fixes.includes("If runs are refused as not trusted, delete .github/workflows/tesna.yml and run npx @tesna-dev/cli init --ci again"));

      await writeFile(file, workflow(dir, "", "x", { binding: BINDING }).replace("      id-token: write\n", ""));
      got = await check();
      assert.deepEqual(got.ci, { workflow: ".github/workflows/tesna.yml", mode: "none" });
      assert.deepEqual(got.texts, ["ok: CI: .github/workflows/tesna.yml runs tesna prove", "warn: The workflow has a binding code but its job lacks `permissions: id-token: write`, so GitHub gives the run no identity token"]);
      assert.ok(got.fixes.includes("Add id-token: write to the job's permissions"));

      await writeFile(file, workflow(dir, "", "x", {}).replace("      id-token: write\n", ""));
      got = await check();
      assert.deepEqual(got.texts, ["ok: CI: .github/workflows/tesna.yml runs tesna prove", "warn: The workflow sends no TESNA_TOKEN and its job lacks `permissions: id-token: write`, so its upload has no credentials"]);
      assert.ok(got.fixes.some((f) => f.startsWith("Add id-token: write to the job's permissions, or give the Tesna step token: ${{ secrets.TESNA_TOKEN }}. To trust the repository: npx @tesna-dev/cli init --ci")));
    });
  } finally {
    server.close();
  }
});

test("a binding code that was collected but never written is reused, not asked for again", async () => {
  const { server, seen, url } = await fakeTesna({ trust: WAITING, tokens: [PENDING] });
  try {
    await inRepo(async (dir) => {
      await writeFile(pendingFile(dir), JSON.stringify({ url, repository: "acme/shop", project: "TES", request_code: "secret-request-code", approval_url: "https://app.example.test/trust/abc", binding_code: BINDING }));
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.ok);
      assert.match(await read(dir, ".github/workflows/tesna.yml"), new RegExp(`binding: "${BINDING}"`));
      assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false);
      assert.equal(seen.tokenPolls.length, 0);
      assert.equal(existsSync(pendingFile(dir)), false);
    });
  } finally {
    server.close();
  }
});

test("collecting maps each answer to a state, and a throttled poll is just not yet", async () => {
  const states: [number, unknown, string][] = [
    [202, { status: "pending" }, "pending"],
    [429, { error: "slow down" }, "pending"],
    [403, { error: "declined" }, "declined"],
    [410, { error: "gone" }, "gone"],
    [404, { error: "Not found" }, "off"],
    [200, APPROVED.body, "approved"],
  ];
  for (const [status, body, state] of states) {
    const { server, url } = await fakeTesna({ tokens: [{ status, body }] });
    try {
      assert.equal((await collectBinding(url, "code")).state, state, String(status));
    } finally {
      server.close();
    }
  }
  const { server, url } = await fakeTesna({ tokens: [{ status: 503, body: {} }] });
  try {
    await assert.rejects(collectBinding(url, "code"), (e: { code: number }) => e.code === EXIT.unreachable);
  } finally {
    server.close();
  }
});
