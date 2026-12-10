import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError, EXIT, findConfig, request } from "./cli.ts";
import { baseRef, type Case, DEFAULT_TESTS, find, git, globToRegex, type Outcome, runTests, storyKeys } from "./prove.ts";

type Status = "passing" | "failing" | "missing";
type Row = Case & { status: Status };

const LABEL: Record<Status, string> = { passing: "has a passing test", failing: "failing", missing: "no test yet" };
const CLI = "npx @tesna-dev/cli";

async function evaluate(keys: string[], opts: { base?: string; project?: string; hook: boolean }) {
  const { config, sub } = await findConfig();
  const project = opts.project ?? config.project;
  if (!project) throw new CliError("No project. Run `tesna init` first.", EXIT.usage);
  if (!config.test) throw new CliError("tesna.yaml has no test command. Run `tesna init` to detect it, or add one with {files} and {junit}.", EXIT.usage);

  const root = await git(["rev-parse", "--show-toplevel"]);
  const mergeBase = await git(["merge-base", await baseRef(opts.base), "HEAD"], root);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..HEAD`], root);
  const stories = keys.length ? keys.map((k) => k.toUpperCase()) : storyKeys(`${branch}\n${log}`, project);

  const tracked = await git(["diff", "--name-only", "--diff-filter=AMR", mergeBase], root);
  const untracked = await git(["ls-files", "--others", "--exclude-standard"], root);
  const changed = [...new Set(`${tracked}\n${untracked}`.split("\n").filter(Boolean))];
  if (!stories.length || (opts.hook && !changed.length)) return { stories: [] as string[], rows: [] as Row[] };

  const cases: Case[] = [];
  for (const story of stories) {
    const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/test-cases`);
    const body = (await res.json().catch(() => ({}))) as { error?: string; test_cases?: { title: string; test_key: string | null }[] };
    if (!res.ok) throw new CliError(`${story}: ${body.error ?? res.status}`, EXIT.failed);
    for (const t of body.test_cases ?? []) cases.push({ story, title: t.title, test_key: t.test_key });
  }

  const prefix = sub ? `${sub}/` : "";
  const tests = globToRegex(config.tests ?? DEFAULT_TESTS);
  const files = changed.filter((f) => f.startsWith(prefix) && tests.test(f.slice(prefix.length))).map((f) => f.slice(prefix.length));
  let results = new Map<string, Outcome>();
  if (files.length && cases.length) {
    const dir = await mkdtemp(join(tmpdir(), "tesna-check-"));
    try {
      results = await runTests(join(root, sub), config.test, files, true, undefined, join(dir, "junit.xml"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const rows = cases.map((c): Row => {
    const outcome = find(results, c);
    return { ...c, status: outcome === "passed" ? "passing" : outcome === "failed" ? "failing" : "missing" };
  });
  return { stories, rows, note: files.length && !results.size ? "The test command wrote no JUnit report. Run it yourself to see why." : undefined };
}

const describe = (r: Row) => `${r.story}  ${r.title}${r.test_key ? ` (${r.test_key})` : ""}`;

async function hook(keys: string[], opts: { base?: string; project?: string; input: string }) {
  try {
    let input: { stop_hook_active?: boolean; cwd?: string } = {};
    try {
      input = JSON.parse(opts.input);
    } catch {}
    if (input.stop_hook_active === true) return EXIT.ok;
    if (typeof input.cwd === "string") process.chdir(input.cwd);
    const { stories, rows } = await evaluate(keys, { ...opts, hook: true });
    const open = rows.filter((r) => r.status !== "passing");
    if (open.length) {
      const reason = [
        `Tesna: before you call ${stories.join(", ")} done, ${open.length} of ${rows.length} agreed test cases have no passing test yet.`,
        ...open.map((r) => `- ${describe(r)}: ${LABEL[r.status]}`),
        "If you only answered a question or are waiting for the user, say so and stop: this check will not ask again right away.",
        "Otherwise write or fix the code and the tests (put each test key in its test's name). Do not change, delete or weaken an agreed test to get green; propose the change in Tesna instead.",
        `Then run \`${CLI} check ${stories.join(" ")}\` until it passes.`,
      ].join("\n");
      console.log(JSON.stringify({ decision: "block", reason }));
    }
  } catch {}
  return EXIT.ok;
}

export async function check(keys: string[], opts: { base?: string; project?: string; json: boolean; hook: boolean; input: string }) {
  if (opts.hook) return hook(keys, opts);
  const { stories, rows, note } = await evaluate(keys, opts);
  const open = rows.filter((r) => r.status !== "passing");
  const ok = !open.length;
  if (opts.json) {
    console.log(JSON.stringify({ stories, ok, passing: rows.length - open.length, total: rows.length, note, cases: rows }, null, 2));
    return ok ? EXIT.ok : EXIT.failed;
  }
  if (!stories.length) {
    console.log(`No story to check. Pass keys (${CLI} check TES-12), or name the story in the branch or a commit.`);
    return EXIT.ok;
  }
  for (const r of open) console.log(`${r.status === "failing" ? "✗" : "·"} ${r.story}  ${r.title}\n    ${r.test_key ?? "no test key"}: ${LABEL[r.status]}`);
  if (note) console.log(note);
  const list = stories.join(" ");
  if (!rows.length) console.log(`${list} has no test cases to check.`);
  else if (ok) console.log(`All ${rows.length} test cases of ${list} have a passing test. Before you open a pull request: ${CLI} prove ${list}`);
  else console.log(`\n${rows.length - open.length} of ${rows.length} test cases have a passing test. Fix the rest, then run: ${CLI} check ${list}`);
  return ok ? EXIT.ok : EXIT.failed;
}
