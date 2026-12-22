import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commentBody, marker, publish, publishStopped, statusDescription } from "../src/github.ts";

const MARKER = marker();
import type { Result, Verdict } from "../src/prove.ts";

const v = (verdict: Verdict["verdict"], title = verdict as string): Verdict => ({ story: "TES-1", title, test_key: "k", verdict });
const result = (verdicts: Verdict[], ok = false): Result => ({ commit: "abc1234def", stories: ["TES-1"], ok, verdicts });

test("the status description says how many agreed tests are proven, in at most 140 characters", () => {
  assert.equal(statusDescription(result([v("proven"), v("proven")])), "2 of 2 agreed tests proven: failed before, pass after");
  assert.equal(
    statusDescription(result([v("proven"), v("proven"), v("proven"), v("proves_nothing"), v("fails")])),
    "3 of 5 agreed tests proven · 1 proves nothing · 1 fails",
  );
  assert.equal(statusDescription(result([v("proven"), v("guard")])), "1 of 1 agreed tests proven: failed before, pass after · 1 guard still passes");
  const many = statusDescription(result(Array.from({ length: 300 }, (_, i) => v(["proves_nothing", "fails", "not_run", "no_baseline", "not_automated"][i % 5] as Verdict["verdict"]))));
  assert.ok(many.length <= 140);
});

test("the status description counts only agreed tests and says how many are assumed", () => {
  const assumed = (verdict: Verdict["verdict"]): Verdict => ({ ...v(verdict), assumed: true });
  assert.equal(statusDescription(result([v("proven"), assumed("proven")])), "1 of 1 agreed tests proven: failed before, pass after · 1 assumed, not agreed yet");
  assert.equal(statusDescription(result([v("proven"), v("fails"), assumed("fails"), assumed("proven")])), "1 of 2 agreed tests proven · 2 assumed, not agreed yet · 2 fail");
  assert.equal(statusDescription(result([assumed("proven"), assumed("proven")])), "No agreed tests yet · 2 assumed, not agreed yet · agree TES-1 in Tesna, then run this again");
  assert.equal(statusDescription(result([v("guard"), assumed("proven")])), "No agreed tests to prove yet · 1 assumed, not agreed yet · agree TES-1 in Tesna, then run this again · 1 guard still passes");
  assert.equal(statusDescription(result([v("guard"), assumed("fails")])), "No agreed tests to prove yet · 1 assumed, not agreed yet · 1 fails · 1 guard still passes");
});

test("a story that rests on assumed test cases alone never reads as success in the status, even next to a proven one", () => {
  const other: Verdict = { ...v("proven"), story: "TES-2", assumed: true };
  assert.equal(statusDescription(result([v("proven"), other])), "1 of 1 agreed tests proven · 1 assumed, not agreed yet · agree TES-2 in Tesna, then run this again");
});

test("a failing assumed test case never reads as success in the status", () => {
  const assumed = (verdict: Verdict["verdict"]): Verdict => ({ ...v(verdict), assumed: true });
  assert.equal(statusDescription(result([v("proven"), v("proven"), assumed("fails")])), "2 of 2 agreed tests proven · 1 assumed, not agreed yet · 1 fails");
  assert.equal(statusDescription(result([v("proven"), assumed("proves_nothing"), assumed("not_run")])), "1 of 1 agreed tests proven · 2 assumed, not agreed yet · 1 proves nothing · 1 test didn't run");
  assert.equal(statusDescription(result([v("proven"), assumed("proven"), assumed("guard")])), "1 of 1 agreed tests proven: failed before, pass after · 2 assumed, not agreed yet");
});

test("the comment marks assumed test cases and says nobody has agreed them", () => {
  const assumed = (verdict: Verdict["verdict"], title: string): Verdict => ({ ...v(verdict, title), assumed: true });
  const body = commentBody(result([v("proven", "Agreed one"), assumed("proven", "Assumed one")]));
  assert.match(body, /^<!-- tesna-prove -->\n### Tesna prove · 1 of 1 agreed test cases proven · 1 assumed, not agreed yet\n/);
  assert.match(body, /\| ✅ \| TES-1 \| Agreed one \| proven: fails without the change, passes with it \|\n/);
  assert.match(body, /\| ✅ \| TES-1 \| Assumed one \| proven: fails without the change, passes with it \(assumed, not agreed yet\) \|\n/);
  assert.match(body, /\n1 test case is assumed: nobody has agreed it yet\. Once a person says it is right: `tesna agree TES-1`\n/);
  assert.match(commentBody(result([assumed("proven", "a"), assumed("fails", "b")])), /^<!-- tesna-prove -->\n### Tesna prove · No agreed test cases yet · 2 assumed, not agreed yet · 1 fails\n/);
  assert.doesNotMatch(commentBody(result([v("proven")])), /assumed/);
  assert.match(commentBody(result([v("guard"), assumed("proven", "a")])), /^<!-- tesna-prove -->\n### Tesna prove · No agreed test cases to prove yet · 1 assumed, not agreed yet · 1 guard still passes\n/);
});

test("the comment's headline names what is red when the red test case is assumed, and gives each agree command its own code span", () => {
  const assumed = (verdict: Verdict["verdict"], title: string, story = "TES-1"): Verdict => ({ ...v(verdict, title), story, assumed: true });
  const failing = commentBody(result([v("proven", "a"), v("proven", "b"), assumed("fails", "c")]));
  assert.match(failing, /^<!-- tesna-prove -->\n### Tesna prove · 2 of 2 agreed test cases proven · 1 assumed, not agreed yet · 1 fails\n/);
  assert.match(commentBody(result([v("proven", "a"), assumed("proven", "b")])), /· 1 assumed, not agreed yet\n/);
  const two = commentBody({ ...result([assumed("proven", "a"), assumed("fails", "b", "TES-2")]), stories: ["TES-1", "TES-2"] });
  assert.match(two, /TES-1 and TES-2 have no agreed test case to prove, so prove does not pass\. Once a person says they are right: `tesna agree TES-1` and `tesna agree TES-2`, then run prove again\n/);
});

test("the comment carries the marker, the verdict table, the flags and a link", () => {
  const body = commentBody({ ...result([v("proven")]), flags: [{ kind: "test deleted", file: "a.test.ts", detail: "gone" }] });
  assert.ok(body.startsWith(MARKER));
  assert.match(body, /\| ✅ \| TES-1 \| proven \| proven/);
  assert.match(body, /Changed tests worth a look/);
  assert.match(body, /\(https:\/\/tesna\.dev\)/);
});

type Call = { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> };

async function fakeGitHub(options: { existing?: { id: number; body: string }[]; status?: number; artifactStatus?: number } = {}) {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      calls.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: raw ? JSON.parse(raw) : {} });
      if (options.artifactStatus && req.url?.includes("/artifacts/")) {
        return res.writeHead(options.artifactStatus, { "content-type": "application/json" }).end(JSON.stringify({ message: "Not Found" }));
      }
      if (options.status) return res.writeHead(options.status, { "content-type": "application/json" }).end(JSON.stringify({ message: "Resource not accessible by integration" }));
      const reply = (code: number, data: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.method === "GET") return reply(200, options.existing ?? []);
      return reply(req.method === "POST" ? 201 : 200, { id: 99 });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { calls, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function withEnv(url: string, extra: Record<string, string>, fn: (env: NodeJS.ProcessEnv) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-gh-test-"));
  const event = join(dir, "event.json");
  await writeFile(event, JSON.stringify({ pull_request: { number: 7, head: { sha: "abc1234def" } } }));
  try {
    await fn({ GITHUB_API_URL: url, GITHUB_REPOSITORY: "acme/shop", TESNA_GITHUB_TOKEN: "ghs_test", GITHUB_EVENT_PATH: event, GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "555", ...extra });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function warnings(fn: () => Promise<void>) {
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

test("sets the commit status, creates the comment, and publishes the PR HTML artifact", async () => {
  const gh = await fakeGitHub();
  try {
    await withEnv(gh.url, {}, (env) => publish(result([v("proven"), v("fails")]), env));
    assert.deepEqual(gh.calls.map((c) => `${c.method} ${c.url}`), [
      "POST /repos/acme/shop/statuses/abc1234def",
      "GET /repos/acme/shop/issues/7/comments?per_page=100&page=1",
      "POST /repos/acme/shop/issues/7/comments",
      "PUT /repos/acme/shop/pulls/7/artifacts/tesna-prove",
    ]);
    assert.deepEqual(gh.calls[0].body, {
      state: "failure",
      context: "Tesna prove",
      description: "1 of 2 agreed tests proven · 1 fails",
      target_url: "https://github.com/acme/shop/actions/runs/555",
    });
    assert.ok(String(gh.calls[2].body.body).startsWith(MARKER));
    assert.equal(gh.calls[3].headers["x-github-api-version"], "2026-03-10");
    const { body, ...rest } = gh.calls[3].body;
    assert.deepEqual(rest, { type: "embedded_html", commit_oid: "abc1234def" });
    assert.match(String(body), /^<!doctype html>/);
  } finally {
    gh.server.close();
  }
});

test("a passing run sets a success status", async () => {
  const gh = await fakeGitHub();
  try {
    await withEnv(gh.url, {}, (env) => publish(result([v("proven")], true), env));
    assert.equal(gh.calls[0].body.state, "success");
  } finally {
    gh.server.close();
  }
});

test("a run that stops before it has verdicts sets the status to error with the first line of the reason, and nothing else", async () => {
  const gh = await fakeGitHub();
  const stopped = (extra: Record<string, string>, reason = "No story to prove. Name one.", sub?: string) => withEnv(gh.url, { GITHUB_EVENT_NAME: "pull_request", ...extra }, (env) => publishStopped(reason, env, sub));
  try {
    await stopped({ GITHUB_EVENT_NAME: "push" });
    await stopped({ TESNA_STATUS: "false" });
    await stopped({ TESNA_GITHUB_TOKEN: "" });
    await stopped({ GITHUB_EVENT_PATH: "/nonexistent.json" });
    assert.equal(gh.calls.length, 0);
    await stopped({}, "tesna.yaml has no test command. Run `tesna init`.\n  test: npx vitest run");
    await stopped({}, "x".repeat(300), "packages/web");
    assert.deepEqual(gh.calls.map((c) => `${c.method} ${c.url}`), ["POST /repos/acme/shop/statuses/abc1234def", "POST /repos/acme/shop/statuses/abc1234def"]);
    assert.deepEqual(gh.calls[0].body, {
      state: "error",
      context: "Tesna prove",
      description: "tesna.yaml has no test command. Run `tesna init`.",
      target_url: "https://github.com/acme/shop/actions/runs/555",
    });
    assert.equal(gh.calls[1].body.context, "Tesna prove (packages/web)");
    assert.equal(String(gh.calls[1].body.description).length, 140);
  } finally {
    gh.server.close();
  }
});

test("the public status of a stopped run hides every address, however TESNA_URL is written, and says only that git failed", async () => {
  const gh = await fakeGitHub();
  const shown = async (reason: string, TESNA_URL = "") => {
    await withEnv(gh.url, { GITHUB_EVENT_NAME: "pull_request", TESNA_URL }, (env) => publishStopped(reason, env));
    return gh.calls.at(-1)!.body.description;
  };
  const unreachable = (url: string) => `Can't reach Tesna at ${url}. Keep working; try again later.`;
  try {
    for (const url of ["https://me:s3cr(e)t@tesna.corp:8443/x", "https://me:s3 cret@tesna.corp", "me:s3cret@tesna.corp", "me:s3cret@tesna.corp\n", "https:/me:s3cret@tesna.corp", "//me:s3cret@tesna.corp", "tesna.corp:8443", "10.0.0.7"]) {
      assert.equal(await shown(unreachable(url), `${url}//`), unreachable("[address]"));
    }
    assert.equal(await shown(unreachable("https://me:s3cr(e)t@tesna.corp:8443/x")), unreachable("[address]"));
    assert.equal(await shown("Tesna answered with a redirect to another address (http://10.0.0.7). The CLI stopped."), "Tesna answered with a redirect to another address ([address]). The CLI stopped.");
    assert.equal(await shown("`npm ci --registry https://me:s3cret@npm.corp/x` failed with exit code 1 in a clean checkout of 2296f3c."), "`npm ci --registry [address]` failed with exit code 1 in a clean checkout of 2296f3c.");
    for (const said of ["", "fatal: unable to access 'https://x:s3cret@git.corp/shop/': Could not resolve host: git.corp\n"]) {
      assert.equal(await shown(`Command failed: git -c core.quotePath=false merge-base main 5483cf5\n${said}`), "A git command failed, so there is no result. The job log shows it.");
    }
  } finally {
    gh.server.close();
  }
});

test("a later run updates its own comment in place", async () => {
  const gh = await fakeGitHub({ existing: [{ id: 1, body: "someone else" }, { id: 42, body: `${MARKER}\nold` }] });
  try {
    await withEnv(gh.url, { TESNA_STATUS: "false", TESNA_ARTIFACT: "false" }, (env) => publish(result([v("proven")], true), env));
    assert.deepEqual(gh.calls.map((c) => `${c.method} ${c.url}`), [
      "GET /repos/acme/shop/issues/7/comments?per_page=100&page=1",
      "PATCH /repos/acme/shop/issues/comments/42",
    ]);
    assert.match(String(gh.calls[1].body.body), /1 of 1 test cases proven/);
  } finally {
    gh.server.close();
  }
});

test("in a monorepo each package gets its own status, comment, and PR artifact identifier", async () => {
  const gh = await fakeGitHub({ existing: [{ id: 42, body: `${MARKER}\nfrom the root package` }] });
  try {
    await withEnv(gh.url, {}, (env) => publish(result([v("proven")], true), env, "packages/web"));
    assert.equal(gh.calls[0].body.context, "Tesna prove (packages/web)");
    assert.equal(gh.calls[2].method, "POST");
    assert.ok(String(gh.calls[2].body.body).startsWith("<!-- tesna-prove packages/web -->"));
    assert.equal(gh.calls[3].url, "/repos/acme/shop/pulls/7/artifacts/tesna-prove-packages-web");
    assert.match(String(gh.calls[3].body.body), /<title>Tesna prove \(packages\/web\)/);
  } finally {
    gh.server.close();
  }
});

test("status, comment, and artifact can each be turned off, and nothing is posted outside a pull request", async () => {
  const gh = await fakeGitHub();
  try {
    await withEnv(gh.url, { TESNA_STATUS: "false", TESNA_COMMENT: "false", TESNA_ARTIFACT: "false" }, (env) => publish(result([v("proven")]), env));
    await withEnv(gh.url, { GITHUB_EVENT_PATH: "/nonexistent.json" }, (env) => publish(result([v("proven")]), env));
    await withEnv(gh.url, { TESNA_GITHUB_TOKEN: "" }, (env) => publish(result([v("proven")]), env));
    assert.equal(gh.calls.length, 0);
  } finally {
    gh.server.close();
  }
});

test("a 404 from the PR artifacts endpoint only prints a warning and never throws", async () => {
  const gh = await fakeGitHub({ artifactStatus: 404 });
  try {
    let out = "";
    await withEnv(gh.url, {}, async (env) => {
      out = await warnings(() => publish(result([v("proven")], true), env));
    });
    assert.match(out, /couldn't publish the pull request artifact: PUT \/repos\/acme\/shop\/pulls\/7\/artifacts\/tesna-prove answered 404/);
    assert.equal(gh.calls.length, 4);
  } finally {
    gh.server.close();
  }
});

test("an API error only prints a warning that names the permission", async () => {
  const gh = await fakeGitHub({ status: 403 });
  try {
    let out = "";
    await withEnv(gh.url, {}, async (env) => {
      out = await warnings(() => publish(result([v("proven")]), env));
    });
    assert.match(out, /tesna: couldn't set the commit status: POST \/repos\/acme\/shop\/statuses\/abc1234def answered 403: Resource not accessible by integration\. Give the job `statuses: write`/);
    assert.match(out, /couldn't write the pull request comment.*`pull-requests: write`/);
    assert.match(out, /couldn't publish the pull request artifact.*`pull-requests: write`/);
  } finally {
    gh.server.close();
  }
});

test("an unreachable API only prints a warning", async () => {
  const out = await withEnv("http://127.0.0.1:9", {}, async (env) => {
    const text = await warnings(() => publish(result([v("proven")]), env));
    assert.match(text, /couldn't set the commit status/);
  });
  assert.equal(out, undefined);
});
