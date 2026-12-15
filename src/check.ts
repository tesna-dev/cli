import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, EXIT, findConfig, request } from "./cli.ts";
import { clear, personSaidStop, sessionOf, take, TRIES } from "./hold.ts";
import { baseRef, type Case, DEFAULT_TESTS, find, git, globToRegex, type Outcome, runTests, storyKeys } from "./prove.ts";

type Status = "passing" | "failing" | "missing";
type Row = Case & { status: Status };

const LABEL: Record<Status, string> = { passing: "has a passing test", failing: "failing", missing: "no test yet" };
const CLI = "npx @tesna-dev/cli";
const NO_REPORT = "The test command wrote no JUnit report, so no test could be read. Run it yourself to see why.";

async function evaluate(keys: string[], opts: { base?: string; project?: string; hook: boolean }) {
  const { config, sub } = await findConfig();
  const project = opts.project ?? config.project;
  if (!project) throw new CliError("No project. Run `tesna init` first.", EXIT.usage);
  if (!config.test) throw new CliError("tesna.yaml has no test command. Run `tesna init` to detect it, or add one with {files} and {junit}.", EXIT.usage);

  const root = await git(["rev-parse", "--show-toplevel"]);
  const mergeBase = await git(["merge-base", await baseRef(opts.base), "HEAD"], root);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..HEAD`], root);
  const named = keys.length ? keys.map((k) => k.toUpperCase()) : storyKeys(`${branch}\n${log}`, project);

  const tracked = await git(["diff", "--name-only", "--diff-filter=AMR", mergeBase], root);
  const untracked = await git(["ls-files", "--others", "--exclude-standard"], root);
  const changed = [...new Set(`${tracked}\n${untracked}`.split("\n").filter(Boolean))];
  if (!named.length || (opts.hook && !changed.length)) return { stories: [] as string[], rows: [] as Row[] };

  const stories: string[] = [];
  const cases: Case[] = [];
  for (const story of named) {
    const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/test-cases`);
    if (res.status === 404 && !keys.length) continue;
    const body = (await res.json().catch(() => ({}))) as { error?: string; test_cases?: { title: string; test_key: string | null }[] };
    if (!res.ok) throw new CliError(`${story}: ${body.error ?? res.status}`, EXIT.failed);
    stories.push(story);
    for (const t of body.test_cases ?? []) cases.push({ story, title: t.title, test_key: t.test_key });
  }

  const testKeys = cases.flatMap((c) => (c.test_key ? ["-e", c.test_key] : []));
  const keyed = testKeys.length ? (await git(["grep", "-l", "-I", "-i", "-F", "--untracked", ...testKeys], root).catch(() => "")).split("\n").filter(Boolean) : [];
  const prefix = sub ? `${sub}/` : "";
  const tests = globToRegex(config.tests ?? DEFAULT_TESTS);
  const files = [...new Set([...changed, ...keyed])].filter((f) => f.startsWith(prefix) && tests.test(f.slice(prefix.length))).map((f) => f.slice(prefix.length));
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
    return { ...c, status: outcome === "passed" ? "passing" : outcome === "failed" || outcome === "errored" ? "failing" : "missing" };
  });
  return { stories, rows, note: files.length && cases.length && !results.size ? NO_REPORT : undefined };
}

const describe = (r: Row) => `${r.story}  ${r.title}${r.test_key ? ` (${r.test_key})` : ""}`;

async function packageDirs() {
  if ((await findConfig()).config.project) return [process.cwd()];
  const root = await git(["rev-parse", "--show-toplevel"]);
  const found = await git(["ls-files", "--cached", "--others", "--exclude-standard", "--", "tesna.yaml", "**/tesna.yaml"], root);
  return found.split("\n").filter(Boolean).map((f) => join(root, dirname(f)));
}

function holdReason(list: string[], open: Row[], total: number, notes: Set<string>, n: number, of: number) {
  const names = list.join(", ");
  const lines = open.map((r) => `- ${describe(r)}: ${LABEL[r.status]}`);
  if (of > 1 && n >= of)
    return [
      `Tesna: stopping with ${names} unproven after ${of} ${of === 1 ? "try" : "tries"}. ${open.length} of ${total} test cases have no passing test yet.`,
      ...lines,
      ...notes,
      "This was the last try: Tesna will let your next stop through. The pull request check still decides.",
      "Tell the person which agreed test case still has no passing test, and why. Do not change, delete or weaken an agreed test to get green; propose the change in Tesna instead.",
    ].join("\n");
  const left = of - n;
  return [
    `Tesna: before you call ${names} done, ${open.length} of ${total} test cases have no passing test yet.${of > 1 ? ` This is try ${n} of ${of}.` : ""}`,
    ...lines,
    ...notes,
    `If you only answered a question or are waiting for the user, or the person told you to stop or not to write tests, say so and stop: ${left ? `this check sends you back ${left === 1 ? "one more time" : `${left} more times`} at most` : "this check will not ask again right away"}.`,
    "Otherwise write or fix the code and the tests (put each test key in its test's name). Do not change, delete or weaken an agreed test to get green; propose the change in Tesna instead.",
    `Then run \`${CLI} check ${list.join(" ")}\` until it passes. Before you open a pull request, commit and run \`${CLI} prove ${list.join(" ")}\`.`,
  ].join("\n");
}

async function hook(keys: string[], opts: { base?: string; project?: string; input: string }) {
  try {
    let input: { stop_hook_active?: unknown; cwd?: unknown; session_id?: unknown; transcript_path?: unknown } | null = null;
    try {
      input = JSON.parse(opts.input);
    } catch {}
    if (!input || typeof input !== "object" || typeof input.stop_hook_active !== "boolean") return EXIT.ok;
    const session = sessionOf(input.session_id);
    if (input.stop_hook_active && !session) return EXIT.ok;
    if (typeof input.cwd === "string") process.chdir(input.cwd);
    const stories: string[] = [];
    const rows: Row[] = [];
    const notes = new Set<string>();
    for (const dir of await packageDirs()) {
      process.chdir(dir);
      const part = await evaluate(keys, { ...opts, hook: true }).catch(() => null);
      if (!part) continue;
      stories.push(...part.stories);
      rows.push(...part.rows);
      if (part.note) notes.add(part.note);
    }
    const open = rows.filter((r) => r.status !== "passing");
    const list = [...new Set(stories)];
    const state = [...list].sort().join(",");
    if (!open.length) {
      if (session && list.length) await clear(session, state).catch(() => {});
      return EXIT.ok;
    }
    if (await personSaidStop(input.transcript_path)) return EXIT.ok;
    let n: number | null | undefined;
    if (session) n = await take(session, state, open.length).catch(() => undefined);
    if (n === null) return EXIT.ok;
    if (n === undefined && input.stop_hook_active) return EXIT.ok;
    const of = n === undefined ? 1 : TRIES;
    console.log(JSON.stringify({ decision: "block", reason: holdReason(list, open, rows.length, notes, n ?? 1, of) }));
  } catch {}
  return EXIT.ok;
}

export async function check(keys: string[], opts: { base?: string; project?: string; json: boolean; hook: boolean; input: string }) {
  if (opts.hook) return hook(keys, opts);
  const { stories, rows, note } = await evaluate(keys, opts).catch((e) => {
    throw e instanceof CliError ? e : new CliError(e instanceof Error ? e.message.trim() : String(e), EXIT.usage);
  });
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
