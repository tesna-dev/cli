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
const BOUND = { id: "e1", status: "active", repository: "acme/shop", project: { id: "p1", key: "TES", name: "Tesna" }, repository_id: 812734551, owner_id: 1, note: "Already trusted." };
const UNBOUND = { ...BOUND, repository_id: null, owner_id: null };
const ADMIN = { name: "Acme", slug: "acme", url: "https://app.example.test/acme", role: "owner" };

type Reply = { status: number; body: unknown };
type Script = { trust?: unknown; tokens?: Reply[]; projects?: unknown; projectsReply?: Reply; refuse?: Reply; away?: string };
type Seen = { tools: { name: string; args: Record<string, unknown> }[]; tokenPolls: { request_code: string }[]; headers: { path: string; headers: IncomingHttpHeaders }[] };

async function fakeTesna(script: Script = {}) {
  const seen: Seen = { tools: [], tokenPolls: [], headers: [] };
  const queue = [...(script.tokens ?? [])];
  const trusts = Array.isArray(script.trust) ? [...script.trust] : undefined;
  const nextTrust = () => (trusts ? (trusts.length > 1 ? trusts.shift() : trusts[0]) : script.trust);
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.headers.push({ path: req.url ?? "", headers: req.headers });
      const send = (status: number, data: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.url === "/api/v1/projects") return script.projectsReply ? send(script.projectsReply.status, script.projectsReply.body) : send(200, script.projects ?? { projects: [{ key: "TES", name: "Tesna" }], workspace: ADMIN });
      if (req.url === "/api/v1/trusted-repositories/token") {
        seen.tokenPolls.push(JSON.parse(body));
        const next = queue.length > 1 ? queue.shift()! : queue[0];
        return next ? send(next.status, next.body) : send(404, { error: "Not found" });
      }
      if (req.url === "/api/v1/away") return res.writeHead(307, { location: script.away }).end();
      if (req.url === "/api/v1/same") return res.writeHead(307, { location: "/api/v1/refuse" }).end();
      if (req.url?.startsWith("/api/v1/stories/")) return send(200, { title: "Pay with a gift card", test_cases: [{ title: "Covers part of the order", test_key: "tes-1.part" }] });
      if (req.url?.startsWith("/api/v1/runs/ingest")) return send(201, { matched: 1 });
      if (req.url === "/api/v1/refuse") return send(script.refuse?.status ?? 403, script.refuse?.body);
      if (req.url === "/api/v1/mcp") {
        const { name, arguments: args } = JSON.parse(body).params;
        seen.tools.push({ name, args });
        const answer = (name === "trust_repository" ? nextTrust() : {}) as { rpcError?: string; toolError?: string } | undefined;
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
  [403, "repository_not_trusted", /^acme\/shop isn't trusted by a Tesna project, or the binding code in the workflow is missing, wrong, expired \(a code works for one day\) or already used\. Run `npx @tesna-dev\/cli init --ci` in the repository: it asks Tesna again, you approve the link, and it updates the binding code in the workflow, which you commit\. If Tesna answers that the repository is already trusted, a workspace owner or admin revokes its entry in Settings > API keys first \(for example after the repository was deleted and re-created\), then run it again\.$/, EXIT.failed],
  [403, "name_mismatch", /^acme\/shop isn't the name that was approved, so Tesna cancelled that approval\. Run `npx @tesna-dev\/cli init --ci --repository acme\/shop` with the name GitHub shows now, approve the link, and commit the workflow it updates\.$/, EXIT.failed],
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
    const res = await request("/api/v1/refuse", {}, { keyless: true });
    assert.equal(res.status, 200);
    const sent = seen.headers.at(-1)!.headers;
    assert.equal(sent.authorization, "Bearer eyJhbGciOiJSUzI1NiJ9.eyJmYWtlIjoxfQ.c2ln");
    assert.equal(sent["x-tesna-binding"], BINDING);
    assert.equal(github.calls[0].audience, process.env.TESNA_URL);
    process.env.TESNA_BINDING = "";
    await request("/api/v1/refuse", {}, { keyless: true });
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
    await request("/api/v1/refuse", {}, { keyless: true });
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
      await assert.rejects(request("/api/v1/refuse", {}, { keyless: true }), (e: { code: number; message: string }) => sentence.test(e.message) && e.code === exit, code);
    }
    Object.assign(refuse, { status: 403, body: { error: "This key can't reach that project" } });
    assert.equal((await request("/api/v1/refuse", {}, { keyless: true })).status, 403);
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
      request("/api/v1/refuse", {}, { keyless: true }),
      (e: { code: number; message: string }) =>
        e.code === EXIT.usage &&
        e.message === "This job has no credentials for Tesna. Add `permissions: id-token: write` to the job and run `npx @tesna-dev/cli init --ci` to trust this repository, or set the TESNA_TOKEN secret. Pull requests from forks get no GitHub identity token, so Tesna prove can't run on them.",
    );
    delete process.env.GITHUB_ACTIONS;
    await assert.rejects(request("/api/v1/refuse", {}, { keyless: true }), (e: { message: string }) => /^Not signed in\./.test(e.message));
  } finally {
    delete process.env.GITHUB_ACTIONS;
    server.close();
  }
});

test("init --ci without a terminal prints the approval link, stops with exit 1, and a second run collects the code and writes the workflow", async () => {
  const { server, seen } = await fakeTesna({ trust: [WAITING, BOUND], tokens: [PENDING, APPROVED] });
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
      assert.match(third.out, /Nothing to write: everything is already set up\.\n\n\.github\/workflows\/tesna\.yml already runs tesna prove, and Tesna already trusts acme\/shop for project TES, so nothing changed\./);
      assert.equal(seen.tokenPolls.length, 2);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 2);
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

const GITHUB_REMOTE = "https://github.com/acme/shop.git";

const FALLBACKS: [string, Script, string | null, RegExp][] = [
  ["a Tesna that doesn't list the tool", { trust: { rpcError: "Unknown tool: trust_repository" } }, GITHUB_REMOTE, /^This Tesna doesn't offer keyless CI, so the workflow uses a CI key\.\nAdded \.github\/workflows\/tesna\.yml: it runs tesna prove on every pull request\. It needs a CI key:\n/m],
  ["a Tesna that answers something else", {}, GITHUB_REMOTE, /^This Tesna doesn't offer keyless CI, so the workflow uses a CI key\.$/m],
  ["a member who is not an admin, told by the server", { trust: { toolError: "Only workspace owners and admins can trust repositories." } }, GITHUB_REMOTE, /^Only a workspace owner or admin can trust a repository, and you aren't one here, so the workflow uses a CI key\.$/m],
  ["a member who is not an admin, told by the role", { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace: { ...ADMIN, role: "member" } } }, GITHUB_REMOTE, /^Only a workspace owner or admin can trust a repository, and you aren't one here, so the workflow uses a CI key\.$/m],
  ["a token that can only read", { trust: { toolError: "This token is read only. Create one that can update progress in Settings · Agents." } }, GITHUB_REMOTE, /^Your saved sign-in can't ask Tesna to trust a repository \(run `tesna login` again for that\), so the workflow uses a CI key\.$/m],
];

test("init --ci falls back to the key instructions only when keyless truly isn't available, and says why in one line", async () => {
  for (const [name, script, remote, why] of FALLBACKS) {
    const { server } = await fakeTesna(script);
    try {
      await inRepo(async (dir) => {
        const res = await transcript(() => run(["init", "--ci"]));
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

const AGAIN = "Run `npx @tesna-dev/cli init --ci` again when that is sorted out.";
const NOT_FINISHED: [string, Script, string | null, RegExp][] = [
  ["a rate limit", { trust: { toolError: "Too many trust requests for this workspace. Try again in 42 minutes." } }, GITHUB_REMOTE, new RegExp(`^Not finished: Tesna wouldn't take the request to trust acme/shop: Too many trust requests for this workspace\\. Try again in 42 minutes\\. No workflow was written\\. ${AGAIN.replace(/[.`/]/g, "\\$&")}$`, "m")],
  ["the entry cap", { trust: { toolError: "This workspace already has 25 trusted repositories and pending requests. Revoke or decline some in Settings > API keys first." } }, GITHUB_REMOTE, /^Not finished: Tesna wouldn't take the request to trust acme\/shop: This workspace already has 25 trusted repositories and pending requests\. Revoke or decline some in Settings > API keys first\. No workflow was written\. Run `npx @tesna-dev\/cli init --ci` again when that is sorted out\.$/m],
  ["another request at the same moment", { trust: { toolError: "Another request for acme/shop was made at the same moment. Try again." } }, GITHUB_REMOTE, /^Not finished: Tesna wouldn't take the request to trust acme\/shop: Another request for acme\/shop was made at the same moment\. Try again\. No workflow was written\. Run `npx @tesna-dev\/cli init --ci` again when that is sorted out\.$/m],
  ["a repository another project trusts", { trust: { toolError: "acme/shop is already trusted by project CHE. A repository can be trusted by one project per workspace: revoke it in Settings > API keys first." } }, GITHUB_REMOTE, /^Not finished: Tesna wouldn't take the request to trust acme\/shop: acme\/shop is already trusted by project CHE\. A repository can be trusted by one project per workspace: revoke it in Settings > API keys first\. No workflow was written\. Run `npx @tesna-dev\/cli init --ci` again when that is sorted out\.$/m],
  ["a folder with no remote", { trust: WAITING }, null, /^Not finished: Keyless CI needs the GitHub repository's name, and this folder's origin remote is missing or isn't a github\.com address the CLI can read \(a host alias such as git@work:acme\/shop\.git isn't\)\. Run `npx @tesna-dev\/cli init --ci --repository owner\/name` with the name GitHub shows\. On GitHub Enterprise Server keyless CI isn't offered \(Tesna trusts tokens issued by github\.com\): use the key-based workflow in the README\. No workflow was written\.$/m],
  ["a remote that is not GitHub", { trust: WAITING }, "https://gitlab.com/acme/shop.git", /^Not finished: Keyless CI needs the GitHub repository's name/m],
  ["an ssh alias for GitHub", { trust: WAITING }, "git@gh-work:acme/shop.git", /^Not finished: Keyless CI needs the GitHub repository's name.*--repository owner\/name/m],
  ["a request declined in the browser", { trust: WAITING, tokens: [{ status: 403, body: { error: "declined" } }] }, GITHUB_REMOTE, /^Not finished: The request to trust acme\/shop was declined in the browser, so no workflow was written\. Run `npx @tesna-dev\/cli init --ci` to ask again, and have a workspace owner or admin approve the new link\.$/m],
];

test("every other refusal is not finished: exit 1, no workflow, no key instructions, and the exact next step", async () => {
  for (const [name, script, remote, why] of NOT_FINISHED) {
    const { server } = await fakeTesna(script);
    try {
      await inRepo(async (dir) => {
        let res = await transcript(() => run(["init", "--ci"]));
        if (name === "a request declined in the browser") res = await transcript(() => run(["init", "--ci"]));
        assert.equal(res.code, EXIT.failed, name);
        assert.match(res.out, why, name);
        assert.doesNotMatch(res.out, /CI key|Nothing to write: everything is already set up/, name);
        assert.equal(existsSync(join(dir, ".github", "workflows", "tesna.yml")), false, name);
        assert.match(res.out, /Wrote tesna\.yaml|Nothing written yet/, name);
      }, remote);
    } finally {
      server.close();
    }
  }
});

test("a rate-limited first ask is not finished, and the rerun asks again and finishes", async () => {
  const { server, seen } = await fakeTesna({ trust: [{ toolError: "Too many trust requests for this workspace. Try again in 3 minutes." }, WAITING], tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const first = await transcript(() => run(["init", "--ci"]));
      assert.equal(first.code, EXIT.failed);
      assert.equal(existsSync(join(dir, ".github", "workflows", "tesna.yml")), false);
      assert.equal(existsSync(pendingFile(dir)), false);
      const second = await transcript(() => run(["init", "--ci"]));
      assert.equal(second.code, EXIT.failed);
      assert.match(second.out, /Not finished: Tesna is waiting/);
      const third = await transcript(() => run(["init", "--ci"]));
      assert.equal(third.code, EXIT.ok);
      assert.match(await read(dir, ".github/workflows/tesna.yml"), new RegExp(`binding: "${BINDING}"`));
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 2);
    });
  } finally {
    server.close();
  }
});

test("an ssh alias remote is not finished, and --repository gives the name that finishes it", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const first = await transcript(() => run(["init", "--ci"]));
      assert.equal(first.code, EXIT.failed);
      assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false);
      const asked = await transcript(() => run(["init", "--ci", "--repository", "acme/shop"]));
      assert.equal(asked.code, EXIT.failed);
      assert.match(asked.out, /Not finished: Tesna is waiting/);
      assert.match(asked.out, /Then run this again to write \.github\/workflows\/tesna\.yml:\n {2}npx @tesna-dev\/cli init --ci --repository acme\/shop/);
      const done = await transcript(() => run(["init", "--ci", "--repository", "acme/shop"]));
      assert.equal(done.code, EXIT.ok);
      assert.match(await read(dir, ".github/workflows/tesna.yml"), new RegExp(`binding: "${BINDING}"`));
    }, "git@gh-work:acme/shop.git");
  } finally {
    server.close();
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
      assert.match(res.out, /Not finished: Tesna already has an approval for acme\/shop that no workflow has used yet, and its one-time binding code was handed out earlier, so it can't be given again\. A workspace owner or admin revokes it in Settings > API keys, then run `npx @tesna-dev\/cli init --ci` again\. Left alone, it stops counting a day after the code was issued, and `npx @tesna-dev\/cli init --ci` then asks again\./);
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

test("init --ci --dry-run asks Tesna for nothing, with or without a workflow", async () => {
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
      const res = await transcript(() => run(["init", "--ci", "--dry-run"]));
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
        "ok: The workflow has no binding code, which is right once Tesna has bound the repository on its first run",
      ]);
      assert.ok(got.fixes.includes("If a run is refused as not trusted, run npx @tesna-dev/cli init --ci again: it asks Tesna and puts a new binding code in this file"));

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

const OLD_BINDING = "b2xkYmluZGluZ2NvZGUxMjM0NTY3";
const TEST_COMMAND = "npx vitest run {files} --reporter=junit --outputFile={junit}";

async function keylessWorkflowIn(dir: string, binding: string | null = OLD_BINDING) {
  await mkdir(join(dir, ".github", "workflows"), { recursive: true });
  const text = workflow(dir, "", TEST_COMMAND, { binding: binding ?? undefined });
  await writeFile(join(dir, ".github", "workflows", "tesna.yml"), text);
  return text;
}

const differing = (before: string, after: string) => {
  const a = before.split("\n");
  const b = after.split("\n");
  return a.length === b.length ? b.filter((line, i) => line !== a[i]) : ["(line count changed)"];
};

test("init --ci on a keyless workflow whose binding code ran out asks Tesna again and rewrites only the binding line", async () => {
  const { server, seen } = await fakeTesna({ trust: [WAITING, BOUND], tokens: [PENDING, APPROVED] });
  try {
    await inRepo(async (dir) => {
      const before = await keylessWorkflowIn(dir);
      const first = await transcript(() => run(["init", "--ci"]));
      assert.equal(first.code, EXIT.failed);
      assert.match(first.out, /Not finished: Tesna is waiting for a workspace owner or admin to approve it\./);
      assert.match(first.out, /Then run this again to update \.github\/workflows\/tesna\.yml:\n {2}npx @tesna-dev\/cli init --ci\n/);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), before);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);

      const still = await transcript(() => run(["init", "--ci"]));
      assert.equal(still.code, EXIT.failed);
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), before);

      const done = await transcript(() => run(["init", "--ci"]));
      assert.equal(done.code, EXIT.ok);
      assert.match(done.out, /\nUpdated \.github\/workflows\/tesna\.yml: just the binding code changed\. Commit it as it is, push, and open or update a pull request\. The code works for one day: if no run uses it by then, run `npx @tesna-dev\/cli init --ci` again\.\n/);
      const after = await read(dir, ".github/workflows/tesna.yml");
      assert.deepEqual(differing(before, after), [`          binding: "${BINDING}"`]);
      assert.doesNotMatch(done.out + done.err + first.out + first.err, new RegExp(`${BINDING}|${OLD_BINDING}|secret-request-code`));
      assert.equal(existsSync(pendingFile(dir)), false);

      const settled = await transcript(() => run(["init", "--ci"]));
      assert.equal(settled.code, EXIT.ok);
      assert.match(settled.out, /\.github\/workflows\/tesna\.yml already runs tesna prove, and Tesna already trusts acme\/shop for project TES, so nothing changed\. If runs are still refused as not trusted or as changed owner \(the repository was deleted and re-created, or moved to another owner\), a workspace owner or admin revokes its entry in Settings > API keys, then run `npx @tesna-dev\/cli init --ci` again\./);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), after);
    });
  } finally {
    server.close();
  }
});

test("a workflow written after the repository was bound gets its new binding code added, and nothing else changes", async () => {
  const { server } = await fakeTesna({ trust: WAITING, tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const before = await keylessWorkflowIn(dir, null);
      await transcript(() => run(["init", "--ci"]));
      const done = await transcript(() => run(["init", "--ci"]));
      assert.equal(done.code, EXIT.ok);
      assert.equal((await read(dir, ".github/workflows/tesna.yml")).replace(`        with:\n          binding: "${BINDING}"\n`, ""), before);
    });
  } finally {
    server.close();
  }
});

test("a keyless workflow whose repository Tesna already trusts is left exactly as it is, and says so", async () => {
  for (const [name, trust, line] of [
    ["bound", BOUND, /already trusts acme\/shop for project TES, so nothing changed\./],
    ["approved but not yet used", UNBOUND, /Tesna has an approval for acme\/shop that no run has used yet, and the binding code in the workflow works for one day after it was issued, so nothing changed\. Commit and push the workflow\. If no run uses the code in time, run `npx @tesna-dev\/cli init --ci` again\./],
  ] as const) {
    const { server } = await fakeTesna({ trust });
    try {
      await inRepo(async (dir) => {
        const before = await keylessWorkflowIn(dir);
        const res = await transcript(() => run(["init", "--ci"]));
        assert.equal(res.code, EXIT.ok, name);
        assert.match(res.out, line, name);
        assert.doesNotMatch(res.out, /Nothing to write: everything is already set up\.\n\nNot finished/, name);
        assert.equal(await read(dir, ".github/workflows/tesna.yml"), before, name);
      });
    } finally {
      server.close();
    }
  }
});

test("an existing key-based workflow is left alone with one line on how to switch, and Tesna isn't asked", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING });
  try {
    await inRepo(async (dir) => {
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      const mine = workflow(dir, "", TEST_COMMAND);
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), mine);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.ok);
      assert.match(res.out, /\n\.github\/workflows\/tesna\.yml already runs tesna prove with a CI key, so init left it alone\. To switch to keyless CI, delete \.github\/workflows\/tesna\.yml and run `npx @tesna-dev\/cli init --ci` again\.\n/);
      assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), mine);
    });
  } finally {
    server.close();
  }
});

test("a keyless workflow that keeps its code where init can't rewrite it is reported before Tesna is asked", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING });
  try {
    await inRepo(async (dir) => {
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      const mine = "on: pull_request\njobs:\n  prove:\n    permissions:\n      id-token: write\n    steps:\n      - run: npx @tesna-dev/cli prove\n        env:\n          TESNA_BINDING: ${{ secrets.TESNA_BINDING_CODE }}\n";
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), mine);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.failed);
      assert.match(res.out, /Not finished: \.github\/workflows\/tesna\.yml holds its binding code, or the step that takes it, where init can't safely rewrite it, so it asked Tesna for nothing and changed nothing\. Delete the file and run `npx @tesna-dev\/cli init --ci` to write a new one\./);
      assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), mine);
    });
  } finally {
    server.close();
  }
});

test("a name Tesna cancelled is asked for again with --repository, and the new code goes into the same file", async () => {
  const { server, seen } = await fakeTesna({ trust: { ...WAITING, repository: "acme/renamed" }, tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const before = await keylessWorkflowIn(dir);
      await transcript(() => run(["init", "--ci", "--repository", "acme/renamed"]));
      assert.deepEqual(seen.tools.find((t) => t.name === "trust_repository")?.args, { project: "TES", repository: "acme/renamed" });
      const done = await transcript(() => run(["init", "--ci", "--repository", "acme/renamed"]));
      assert.equal(done.code, EXIT.ok);
      assert.deepEqual(differing(before, await read(dir, ".github/workflows/tesna.yml")), [`          binding: "${BINDING}"`]);
    });
  } finally {
    server.close();
  }
});

test("a refusal on an existing keyless workflow says the workflow was not changed", async () => {
  const { server } = await fakeTesna({ trust: { toolError: "Too many trust requests for this workspace. Try again in 42 minutes." } });
  try {
    await inRepo(async (dir) => {
      const before = await keylessWorkflowIn(dir);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.failed);
      assert.match(res.out, /^Not finished: Tesna wouldn't take the request to trust acme\/shop: Too many trust requests for this workspace\. Try again in 42 minutes\. The workflow was not changed\. Run `npx @tesna-dev\/cli init --ci` again when that is sorted out\.$/m);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), before);
    });
  } finally {
    server.close();
  }
});

const crlf = (text: string) => text.replace(/\n/g, "\r\n");
const LEFT = /\n\.github\/workflows\/tesna\.yml already runs tesna prove, so init left it as it is\. When a run is refused, a workspace owner or admin renews the binding code with `npx @tesna-dev\/cli init --ci`\.\n/;

test("a CRLF keyless workflow with a binding code gets one new value, keeps its line endings, and stays valid", async () => {
  const { server } = await fakeTesna({ trust: [WAITING, BOUND], tokens: [APPROVED] });
  try {
    await inRepo(async (dir) => {
      const lf = await keylessWorkflowIn(dir);
      const before = crlf(lf);
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), before);
      await transcript(() => run(["init", "--ci"]));
      const done = await transcript(() => run(["init", "--ci"]));
      assert.equal(done.code, EXIT.ok);
      assert.match(done.out, /Updated \.github\/workflows\/tesna\.yml: just the binding code changed\./);
      const after = await read(dir, ".github/workflows/tesna.yml");
      assert.equal(after, crlf(lf.replace(OLD_BINDING, BINDING)));
      assert.equal(after.match(/binding:/g)?.length, 1);
      assert.doesNotMatch(done.out + done.err, new RegExp(`${BINDING}|${OLD_BINDING}`));
    });
  } finally {
    server.close();
  }
});

test("a layout init can't safely rewrite is refused before Tesna is asked, so no code is burned and nothing is written", async () => {
  const head = "on: pull_request\njobs:\n  prove:\n    permissions:\n      id-token: write\n    steps:\n      - uses: tesna-dev/cli@v0\n";
  const layouts: [string, string][] = [
    ["flow style with", `${head}        with: { binding: "${OLD_BINDING}" }\n`],
    ["a block scalar binding", `${head}        with:\n          binding: >-\n            ${OLD_BINDING}\n`],
    ["a secrets value", `${head}        with:\n          binding: \${{ secrets.TESNA_BINDING }}\n`],
    ["two bindings", `${head}        with:\n          binding: a\n          binding: b\n`],
    ["a CRLF file with no final newline", crlf(head).trimEnd()],
  ];
  for (const [name, text] of layouts) {
    const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [APPROVED] });
    try {
      await inRepo(async (dir) => {
        await mkdir(join(dir, ".github", "workflows"), { recursive: true });
        await writeFile(join(dir, ".github", "workflows", "tesna.yml"), text);
        const res = await transcript(() => run(["init", "--ci"]));
        assert.equal(res.code, EXIT.failed, name);
        assert.match(res.out, /Not finished: \.github\/workflows\/tesna\.yml holds its binding code, or the step that takes it, where init can't safely rewrite it, so it asked Tesna for nothing and changed nothing\./, name);
        assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false, name);
        assert.equal(seen.tokenPolls.length, 0, name);
        assert.equal(existsSync(pendingFile(dir)), false, name);
        assert.equal(await read(dir, ".github/workflows/tesna.yml"), text, name);
      });
    } finally {
      server.close();
    }
  }
});

const CANNOT_ASK: [string, Script][] = [
  ["a member, told by the role", { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace: { ...ADMIN, role: "member" } }, trust: BOUND }],
  ["a member, told by the server", { projects: { projects: [{ key: "TES", name: "Tesna" }], workspace: { name: "Acme", slug: "acme", url: "https://app.example.test/acme" } }, trust: { toolError: "Only workspace owners and admins can trust repositories." } }],
  ["a token that can only read", { trust: { toolError: "This token is read only. Create one that can update progress in Settings · Agents." } }],
  ["a Tesna without the tool", { trust: { rpcError: "Unknown tool: trust_repository" } }],
];

test("someone who can't ask Tesna for trust leaves a healthy keyless workflow as it is: exit 0, one line, nothing asked of a member", async () => {
  for (const [name, script] of CANNOT_ASK) {
    for (const args of [["init", "--ci"], ["init", "--hooks", "--ci"]]) {
      const { server, seen } = await fakeTesna(script);
      try {
        await inRepo(async (dir) => {
          const before = await keylessWorkflowIn(dir);
          const res = await transcript(() => run(args));
          assert.equal(res.code, EXIT.ok, `${name} ${args.join(" ")}`);
          assert.match(res.out, LEFT, name);
          assert.doesNotMatch(res.out, /Not finished/, name);
          assert.equal(await read(dir, ".github/workflows/tesna.yml"), before, name);
          assert.equal(existsSync(pendingFile(dir)), false, name);
          if (name === "a member, told by the role") assert.equal(seen.tools.some((t) => t.name === "trust_repository"), false, name);
          const json = await transcript(() => run([...args, "--json"]));
          assert.equal(json.code, EXIT.ok, name);
          assert.equal(JSON.parse(json.out).ci.mode, "left", name);
        });
      } finally {
        server.close();
      }
    }
  }
});

test("an owner or admin who is refused for another reason still gets the blocked message on a keyless workflow", async () => {
  const { server } = await fakeTesna({ trust: { toolError: "Too many trust requests for this workspace. Try again in 42 minutes." } });
  try {
    await inRepo(async (dir) => {
      await keylessWorkflowIn(dir);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.failed);
      assert.doesNotMatch(res.out, LEFT);
    });
  } finally {
    server.close();
  }
});

test("a keyless workflow with no binding code and an approval nobody used is blocked, with the revoke instruction", async () => {
  const { server } = await fakeTesna({ trust: UNBOUND });
  try {
    await inRepo(async (dir) => {
      const before = await keylessWorkflowIn(dir, null);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.failed);
      assert.match(res.out, /^Not finished: Tesna already has an approval for acme\/shop that no workflow has used yet, and its one-time binding code was handed out earlier, so it can't be given again\. A workspace owner or admin revokes it in Settings > API keys, then run `npx @tesna-dev\/cli init --ci` again\.$/m);
      assert.doesNotMatch(res.out, /Commit and push the workflow|nothing changed/);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), before);
      const json = await transcript(() => run(["init", "--ci", "--json"]));
      assert.equal(json.code, EXIT.failed);
      assert.equal(JSON.parse(json.out).ci.mode, "blocked");
    });
  } finally {
    server.close();
  }
});

test("another action's binding input does not count as the Tesna step's code", async () => {
  const { server } = await fakeTesna({ trust: UNBOUND });
  try {
    await inRepo(async (dir) => {
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      const text = `on: pull_request\njobs:\n  prove:\n    permissions:\n      id-token: write\n    steps:\n      - uses: acme/deploy@v1\n        with:\n          binding: prod-db\n      - uses: tesna-dev/cli@v0\n`;
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), text);
      const res = await transcript(() => run(["init", "--ci"]));
      assert.equal(res.code, EXIT.failed);
      assert.match(res.out, /Not finished: Tesna already has an approval for acme\/shop/);
      assert.equal(await read(dir, ".github/workflows/tesna.yml"), text);
    });
  } finally {
    server.close();
  }
});

test("prove says credentials only for a 401 or 403, and otherwise the status Tesna answered to the first check", async () => {
  for (const [status, body, expected] of [
    [403, { error: "nope" }, /^Tesna refused the credentials this run sends before any test ran \(it answered 403: nope\)\.$/],
    [404, { error: "Not found" }, /^Tesna answered 404 to the first check, before any test ran: Not found\.$/],
    [429, {}, /^Tesna answered 429 to the first check, before any test ran\.$/],
    [400, { error: "bad" }, /^Tesna answered 400 to the first check, before any test ran: bad\.$/],
  ] as const) {
    const { server } = await fakeTesna({ projectsReply: { status, body } });
    try {
      await provableRepo(async (_dir, mark) => {
        await assert.rejects(
          transcript(() => run(["prove"])),
          (e: { code: number; message: string }) => e.code === EXIT.failed && expected.test(e.message),
          String(status),
        );
        assert.equal(existsSync(mark), false);
      });
    } finally {
      server.close();
    }
  }
});

test("agent commands in a keyless job never ask GitHub for a token or send one, and say they need a sign-in", async () => {
  const github = await fakeGithub();
  const { server, seen } = await fakeTesna();
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret", TESNA_BINDING: BINDING, GITHUB_ACTIONS: "true" });
  delete process.env.TESNA_TOKEN;
  process.env.XDG_CONFIG_HOME = "/nonexistent-tesna-test";
  try {
    for (const argv of [["todo"], ["story", "TES-1"], ["start", "TES-1"], ["agree"], ["agree", "TES-1", "1"]]) {
      await assert.rejects(
        run(argv),
        (e: { code: number; message: string }) => e.code === EXIT.usage && e.message === "Agent commands need a Tesna sign-in (`tesna login`) or an agent token in TESNA_TOKEN. A GitHub Actions job's identity token only works for `tesna prove`.",
        argv.join(" "),
      );
    }
    assert.equal(github.calls.length, 0);
    assert.equal(seen.headers.length, 0);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING", "GITHUB_ACTIONS"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("a JSON-RPC style refusal never prints as [object Object]", async () => {
  const github = await fakeGithub();
  const refuse: Reply = { status: 401, body: { jsonrpc: "2.0", id: null, error: { code: -32001, message: "This agent token is invalid or was revoked." } } };
  const { server } = await fakeTesna({ refuse });
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t" });
  delete process.env.TESNA_TOKEN;
  try {
    await assert.rejects(request("/api/v1/refuse", {}, { keyless: true }), (e: { message: string }) => e.message === "Tesna refused this job's GitHub identity token: This agent token is invalid or was revoked. Check that the job has `permissions: id-token: write`.");
    Object.assign(refuse, { body: { error: { code: 1 } } });
    await assert.rejects(request("/api/v1/refuse", {}, { keyless: true }), (e: { message: string }) => e.message === "Tesna refused this job's GitHub identity token. Check that the job has `permissions: id-token: write`.");
    assert.doesNotMatch(refusalError(401, { error: { code: 1 } } as never)?.message ?? "", /object/i);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

async function provableRepo(fn: (dir: string, mark: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-keyless-prove-"));
  const cwd = process.cwd();
  const mark = join(dir, "..", `${dir.split("/").pop()}.mark`);
  process.env.XDG_CONFIG_HOME = join(dir, ".config");
  process.env.TESNA_TEST_MARK = mark;
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await writeFile(join(dir, "tesna.yaml"), "project: TES\ntest: node mark.mjs {junit}\n");
  await writeFile(join(dir, "mark.mjs"), 'import { appendFileSync, writeFileSync } from "node:fs";\nappendFileSync(process.env.TESNA_TEST_MARK, "ran\\n");\nwriteFileSync(process.argv[2], \'<testsuites><testsuite name="s"><testcase name="tes-1.part covers"/></testsuite></testsuites>\');\n');
  await writeFile(join(dir, ".gitignore"), ".config\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  git("checkout", "-q", "-b", "tes-1-gift-cards");
  await writeFile(join(dir, "shop.test.js"), "// tes-1.part\n");
  git("add", "-A");
  git("commit", "-q", "-m", "TES-1");
  process.chdir(dir);
  try {
    await fn(dir, mark);
  } finally {
    process.chdir(cwd);
    delete process.env.TESNA_TEST_MARK;
    await rm(dir, { recursive: true, force: true });
    await rm(mark, { force: true });
  }
}

test("prove fails at once in a job with no credentials at all, before either test run", async () => {
  const { server, seen } = await fakeTesna();
  delete process.env.TESNA_TOKEN;
  try {
    await provableRepo(async (_dir, mark) => {
      process.env.GITHUB_ACTIONS = "true";
      try {
        await assert.rejects(
          transcript(() => run(["prove"])),
          (e: { code: number; message: string }) => e.code === EXIT.usage && /^This job has no credentials for Tesna\. Add `permissions: id-token: write`/.test(e.message),
        );
      } finally {
        delete process.env.GITHUB_ACTIONS;
      }
      assert.equal(existsSync(mark), false);
      assert.equal(seen.headers.length, 0);
    });
  } finally {
    server.close();
  }
});

test("prove makes one cheap authenticated request first, so a refusal comes before the test runs", async () => {
  const github = await fakeGithub();
  const { server, seen } = await fakeTesna({ projectsReply: { status: 403, body: { code: "repository_not_trusted", error: "the server's words" } } });
  delete process.env.TESNA_TOKEN;
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t", GITHUB_REPOSITORY: "acme/shop", TESNA_BINDING: BINDING });
  try {
    await provableRepo(async (_dir, mark) => {
      await assert.rejects(
        transcript(() => run(["prove"])),
        (e: { code: number; message: string }) => e.code === EXIT.failed && /^acme\/shop isn't trusted by a Tesna project/.test(e.message),
      );
      assert.equal(existsSync(mark), false);
      assert.deepEqual(seen.headers.map((h) => h.path), ["/api/v1/projects"]);
    });
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "GITHUB_REPOSITORY", "TESNA_BINDING"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("with a working key or a working keyless setup, prove still runs both test runs and uploads", async () => {
  const github = await fakeGithub();
  const { server, seen } = await fakeTesna();
  try {
    for (const mode of ["key", "keyless"]) {
      seen.headers.length = 0;
      if (mode === "key") process.env.TESNA_TOKEN = "tsn_key";
      else {
        delete process.env.TESNA_TOKEN;
        Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t", TESNA_BINDING: BINDING });
      }
      await provableRepo(async (_dir, mark) => {
        const res = await transcript(() => run(["prove", "--json"]));
        assert.equal((await readFile(mark, "utf8")).split("\n").filter(Boolean).length, 2, mode);
        assert.deepEqual(seen.headers.map((h) => h.path.split("?")[0]), ["/api/v1/projects", "/api/v1/stories/TES-1/test-cases", "/api/v1/runs/ingest", "/api/v1/stories/TES-1/artifacts"], mode);
        assert.equal(JSON.parse(res.out).uploaded, 1, mode);
      });
    }
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("after the wait runs out, the message drops the link that has expired and says to run it again", async () => {
  const { server } = await fakeTesna({ trust: { ...WAITING, expires_in: 1 }, tokens: [PENDING] });
  try {
    await inRepo(async (dir) => {
      const { result } = await asTerminal(() => transcript(() => run(["init", "--ci"])));
      assert.equal(result.code, EXIT.failed);
      assert.equal(result.err.includes("https://app.example.test/trust/abc"), true);
      assert.equal(result.out.includes("https://app.example.test/trust/abc"), false);
      assert.match(result.out, /\nNot finished: nobody approved the request in time, and its link has expired\. Run this again for a new link, then approve that one:\n {2}npx @tesna-dev\/cli init --ci\n/);
      assert.equal(existsSync(join(dir, ".github", "workflows", "tesna.yml")), false);
    });
  } finally {
    server.close();
  }
});

test("the pending request is shared by every checkout of the repository, so a rerun from another worktree doesn't ask again", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [PENDING, APPROVED] });
  try {
    await inRepo(async (dir) => {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
      git("add", "-A");
      git("commit", "-q", "-m", "start");
      const other = `${dir}-other`;
      git("worktree", "add", "-q", other, "-b", "other");
      try {
        await transcript(() => run(["init", "--ci"]));
        assert.equal(existsSync(pendingFile(dir)), true);
        process.chdir(other);
        const again = await transcript(() => run(["init", "--ci"]));
        assert.equal(again.code, EXIT.failed);
        assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);
        assert.equal(seen.tokenPolls.length, 1);
        const done = await transcript(() => run(["init", "--ci"]));
        assert.equal(done.code, EXIT.ok);
        assert.match(await read(other, ".github/workflows/tesna.yml"), new RegExp(`binding: "${BINDING}"`));
        assert.equal(existsSync(pendingFile(dir)), false);
        assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);
      } finally {
        process.chdir(dir);
        await rm(other, { recursive: true, force: true });
      }
    });
  } finally {
    server.close();
  }
});

test("a saved request is reused only for the same project as well as the same repository", async () => {
  const { server, seen } = await fakeTesna({ trust: WAITING, tokens: [PENDING], projects: { projects: [{ key: "TES", name: "Tesna" }, { key: "CHE", name: "Checkout" }], workspace: ADMIN } });
  try {
    await inRepo(async () => {
      await transcript(() => run(["init", "--ci", "--project", "TES"]));
      await transcript(() => run(["init", "--ci", "--project", "TES"]));
      assert.equal(seen.tools.filter((t) => t.name === "trust_repository").length, 1);
      await transcript(() => run(["init", "--ci", "--project", "CHE"]));
      const asks = seen.tools.filter((t) => t.name === "trust_repository");
      assert.equal(asks.length, 2);
      assert.deepEqual(asks[1].args, { project: "CHE", repository: "acme/shop" });
    });
  } finally {
    server.close();
  }
});

test("a request that carries a binding code or identity token never follows a redirect to another origin", async () => {
  const github = await fakeGithub();
  const elsewhere: IncomingHttpHeaders[] = [];
  const other = createServer((req, res) => {
    elsewhere.push(req.headers);
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const away = `http://127.0.0.1:${(other.address() as AddressInfo).port}/collect`;
  const { server, seen } = await fakeTesna({ away, refuse: { status: 200, body: { ok: true } } });
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t", TESNA_BINDING: BINDING });
  delete process.env.TESNA_TOKEN;
  try {
    await assert.rejects(
      request("/api/v1/away", { method: "POST", body: "{}" }, { keyless: true }),
      (e: { code: number; message: string }) =>
        e.code === EXIT.failed &&
        e.message === `Tesna answered with a redirect to another address (${new URL(away).origin}). The CLI doesn't send a GitHub identity token, a binding code or a request code to another address, so it stopped. Check that TESNA_URL is the address Tesna itself serves.` &&
        !e.message.includes(BINDING),
    );
    assert.deepEqual(elsewhere, []);
    const res = await request("/api/v1/same", { method: "POST", body: "{}" }, { keyless: true });
    assert.equal(res.status, 200);
    const last = seen.headers.at(-1)!;
    assert.equal(last.path, "/api/v1/refuse");
    assert.equal(last.headers["x-tesna-binding"], BINDING);
    assert.match(String(last.headers.authorization), /^Bearer eyJ/);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING"]) delete process.env[key];
    server.close();
    other.close();
    github.server.close();
  }
});

test("keyless auth is refused over plain http to a host that isn't this machine", async () => {
  const github = await fakeGithub();
  const { server } = await fakeTesna();
  Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t", TESNA_BINDING: BINDING, TESNA_URL: "http://tesna.example.test" });
  delete process.env.TESNA_TOKEN;
  try {
    await assert.rejects(request("/api/v1/projects", {}, { keyless: true }), (e: { code: number; message: string }) => e.code === EXIT.usage && e.message === "Keyless CI won't send GitHub's identity token or a binding code over plain http to http://tesna.example.test. Set TESNA_URL to its https address.");
    assert.equal(github.calls.length, 0);
  } finally {
    for (const key of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "TESNA_BINDING"]) delete process.env[key];
    server.close();
    github.server.close();
  }
});

test("a rerun in the waiting state doesn't claim there is nothing to write", async () => {
  const { server } = await fakeTesna({ trust: WAITING, tokens: [PENDING] });
  try {
    await inRepo(async () => {
      await transcript(() => run(["init", "--ci"]));
      const again = await transcript(() => run(["init", "--ci"]));
      assert.equal(again.code, EXIT.failed);
      assert.doesNotMatch(again.out, /Nothing to write: everything is already set up/);
      assert.match(again.out, /^Project TES\. Nothing written yet\.\n\nNot finished: /);
    });
  } finally {
    server.close();
  }
});
