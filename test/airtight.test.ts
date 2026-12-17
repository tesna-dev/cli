import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "../src/cli.ts";
import { statusDescription } from "../src/github.ts";
import { type Case, isOk, judge, type Outcome, RERUNS, type Reruns, runCounts, runsTesna, settle, summaryMarkdown, tally, type Verdict } from "../src/prove.ts";
import { renderReport } from "../src/report.ts";
import { workflowFlags } from "../src/tamper.ts";

for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_")) delete process.env[key];

const CASE: Case = { story: "TES-1", story_title: "Discount codes", title: "Expired codes are rejected", test_key: "tes-1.expired" };
const out = (...o: (Outcome | "missing")[]) => o;
const maps = (key: string, sides: (Outcome | "missing")[]) => sides.map((o) => new Map<string, Outcome>(o === "missing" ? [] : [[key, o]]));
const reruns = (before: (Outcome | "missing")[], after: (Outcome | "missing")[]): Reruns => ({ before: maps(CASE.test_key!, before), after: maps(CASE.test_key!, after) });
const proven = (): Verdict[] => judge([CASE], new Map([[CASE.test_key!, "failed"]]), new Map([[CASE.test_key!, "passed"]]));

test("two more runs per side is the rerun rule", () => {
  assert.equal(RERUNS, 2);
});

test("a case that gives the same result on every run stays proven, and carries its run counts", () => {
  const [v] = settle(proven(), reruns(out("failed", "failed"), out("passed", "passed")));
  assert.equal(v.verdict, "proven");
  assert.deepEqual(v.runs, { before: ["failed", "failed", "failed"], after: ["passed", "passed", "passed"] });
  assert.equal(runCounts(v), "failed 3/3 → passed 3/3");
});

test("a base side that does not fail every time makes the case flaky, with the counts of each side", () => {
  const [v] = settle(proven(), reruns(out("passed", "passed"), out("passed", "passed")));
  assert.equal(v.verdict, "flaky");
  assert.equal(isOk(v), false);
  assert.equal(runCounts(v), "failed 1/3 → passed 3/3");
  assert.deepEqual([v.before, v.after], ["failed", "passed"]);
});

test("a head side that fails once makes the case flaky and reads as failed, never as passed", () => {
  const [v] = settle(proven(), reruns(out("failed", "failed"), out("failed", "passed")));
  assert.equal(v.verdict, "flaky");
  assert.equal(runCounts(v), "failed 3/3 → passed 2/3");
  assert.deepEqual([v.before, v.after], ["failed", "failed"]);
});

test("a crash, a skip or a missing test on a rerun is a disagreement too", () => {
  for (const odd of ["errored", "skipped", "missing"] as const) {
    for (const side of ["before", "after"] as const) {
      const [v] = settle(proven(), reruns(side === "before" ? out("failed", odd) : out("failed", "failed"), side === "after" ? out("passed", odd) : out("passed", "passed")));
      assert.equal(v.verdict, "flaky", `${side} ${odd}`);
    }
  }
});

test("only a proven case is rerun or changed: every other verdict and its fields stay exactly as judge gave them", () => {
  const cases: Case[] = ["a", "b", "c", "d"].map((k) => ({ story: "TES-1", title: k, test_key: `tes-1.${k}` }));
  const judged = judge(
    cases,
    new Map<string, Outcome>([["tes-1.a", "passed"], ["tes-1.b", "failed"], ["tes-1.c", "errored"]]),
    new Map<string, Outcome>([["tes-1.a", "passed"], ["tes-1.b", "failed"], ["tes-1.c", "passed"]]),
  );
  assert.deepEqual(settle(judged, { before: [], after: [] }), judged);
  const settled = settle(judged, { before: [new Map(), new Map()], after: [new Map(), new Map()] });
  assert.deepEqual(settled, judged);
});

test("flaky is counted as a problem, never as proven, and the summaries say so", () => {
  const verdicts = [...proven(), ...settle(proven(), reruns(out("passed", "passed"), out("passed", "passed"))).map((v) => ({ ...v, title: "Other" }))];
  const t = tally(verdicts);
  assert.deepEqual([t.proven, t.total], [1, 2]);
  assert.deepEqual(t.problems.map((p) => p.text), ["1 flaky"]);
  const result = { commit: "abc1234def", base: "1620686bbb", stories: ["TES-1"], verdicts };
  assert.equal(statusDescription(result), "1 of 2 agreed tests proven · 1 flaky");
  assert.match(summaryMarkdown(result), /^### Tesna prove · 1 of 2 test cases proven\n/);
  assert.match(summaryMarkdown({ ...result, verdicts: verdicts.map((v) => ({ ...v, assumed: v.verdict === "flaky" })) }), /· 1 flaky\n/);
  assert.match(summaryMarkdown(result), /\| ❌ \| TES-1 Discount codes \| Other \| flaky: it gave different results when run again, so it is not proven \(failed 1\/3 → passed 3\/3\) \|/);
  assert.match(summaryMarkdown(result), /\| ✅ \| TES-1 Discount codes \| Expired codes are rejected \| proven: fails without the change, passes with it \|/);
});

test("the terminal shows how many times each side ran, and says a flaky case is not proven", () => {
  const [flaky] = settle(proven(), reruns(out("passed", "passed"), out("passed", "passed")));
  const [steady] = settle(judge([{ ...CASE, title: "SAVE10 takes 10% off the price", test_key: "tes-1.save" }], new Map([["tes-1.save", "failed"]]), new Map([["tes-1.save", "passed"]])), {
    before: maps("tes-1.save", out("failed", "failed")),
    after: maps("tes-1.save", out("passed", "passed")),
  });
  const text = renderReport({ commit: "49a09f4aaa", base: "1620686bbb", stories: ["TES-1"], verdicts: [steady, flaky] }, { color: false, width: 100 });
  assert.equal(
    text,
    [
      "tesna prove: TES-1 on 49a09f4, base 1620686",
      "",
      "TES-1  Discount codes",
      "  ✓ proven  SAVE10 takes 10% off the price  failed 3/3 → passed 3/3",
      "  ~ flaky   Expired codes are rejected      failed 1/3 → passed 3/3   not proven",
      "",
      "1 of 2 agreed tests proven: failed before your change, pass with it.",
      "",
      "Next:",
      "  1 flaky: make the test give the same result every time, then run prove again",
    ].join("\n"),
  );
});

test("a proven case with no rerun prints exactly what it printed before", () => {
  const text = renderReport({ commit: "49a09f4aaa", base: "1620686bbb", stories: ["TES-1"], verdicts: proven() }, { color: false, width: 80 });
  assert.match(text, /\n {2}✓ proven {2}Expired codes are rejected {2}failed → passed\n/);
  assert.equal("runs" in proven()[0], false);
});

test("a workflow that runs the Tesna action or CLI is a Tesna workflow, any other is not", () => {
  for (const text of [
    "steps:\n  - uses: tesna-dev/cli@v0\n    with:\n      token: ${{ secrets.TESNA_TOKEN }}",
    "steps:\n  - uses: 'tesna-dev/report@v1'",
    "steps:\n  - run: npx @tesna-dev/cli@latest prove",
    "steps:\n  - run: npx tesna prove --base origin/main",
    "steps:\n  - run: tesna prove",
  ]) assert.equal(runsTesna(text), true, text);
  for (const text of ["steps:\n  - uses: actions/checkout@v4\n  - run: npm test", "name: Tesna docs\nsteps:\n  - run: npm run docs"]) assert.equal(runsTesna(text), false, text);
});

test("a changed Tesna workflow is flagged, not blocked", () => {
  const flags = workflowFlags([".github/workflows/tesna.yml"]);
  assert.deepEqual(flags, [{ kind: "workflow_changed", file: ".github/workflows/tesna.yml", detail: "runs Tesna and changed here: read it before you trust this result" }]);
  const result = { commit: "abc1234def", base: "1620686bbb", stories: ["TES-1"], verdicts: proven(), flags };
  assert.match(renderReport(result, { color: false, width: 120 }), /\nChanged files worth a look\n {2}! \.github\/workflows\/tesna\.yml\n {6}runs Tesna and changed here: read it before you trust this result\n/);
  assert.match(summaryMarkdown(result), /#### Changed files worth a look\n\n- `\.github\/workflows\/tesna\.yml`: runs Tesna and changed here/);
  const mixed = { ...result, flags: [{ kind: "skip_added", file: "a.test.ts", detail: "skips a test" }, ...flags] };
  assert.match(summaryMarkdown(mixed), /#### Changed files worth a look/);
  assert.match(summaryMarkdown({ ...result, flags: [mixed.flags[0]] }), /#### Changed tests worth a look/);
});

const NODE_TEST = "node --test --test-reporter=junit --test-reporter-destination={junit} {files}";

type Upload = { results: { key: string; status: string; message?: string; proof?: string }[] };

async function rerunRepo(
  fn: (dir: string, uploads: Upload[], log: () => Promise<string[]>) => Promise<void>,
  options: { reject?: (body: string) => { status: number; error: string } | undefined; flaky?: boolean; workflow?: boolean | "removed"; baseTests?: boolean } = {},
) {
  const uploads: Upload[] = [];
  const server = createServer((req, res) => {
    let sent = "";
    req.on("data", (c) => (sent += c));
    req.on("end", () => {
      if (req.method === "POST" && req.url?.endsWith("/artifacts")) {
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ artifact_id: "art-1", replaced: false }));
      }
      if (req.method === "POST") {
        const refusal = options.reject?.(sent);
        if (refusal) return res.writeHead(refusal.status, { "content-type": "application/json" }).end(JSON.stringify({ error: refusal.error }));
        uploads.push(JSON.parse(sent));
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ matched: uploads.at(-1)!.results.length }));
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          title: "Discount codes",
          test_cases: [
            { title: "SAVE10 takes 10% off the price", test_key: "tes-1.save" },
            { title: "Expired codes are rejected", test_key: "tes-1.expired" },
            { title: "A price with no code stays the same", test_key: "tes-1.plain", guard: true },
          ],
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const root = await mkdtemp(join(tmpdir(), "tesna-airtight-"));
  const dir = join(root, "repo");
  const cwd = process.cwd();
  const env = { ...process.env };
  Object.assign(process.env, {
    TESNA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    TESNA_TOKEN: "tsn_test",
    XDG_CONFIG_HOME: join(root, ".config"),
    TESNA_LOG: join(root, "runs.log"),
    FLAKE: join(root, "flake.count"),
  });
  delete process.env.NODE_TEST_CONTEXT;
  try {
    await mkdir(dir);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    await writeFile(join(dir, "tesna.yaml"), `project: TES\ntest: echo {files} >> "$TESNA_LOG"; ${NODE_TEST}\n`);
    await writeFile(join(dir, "lib.js"), "export const rate = () => 0;\n");
    if (options.workflow) {
      await mkdir(join(dir, ".github", "workflows"), { recursive: true });
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), "name: Tesna prove\non: pull_request\njobs:\n  prove:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: tesna-dev/cli@v0\n");
      await writeFile(join(dir, ".github", "workflows", "ci.yml"), "name: CI\non: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n");
    }
    const writeTests = async () => {
      await writeFile(join(dir, "guard.test.js"), `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("tes-1.plain no code, same price", () => assert.equal(1, 1));\n`);
      await writeFile(
        join(dir, "discount.test.js"),
        `import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { rate } from "./lib.js";
test("tes-1.save SAVE10 takes 10% off the price", () => assert.equal(rate(), 10));
test("tes-1.expired expired codes are rejected", () => {
  const seen = existsSync(process.env.FLAKE) ? readFileSync(process.env.FLAKE, "utf8").length : 0;
  appendFileSync(process.env.FLAKE, "x");
  ${options.flaky === false ? "assert.equal(rate(), 10);" : "assert.ok(seen > 0);"}
});
`,
      );
    };
    if (options.baseTests) await writeTests();
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    git("checkout", "-q", "-b", "tes-1-discounts");
    await writeFile(join(dir, "lib.js"), "export const rate = () => 10;\n");
    if (!options.baseTests) await writeTests();
    if (options.workflow) {
      const step = options.workflow === "removed" ? "" : "      - run: echo skipped\n      - uses: tesna-dev/cli@v0\n";
      await writeFile(join(dir, ".github", "workflows", "tesna.yml"), `name: Tesna prove\non: pull_request\njobs:\n  prove:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n${step}`);
    }
    if (options.workflow) await writeFile(join(dir, ".github", "workflows", "ci.yml"), "name: CI\non: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run lint\n");
    git("add", "-A");
    git("commit", "-q", "-m", "TES-1");
    process.chdir(dir);
    await fn(dir, uploads, async () => (await readFile(process.env.TESNA_LOG!, "utf8")).split("\n").filter(Boolean));
  } finally {
    process.chdir(cwd);
    process.env = env;
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function ran(args: string[]) {
  const log = console.log;
  const write = process.stderr.write;
  let stdout = "";
  let stderr = "";
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 120, configurable: true });
  console.log = (...a: unknown[]) => void (stdout += `${a.join(" ")}\n`);
  process.stderr.write = ((s: string) => ((stderr += s), true)) as typeof process.stderr.write;
  try {
    const code = await run(args).catch((e: { code?: number; message?: string }) => {
      stderr += `${e.message}\n`;
      return e.code ?? -1;
    });
    return { code, stdout, stderr };
  } finally {
    console.log = log;
    process.stderr.write = write;
    if (columns) Object.defineProperty(process.stdout, "columns", columns);
    else delete (process.stdout as { columns?: number }).columns;
  }
}

test("prove reruns the test files the first run used, two more times per side, and calls the one that flakes flaky", async () => {
  await rerunRepo(async (_dir, uploads, log) => {
    const { code, stdout, stderr } = await ran(["prove"]);
    assert.equal(code, EXIT.failed);
    assert.match(stdout, /✓ proven +SAVE10 takes 10% off the price +failed 3\/3 → passed 3\/3\n/);
    assert.match(stdout, /~ flaky +Expired codes are rejected +failed 1\/3 → passed 3\/3 +not proven\n/);
    assert.match(stdout, /✓ guard: still passes +A price with no code stays the same +passed → passed\n/);
    assert.match(stdout, /\n1 of 2 agreed tests proven: failed before your change, pass with it\.\n1 guard still passes\.\n\nNext:\n {2}1 flaky: /);
    assert.equal(
      stderr,
      "Setting up checkouts of the base commit and of yours\nWithout your change: running the tests (1 of 2)\nWith your change: running the tests (2 of 2)\nRunning the tests again to check they are stable (1 of 2)\nRunning the tests again to check they are stable (2 of 2)\nSending the results to Tesna\n",
    );
    const lines = await log();
    assert.equal(lines.length, 2 + 2 * RERUNS);
    assert.match(lines[0], /discount\.test\.js.*guard\.test\.js|guard\.test\.js.*discount\.test\.js/);
    for (const line of lines.slice(2)) assert.equal(line, lines[0]);
    assert.deepEqual(
      uploads[0].results.map((r) => [r.key, r.status, r.proof]),
      [
        ["tes-1.save", "passed", "proven"],
        ["tes-1.expired", "skipped", "flaky"],
        ["tes-1.plain", "passed", "guard"],
      ],
    );
    assert.equal(uploads[0].results[1].message, "tesna prove: flaky: it gave different results when run again, so it is not proven (failed 1/3 → passed 3/3)");
  });
});

test("when the branch changed no test file, prove reruns only the files that hold a case it is about to prove, never a guard's", async () => {
  await rerunRepo(
    async (_dir, uploads, log) => {
      const { code } = await ran(["prove"]);
      assert.equal(code, EXIT.failed);
      const lines = await log();
      assert.equal(lines.length, 2 * RERUNS);
      for (const line of lines) assert.equal(line, "discount.test.js");
      assert.deepEqual(
        uploads[0].results.map((r) => [r.key, r.status]),
        [["tes-1.save", "passed"], ["tes-1.expired", "skipped"], ["tes-1.plain", "passed"]],
      );
    },
    { baseTests: true },
  );
});

test("prove --json adds runs to the cases it reran and nothing to the others", async () => {
  await rerunRepo(async () => {
    const { code, stdout } = await ran(["prove", "--json"]);
    assert.equal(code, EXIT.failed);
    const result = JSON.parse(stdout);
    assert.deepEqual(Object.keys(result), ["commit", "base", "stories", "ok", "uploaded", "verdicts"]);
    assert.deepEqual(result.verdicts.map((v: { verdict: string }) => v.verdict), ["proven", "flaky", "guard"]);
    assert.deepEqual(result.verdicts[0].runs, { before: ["failed", "failed", "failed"], after: ["passed", "passed", "passed"] });
    assert.deepEqual(result.verdicts[1].runs, { before: ["failed", "passed", "passed"], after: ["passed", "passed", "passed"] });
    assert.deepEqual(Object.keys(result.verdicts[1]), ["story", "story_title", "title", "test_key", "verdict", "before", "after", "runs"]);
    assert.equal("runs" in result.verdicts[2], false);
  });
});

test("a run with every case steady exits 0 and uploads every proven case as proven", async () => {
  await rerunRepo(
    async (_dir, uploads) => {
      const { code, stdout } = await ran(["prove"]);
      assert.equal(code, EXIT.ok);
      assert.match(stdout, /\n2 of 2 agreed tests proven: failed before your change, pass with it\.\n/);
      assert.deepEqual(uploads[0].results.map((r) => [r.status, r.proof]), [["passed", "proven"], ["passed", "proven"], ["passed", "guard"]]);
    },
    { flaky: false },
  );
});

const PROOF_REFUSED = (body: string) => (body.includes('"proof":"flaky"') ? { status: 400, error: 'results.1.proof: Invalid option: expected one of "proven"|"guard"|"proves_nothing"|"no_baseline"|"fails"|"not_run"' } : undefined);

test("a server that rejects flaky gets the same results with flaky sent as the nearest verdict it knows, and never a pass", async () => {
  await rerunRepo(
    async (_dir, uploads) => {
      const { code, stdout } = await ran(["prove"]);
      assert.equal(code, EXIT.failed);
      assert.match(stdout, /~ flaky +Expired codes are rejected/);
      assert.match(stdout, /\nUploaded 3 results for [0-9a-f]{7}\.\n/);
      assert.equal(uploads.length, 1);
      assert.deepEqual(
        uploads[0].results.map((r) => [r.key, r.status, r.proof]),
        [
          ["tes-1.save", "passed", "proven"],
          ["tes-1.expired", "skipped", "no_baseline"],
          ["tes-1.plain", "passed", "guard"],
        ],
      );
      assert.match(uploads[0].results[1].message!, /^tesna prove: flaky: /);
    },
    { reject: PROOF_REFUSED },
  );
});

test("a refusal that is not about the verdict is still an error, and sends nothing twice", async () => {
  let posts = 0;
  await rerunRepo(
    async () => {
      const { code, stderr } = await ran(["prove"]);
      assert.equal(code, EXIT.failed);
      assert.match(stderr, /Tesna didn't accept the results: Unknown env "Web"/);
      assert.equal(posts, 1);
    },
    { reject: () => (posts++, { status: 400, error: 'Unknown env "Web"' }) },
  );
});

test("a flaky head side is uploaded as failed with the nearest verdict that says it failed", async () => {
  await rerunRepo(
    async (dir, uploads) => {
      await writeFile(
        join(dir, "discount.test.js"),
        `import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { rate } from "./lib.js";
test("tes-1.save SAVE10 takes 10% off the price", () => assert.equal(rate(), 10));
test("tes-1.expired expired codes are rejected", () => {
  assert.equal(rate(), 10);
  const seen = existsSync(process.env.FLAKE) ? readFileSync(process.env.FLAKE, "utf8").length : 0;
  appendFileSync(process.env.FLAKE, "x");
  assert.ok(seen !== 1);
});
`,
      );
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-am", "TES-1 again"], { cwd: dir, stdio: "ignore" });
      const { code, stdout } = await ran(["prove"]);
      assert.equal(code, EXIT.failed);
      assert.match(stdout, /~ flaky +Expired codes are rejected +failed 3\/3 → passed 2\/3 +not proven\n/);
      assert.deepEqual(uploads[0].results.map((r) => [r.key, r.status, r.proof]).slice(0, 2), [["tes-1.save", "passed", "proven"], ["tes-1.expired", "failed", "fails"]]);
    },
    { reject: PROOF_REFUSED },
  );
});

test("a branch that edits the workflow running Tesna is flagged for that file only, and the flag does not change the exit code", async () => {
  await rerunRepo(
    async () => {
      const { code, stdout } = await ran(["prove", "--json"]);
      assert.equal(code, EXIT.failed);
      assert.deepEqual(JSON.parse(stdout).flags, [{ kind: "workflow_changed", file: ".github/workflows/tesna.yml", detail: "runs Tesna and changed here: read it before you trust this result" }]);
    },
    { workflow: true },
  );
  await rerunRepo(
    async () => {
      const { stdout } = await ran(["prove", "--json"]);
      assert.deepEqual(JSON.parse(stdout).flags.map((f: { file: string }) => f.file), [".github/workflows/tesna.yml"]);
    },
    { workflow: "removed" },
  );
  await rerunRepo(async () => {
    const { stdout } = await ran(["prove", "--json"]);
    assert.equal("flags" in JSON.parse(stdout), false);
  });
});

test("the demo does not rerun, so its output keeps the counts it had", async () => {
  delete process.env.NODE_TEST_CONTEXT;
  const { stdout } = await ran(["demo", "--json"]);
  const verdicts = JSON.parse(stdout).verdicts;
  assert.deepEqual(verdicts.map((v: { verdict: string }) => v.verdict), ["proven", "guard", "proves_nothing"]);
  for (const v of verdicts) assert.equal("runs" in v, false);
});

test("at 80 columns a flaky row keeps most of its title, and drops the 'not proven' tail rather than squeeze it", () => {
  const title = "Expired codes are rejected for every customer";
  const row = (verdict: Verdict["verdict"]): Verdict => ({ story: "TES-1", title, test_key: "tes-1.x", verdict, before: "failed", after: "passed", runs: { before: ["failed", "passed", "failed"], after: ["passed", "passed", "passed"] } });
  const show = (kinds: Verdict["verdict"][]) => renderReport({ commit: "abc1234def", stories: ["TES-1"], ok: false, verdicts: kinds.map(row) }, { color: false, width: 80 }).split("\n").filter((l) => l.includes("Expired"));
  const [alone] = show(["flaky"]);
  assert.ok(alone.includes("Expired codes are rejected") && alone.endsWith("not proven"), alone);
  for (const line of show(["flaky", "proves_nothing"])) {
    assert.ok(line.includes("Expired codes are rej") && !line.includes("not proven") && line.length <= 80, line);
  }
});
