#!/usr/bin/env node

// src/cli.ts
import { appendFile, chmod, mkdir as mkdir5, mkdtemp as mkdtemp3, readFile as readFile4, rm as rm4, writeFile as writeFile5 } from "node:fs/promises";
import { devNull, homedir as homedir2, hostname, tmpdir as tmpdir3 } from "node:os";
import { basename, dirname as dirname5, join as join8, relative as relative2, resolve as resolve2, sep } from "node:path";
import { existsSync as existsSync4, rmSync } from "node:fs";
import { execFileSync as execFileSync2, spawn as spawn2 } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
// package.json
var package_default = {
  name: "@tesna-dev/cli",
  version: "0.9.1",
  description: "Agree on the tests first, then prove each one fails before the change and passes after it",
  license: "MIT",
  type: "module",
  bin: {
    tesna: "dist/tesna.mjs"
  },
  files: [
    "dist"
  ],
  engines: {
    node: ">=20"
  },
  repository: {
    type: "git",
    url: "https://github.com/tesna-dev/cli"
  },
  homepage: "https://tesna.dev",
  keywords: [
    "claude-code",
    "codex",
    "cursor",
    "mcp",
    "acceptance-tests",
    "spec-driven-development",
    "ai-agents"
  ],
  scripts: {
    build: `bun build src/bin.ts --target node --outfile dist/tesna.mjs && node -e "fs.copyFileSync('src/preload.cjs', 'dist/preload.cjs')"`,
    test: "node --test test/*.test.ts",
    prepublishOnly: "npm run build && npm test"
  },
  publishConfig: {
    access: "public"
  }
};

// src/check.ts
import { mkdtemp as mkdtemp2, rm as rm2 } from "node:fs/promises";
import { tmpdir as tmpdir2 } from "node:os";
import { dirname as dirname2, join as join3 } from "node:path";

// src/hold.ts
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
var TRIES = 3;
var KEEP_MS = 7 * 24 * 3600 * 1000;
var SESSION = /^[\w.-]{1,128}$/;
var dir = () => {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  if (!isAbsolute(base))
    throw new Error("no absolute folder for the hold count");
  return join(base, "tesna", "holds");
};
var fileOf = (session) => join(dir(), `${session}.json`);
var sessionOf = (value) => typeof value === "string" && SESSION.test(value) ? value : undefined;
async function load(session) {
  try {
    const parsed = JSON.parse(await readFile(fileOf(session), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
async function save(session, holds) {
  await mkdir(dir(), { recursive: true });
  await writeFile(fileOf(session), JSON.stringify(holds));
  for (const name of await readdir(dir()).catch(() => [])) {
    const path = join(dir(), name);
    const info = await stat(path).catch(() => {
      return;
    });
    if (info && Date.now() - info.mtimeMs > KEEP_MS)
      await unlink(path).catch(() => {});
  }
}
async function take(session, stories, unmet) {
  const holds = await load(session);
  const mine = holds[stories];
  if (mine && mine.tries >= TRIES)
    return null;
  if (!mine || !(mine.tries >= 1) || unmet < mine.best)
    holds[stories] = { best: unmet, tries: 1 };
  else
    mine.tries += 1;
  await save(session, holds);
  return holds[stories].tries;
}
async function clear(session, stories) {
  const holds = await load(session);
  if (!(stories in holds))
    return;
  delete holds[stories];
  if (Object.keys(holds).length)
    await save(session, holds);
  else
    await unlink(fileOf(session)).catch(() => {});
}

// src/prove.ts
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir as mkdir2, mkdtemp, readFile as readFile2, rm, symlink, writeFile as writeFile2 } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as join2 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// src/playwright-reporter.ts
var REPORTER = `const { readFileSync, writeFileSync } = require("node:fs");

const SEP = "\\u0001";
const STEP = /^(?:Before Hooks|After Hooks|Worker Cleanup|(?:beforeEach|afterEach|beforeAll|afterAll) hook)$/;
const within = (steps) => steps.flatMap((s) => [s, ...within(s.steps)]);
const unit = (s) => s.category === "fixture" || (s.category === "hook" && STEP.test(s.title));
const TIMEOUT = /^(?:\\x1b\\[\\d+m)*Test timeout of \\d+ms exceeded\\.(?:\\x1b\\[\\d+m)*$/;
const PID = process.pid;
const noted = (file) => {
  try {
    return readFileSync(file, "utf8").split("\\n").filter(Boolean).map((l) => l.split(" "));
  } catch {
    return [];
  }
};
const watched = (lines, id, nth) => {
  const begins = lines.flatMap((l, i) => (l[0] === "b" && Number(l[2]) === PID && l.slice(3).join(" ") === id ? [i] : []));
  const at = begins[nth - 1];
  if (at === undefined) return { up: false, stray: false };
  const mine = lines.slice(at + 1).filter((l) => l[1] === lines[at][1]);
  const end = mine.findIndex((l) => l[0] === "b");
  return { up: true, stray: (end < 0 ? mine : mine.slice(0, end)).some((l) => l[0] === "n") };
};
const same = (a, b) => a.message === b.message && a.stack === b.stack;

class TesnaReporter {
  constructor() {
    this.seen = {};
    this.ended = {};
    this.notes = process.env.TESNA_PLAYWRIGHT_UNHANDLED;
    this.facts = process.env.TESNA_PLAYWRIGHT_FACTS;
  }
  printsToStdio() {
    return false;
  }
  onTestEnd(test, result) {
    const units = within(result.steps).filter(unit);
    const owned = within(units).flatMap((s) => (s.error ? [s.error] : []));
    const before = result.steps.find((s) => s.category === "hook" && s.title === "Before Hooks");
    const ran = !!before && !within([before]).some((s) => s.error) && within(units).every((s) => s.duration >= 0);
    const errors = result.errors.filter((e) => !owned.some((o) => same(o, e)));
    const { up, stray } = watched(noted(this.notes), test.id, (this.ended[test.id] = (this.ended[test.id] ?? 0) + 1));
    const raised = !stray && errors.length > 0 && errors.every((e) => e.stack || e.location || TIMEOUT.test(e.message));
    const path = test.titlePath();
    const key = [path[1], path[2], path.slice(3).join(" \\u203A ")].join(SEP);
    (this.seen[key] ??= []).push([ran, raised, up]);
  }
  onEnd() {
    if (this.facts) writeFileSync(this.facts, JSON.stringify(this.seen));
  }
}

module.exports = TesnaReporter;
`;

// src/prove.ts
var exec = promisify(execFile);
function parseYaml(text) {
  const out = {};
  for (const line of text.split(`
`)) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m)
      continue;
    const quoted = m[2].match(/^(["'])(.*?)\1/);
    const value = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, "").trim();
    if (value)
      out[m[1]] = value;
  }
  return out;
}
function setYamlKey(text, key, value) {
  const line = `${key}: ${value}`;
  const re = new RegExp(`^${key}:.*$`, "m");
  if (re.test(text))
    return text.replace(re, line);
  return `${line}
${text}`;
}
var RANK = { failed: 3, errored: 2, passed: 1, skipped: 0 };
var worse = (a, b) => a !== undefined && RANK[a] >= RANK[b] ? a : b;
var unescapeXml = (s) => s.replace(/&#x([0-9a-f]+);|&#(\d+);|&(quot|lt|gt|amp|apos);/gi, (_, hex, dec, name) => name ? { quot: '"', lt: "<", gt: ">", amp: "&", apos: "'" }[name.toLowerCase()] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)));
function failureText(body) {
  const m = body.match(/<(?:failure|error)\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/(?:failure|error)>)/);
  if (!m)
    return "";
  const inner = (m[2] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const text = unescapeXml(m[1].match(/\smessage="([^"]*)"/)?.[1] ?? "").trim() || unescapeXml(inner).trim();
  return text.replace(/\x1b\[[0-9;]*m/g, "").split(`
`).slice(0, 12).join(`
`);
}
var UNREACHABLE = /CONNECTION[_ ]REFUSED|ECONNREFUSED|Could(?: not|n't) connect to (?:the )?server/i;
var REFUSED = /net::ERR_CONNECTION_REFUSED|NS_ERROR_CONNECTION_REFUSED|\bECONNREFUSED\b|page\.goto: Could(?: not|n't) connect/;
var ADVICE = {
  blind: "Tesna could not see inside this Playwright run, so it cannot say the test failed at its check. Run `playwright test` directly as `test:` in tesna.yaml.",
  playwright: "Tesna counts a Playwright failure as a failed check only when the error comes from the test itself and every hook and fixture around it finished. Make the test fail at an assertion on the base commit.",
  preload: `Tesna's script did not see this test start in the Playwright worker, so it cannot say the test failed at its check. This usually means the test command sets NODE_OPTIONS and replaces Tesna's value. Append to it instead, for example NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=4096". On Windows, append in your shell's own syntax.`,
  scriptMissing: "Tesna's script file (dist/preload.cjs) is missing from this install of the CLI, so it cannot say the test failed at its check. Reinstall @tesna-dev/cli.",
  pytest: "Tesna could not read where this failure started. Add `--tb=short` to the pytest command in `test:` in tesna.yaml.",
  xpass: "This test is marked `xfail(strict=True)` and passed, which pytest reports as a failure. Remove the marker, or make the test fail without your change."
};
var ADVICE_MARK = "\x01";
var SEP = "\x01";
function parseFacts(text) {
  const facts = new Map;
  try {
    for (const [key, attempts] of Object.entries(JSON.parse(text))) {
      if (Array.isArray(attempts) && attempts.length && attempts.every((a) => Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === "boolean")))
        facts.set(key, attempts);
    }
  } catch {}
  return facts;
}
var PLAYWRIGHT_HEADER = /^(?:\[[^\]]*\] › )*.+?:\d+:\d+ › /;
var playwrightReader = ({ inner }, _report, rules) => PLAYWRIGHT_HEADER.test(inner.trim().split(`
`)[0]) ? rules.facts || rules.playwright ? { advice: ADVICE.blind } : "errored" : undefined;
var IMPORT = /^(?:ImportError|ModuleNotFoundError)\b/;
var SYNTAX = /^\s*(?:SyntaxError|IndentationError|TabError)\b/m;
var XPASS = /^\[XPASS\(strict\)\]/;
var FIRST_ENTRY = /^\s*\S[^\n]*?:\d+: in (\S+)/;
var pytestReader = ({ tag, type, message, inner, name }, report) => {
  if (!report.pytest || tag !== "failure" || type !== "")
    return;
  if (IMPORT.test(message.trim()) || SYNTAX.test(message))
    return "errored";
  if (XPASS.test(message.trim()))
    return { advice: ADVICE.xpass };
  const starts = inner.match(FIRST_ENTRY)?.[1];
  if (starts === undefined)
    return { advice: ADVICE.pytest };
  return starts === name.replace(/\[[\s\S]*$/, "") ? "failed" : "errored";
};
var READERS = [playwrightReader, pytestReader];
var PYTEST_WRAPPER = /<testsuites\b[^>]*\sname="pytest tests"/;
function element(body, tag) {
  const m = body.match(new RegExp(`<${tag}\\b((?:[^>"]|"[^"]*")*?)(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`));
  return m ? { attrs: m[1], text: unescapeXml(`${m[1]} ${m[2] ?? ""}`), inner: unescapeXml((m[2] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")) } : undefined;
}
function parseJUnit(xml, failures, rules = { error: "errored" }) {
  const results = new Map;
  const wrapped = PYTEST_WRAPPER.test(xml);
  const attr = (tag, name) => unescapeXml(tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`))?.slice(1).find((v) => v !== undefined) ?? "");
  const suites = [...xml.matchAll(/<testsuite\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g)].map((s) => ({ at: s.index, host: attr(s[1], "hostname"), pytest: wrapped || attr(s[1], "name") === "pytest" }));
  for (const m of xml.matchAll(/<testcase\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = attr(m[1], "name").trim();
    const classname = attr(m[1], "classname").trim();
    const body = m[3] ?? "";
    const failure = element(body, "failure");
    const error = element(body, "error");
    const found = failure ?? error;
    const entry = found && { tag: failure ? "failure" : "error", type: attr(found.attrs, "type"), message: attr(found.attrs, "message"), inner: found.inner, name };
    const suite = suites.findLast((s) => s.at < m.index);
    const host = suite?.host ?? "";
    const report = { pytest: suite?.pytest ?? wrapped };
    const reported = attr(m[1], "name");
    const seen = rules.facts && (rules.facts.get([host, attr(m[1], "classname"), reported].join(SEP)) ?? (host && reported.startsWith(`[${host}] `) ? rules.facts.get([host, attr(m[1], "classname"), reported.slice(host.length + 3)].join(SEP)) : undefined));
    let advice = "";
    const decide = (fallback) => {
      if (seen) {
        if (seen.every(([ran, raised, loaded]) => ran && raised && loaded))
          return "failed";
        advice = rules.scriptMissing ? ADVICE.scriptMissing : seen.some(([, , loaded]) => !loaded) ? ADVICE.preload : ADVICE.playwright;
        return "errored";
      }
      const read = READERS.map((reader) => reader(entry, report, rules)).find((o) => o !== undefined);
      if (typeof read === "object") {
        advice = read.advice;
        return "errored";
      }
      return read ?? fallback;
    };
    const outcome = failure ? rules.noVerdict?.test(entry.type) || REFUSED.test(failure.text) ? "errored" : decide("failed") : error ? UNREACHABLE.test(error.text) ? "errored" : decide(report.pytest ? "errored" : rules.error) : /<skipped\b/.test(body) ? "skipped" : "passed";
    const message = failures && (outcome === "failed" || outcome === "errored") ? advice ? `${failureText(body)}${ADVICE_MARK}${advice}` : failureText(body) : "";
    for (const key of [name, classname ? `${classname}.${name}` : ""]) {
      if (!key)
        continue;
      results.set(key, worse(results.get(key), outcome));
      if (message && !failures?.has(key))
        failures?.set(key, message);
    }
  }
  return results;
}
var isOk = (v) => v.verdict === "proven" || v.verdict === "guard";
var GENERATED_KEY = /^[a-z][a-z0-9]{1,4}-\d+\.[a-z0-9]+(?:-[a-z0-9]+)*$/;
var keysIn = (name) => name.toLowerCase().split(/[^a-z0-9._-]+/).map((token) => token.replace(/\.+$/, "")).filter((token) => GENERATED_KEY.test(token));
var mentions = (name, key) => keysIn(name).includes(key.toLowerCase());
function find(results, c) {
  const key = c.test_key?.toLowerCase();
  const generated = key !== undefined && GENERATED_KEY.test(key);
  let found;
  for (const [name, outcome] of key ? results : []) {
    if (generated ? !keysIn(name).includes(key) : name !== c.test_key)
      continue;
    found = worse(found, outcome);
  }
  return found ?? results.get(c.title.trim());
}
function judge(cases, before, after) {
  return cases.map((c) => {
    if (!c.test_key)
      return { ...c, verdict: "not_automated" };
    const b = find(before, c) ?? "missing";
    const a = find(after, c) ?? "missing";
    if (a === "missing" || a === "skipped")
      return { ...c, verdict: "not_run", before: b, after: a };
    if (a === "failed" || a === "errored")
      return { ...c, verdict: "fails", before: b, after: a };
    const verdict = b === "failed" ? "proven" : c.guard ? "guard" : b === "passed" ? "proves_nothing" : "no_baseline";
    return { ...c, verdict, before: b, after: a };
  });
}
var RERUNS = 2;
var worst = (runs) => runs.reduce((a, o) => o === "missing" ? a : worse(a, o), undefined) ?? "missing";
var failureFor = (v, from) => {
  const raw = v.test_key && from.get(v.test_key) || from.get(v.title.trim()) || [...from].find(([name]) => v.test_key && mentions(name, v.test_key))?.[1];
  const [text, advice] = raw?.split(ADVICE_MARK) ?? [];
  return { text, advice };
};
var rerunSilent = (v) => {
  if (v.verdict !== "flaky" || !v.runs)
    return false;
  const reported = (runs) => runs.filter((o) => o !== "missing");
  const steady = (runs) => reported(runs).every((o) => o === runs[0]);
  return steady(v.runs.before) && steady(v.runs.after) && [...v.runs.before, ...v.runs.after].includes("missing");
};
function flakyMessage(v, runs, reruns) {
  const failed = reruns.after.findIndex((m) => ["failed", "errored"].includes(find(m, v) ?? ""));
  if (failed >= 0) {
    const text = reruns.afterFailures?.[failed] && failureFor(v, reruns.afterFailures[failed]).text;
    return `Run ${failed + 2} of ${RERUNS + 1} with your change failed${text ? `:
${text}` : "."}`;
  }
  return rerunSilent({ ...v, verdict: "flaky", runs }) ? "A run again reported nothing for this test, so it could not be compared with the first." : undefined;
}
function settle(verdicts, reruns) {
  if (!reruns.before.length && !reruns.after.length)
    return verdicts;
  return verdicts.map((v) => {
    if (v.verdict !== "proven" || reruns.skip?.includes(v.test_key))
      return v;
    const side = (first, more) => [first, ...more.map((m) => find(m, v) ?? "missing")];
    const runs = { before: side(v.before, reruns.before), after: side(v.after, reruns.after) };
    const steady = ([first, ...rest]) => rest.every((o) => o === first);
    if (steady(runs.before) && steady(runs.after))
      return { ...v, runs };
    return { ...v, verdict: "flaky", before: worst(runs.before), after: worst(runs.after), runs, message: flakyMessage(v, runs, reruns) };
  });
}
function runCounts(v) {
  if (!v.runs)
    return "";
  const count = (runs, outcome) => `${outcome} ${runs.filter((o) => o === outcome).length}/${runs.length}`;
  return `${count(v.runs.before, "failed")} → ${count(v.runs.after, "passed")}`;
}
function withFailures(verdicts, failures, baseFailures = new Map) {
  return verdicts.map((v) => {
    const erroredBefore = v.verdict === "no_baseline" && v.before === "errored";
    if (v.verdict !== "fails" && !erroredBefore)
      return v;
    const { text, advice } = failureFor(v, erroredBefore ? baseFailures : failures);
    if (erroredBefore)
      return { ...v, ...advice ? { advice } : {}, message: advice ? `Without your change the test failed${text ? `:
${text}` : "."}` : `Without your change the test errored before it could check anything${text ? `:
${text}` : "."}` };
    return text ? { ...v, message: text } : v;
  });
}
var LABEL = {
  proven: "proven: fails without the change, passes with it",
  guard: "guard: still passes",
  proves_nothing: "proves nothing: passes even without the change",
  no_baseline: "not proven: it couldn't run without the change, so nothing showed it failing there",
  flaky: "flaky: it gave different results when run again, so it is not proven",
  fails: "fails on this commit",
  not_run: "no test ran for it",
  not_automated: "not automated yet"
};
var SILENT_LABEL = "not proven: a run again reported nothing for it, so it was not compared";
var labelOf = (v) => rerunSilent(v) ? SILENT_LABEL : LABEL[v.verdict];
function storyKeys(text, projectKey) {
  const escaped = projectKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}-(\\d+)\\b`, "gi");
  return [...new Set([...text.matchAll(re)].map((m) => `${projectKey.toUpperCase()}-${m[1]}`))];
}
function testCommand(template, files, junit, platform = process.platform) {
  const quote = (s) => platform === "win32" ? `"${s.replaceAll('"', '""')}"` : `'${s.replaceAll("'", `'\\''`)}'`;
  return template.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
}
async function git(args, cwd = process.cwd()) {
  return (await exec("git", ["-c", "core.quotePath=false", ...args], { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
}
async function baseRef(explicit, env = process.env) {
  if (explicit)
    return explicit;
  if (env.GITHUB_BASE_REF) {
    const ref = `origin/${env.GITHUB_BASE_REF}`;
    await git(["rev-parse", "--verify", "--quiet", ref]).catch(() => git(["fetch", "--no-tags", "origin", `${env.GITHUB_BASE_REF}:refs/remotes/${ref}`]));
    return ref;
  }
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    try {
      await git(["rev-parse", "--verify", "--quiet", ref]);
      return ref;
    } catch {}
  }
  throw new Error("No base branch found. Pass --base <ref>.");
}
function shell(command, cwd, quiet, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: quiet ? "ignore" : ["ignore", "inherit", "inherit"],
      env: { ...process.env, ...env, TESNA_TOKEN: undefined, TESNA_GITHUB_TOKEN: undefined }
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}
function prHeadSha(env = process.env, read = (p) => readFileSync(p, "utf8")) {
  if (!env.GITHUB_EVENT_PATH || !/^pull_request/.test(env.GITHUB_EVENT_NAME ?? ""))
    return;
  try {
    const sha = JSON.parse(read(env.GITHUB_EVENT_PATH)).pull_request?.head?.sha;
    return typeof sha === "string" && /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
  } catch {
    return;
  }
}
async function checkout(commit, root, sub, overlay, install) {
  const dir2 = await mkdtemp(join2(tmpdir(), "tesna-prove-"));
  await git(["worktree", "add", "--detach", "--force", dir2, commit], root);
  try {
    for (const file of overlay) {
      const target = join2(dir2, file.path);
      await mkdir2(dirname(target), { recursive: true });
      const { stdout } = await exec("git", ["show", `${file.from}:${file.path}`], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
      await writeFile2(target, stdout);
    }
    if (install) {
      const code = await shell(install, join2(dir2, sub), true);
      if (code !== 0)
        throw new Error(`\`${install}\` failed with exit code ${code} in a clean checkout of ${commit.slice(0, 7)}.`);
    } else {
      for (const d of new Set(["", sub])) {
        const from = join2(root, d, "node_modules");
        const to = join2(dir2, d, "node_modules");
        if (existsSync(from) && !existsSync(to))
          await symlink(from, to, "dir");
      }
    }
  } catch (e) {
    await git(["worktree", "remove", "--force", dir2], root).catch(() => rm(dir2, { recursive: true, force: true }));
    throw e;
  }
  return dir2;
}
function e2eReport(dir2) {
  for (let d = dir2;; d = dirname(d)) {
    if (["ts", "mts", "js", "mjs"].some((ext) => existsSync(join2(d, `e2e.config.${ext}`))))
      return join2(d, ".e2e", "junit.xml");
    if (dirname(d) === d)
      return;
  }
}
var PLAYWRIGHT_TEST = /(?<![\w-])playwright(?:@[\w.^~<>=*-]+)? test(?![\w-])/g;
function rerunCommand(template) {
  if (!runnersIn(template).some((r) => r.retriesOff))
    return template;
  return template.replace(/\s--retries(?:=\S+|\s+[^\s-]\S*)/g, "").replace(PLAYWRIGHT_TEST, "$& --retries=0");
}
var PYTEST_TB = /(?<![\w-])--tb(?:=|\s+)\S+/g;
function pytestCommand(template) {
  return runnersIn(template).some((r) => r.name === "pytest") ? template.replace(PYTEST_TB, "--tb=short") : template;
}
var PRELOAD = fileURLToPath(new URL("./preload.cjs", import.meta.url));
var withPreload = (current, preload = PRELOAD) => existsSync(preload) ? [current, `--require "${preload.replace(/[\\"]/g, "\\$&")}"`].filter(Boolean).join(" ") : current;
async function runTests(dir2, template, files, quiet, failures, junit = join2(dir2, ".tesna-junit.xml"), { again = false, classify = true, preload = PRELOAD } = {}) {
  const e2e = runnersIn(template).some((r) => r.name === "e2e") ? e2eReport(dir2) : undefined;
  if (e2e)
    await rm(e2e, { force: true });
  await rm(junit, { force: true });
  const scratch = classify ? await mkdtemp(join2(tmpdir(), "tesna-run-")) : undefined;
  const env = { TESNA_JUNIT: junit, JEST_JUNIT_OUTPUT_FILE: junit, PLAYWRIGHT_JUNIT_OUTPUT_FILE: junit, PLAYWRIGHT_JUNIT_OUTPUT_NAME: junit };
  const factsFile = scratch && join2(scratch, "facts.json");
  try {
    if (scratch) {
      await writeFile2(join2(scratch, "reporter.cjs"), REPORTER);
      Object.assign(env, {
        PW_TEST_REPORTER: join2(scratch, "reporter.cjs"),
        TESNA_PLAYWRIGHT_FACTS: factsFile,
        TESNA_PLAYWRIGHT_UNHANDLED: join2(scratch, "unhandled.log"),
        PYTEST_ADDOPTS: [process.env.PYTEST_ADDOPTS, "--tb=short"].filter(Boolean).join(" ")
      });
      env.NODE_OPTIONS = withPreload(process.env.NODE_OPTIONS, preload);
    }
    await shell(testCommand(classify ? pytestCommand(again ? rerunCommand(template) : template) : template, files, junit), dir2, quiet, env);
    const facts = factsFile ? await readFile2(factsFile, "utf8").then(parseFacts, () => {
      return;
    }) : undefined;
    for (const path of e2e ? [junit, e2e] : [junit]) {
      try {
        return parseJUnit(await readFile2(path, "utf8"), failures, rulesFor(template, facts, !existsSync(preload)));
      } catch {}
    }
    return new Map;
  } finally {
    if (scratch)
      await rm(scratch, { recursive: true, force: true });
  }
}
var once = (subject, plural, why) => `${subject} ran once and ${plural ? "were" : "was"} not run again to check ${plural ? "they are" : "it is"} stable: ${why}.`;
var NO_FILE = "no test file holding the key or title was found";
async function rerunPlan(dir2, changed, tracked, candidates, template) {
  const none = (why) => ({ files: [], skip: candidates.map((c) => c.test_key), note: once(`The proven test case${candidates.length > 1 ? "s" : ""}`, candidates.length > 1, why) });
  if (!template.includes("{files}"))
    return none("the test command in tesna.yaml has no {files}, so another run would run every test");
  if (changed.length)
    return { files: changed, skip: [], note: undefined };
  const texts = await Promise.all(tracked.map((f) => readFile2(join2(dir2, f), "utf8").then((t) => t.toLowerCase(), () => "")));
  const picked = new Set;
  const lost = [];
  for (const c of candidates) {
    const needles = [c.test_key, c.title.trim()].filter(Boolean).map((n) => n.toLowerCase());
    const found = texts.flatMap((t, i) => needles.some((n) => t.includes(n)) ? [i] : []);
    if (found.length)
      found.forEach((i) => picked.add(i));
    else
      lost.push(c);
  }
  if (!picked.size)
    return none(NO_FILE);
  const shown = lost.slice(0, 3).map((c) => c.test_key);
  const names = `${shown.join(", ")}${lost.length > shown.length ? ` and ${lost.length - shown.length} more` : ""}`;
  return { files: tracked.filter((_, i) => picked.has(i)), skip: lost.map((c) => c.test_key), note: lost.length ? once(names, lost.length > 1, NO_FILE) : undefined };
}
async function proveCommit(opts) {
  const root = await git(["rev-parse", "--show-toplevel"]);
  if (await git(["status", "--porcelain"], root)) {
    throw new Error("Commit your work first. prove tests commits, so its results match what you push.");
  }
  if (await git(["rev-parse", "--is-shallow-repository"], root) === "true")
    await git(["fetch", "--unshallow", "--no-tags", "origin"], root);
  const base = await baseRef(opts.base);
  const head = await git(["rev-parse", "HEAD"], root);
  const mergeBase = await git(["merge-base", base, head], root);
  const prefix = opts.sub ? `${opts.sub}/` : "";
  const changed = (await git(["diff", "--name-only", "--diff-filter=AMR", mergeBase, head], root)).split(`
`).filter((f) => f.startsWith(prefix) && opts.tests.test(f.slice(prefix.length)));
  const files = changed.map((f) => f.slice(prefix.length));
  const touched = (await git(["diff", "--name-only", "-M", mergeBase, head], root)).split(`
`).filter((f) => f.startsWith(prefix) && opts.tests.test(f.slice(prefix.length)));
  const testDiff = touched.length ? await git(["diff", "-M", "-U0", mergeBase, head, "--", ...touched], root) : "";
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..${head}`], root);
  const branch = process.env.GITHUB_HEAD_REF || await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const dirs = [];
  try {
    const beforeDir = await checkout(mergeBase, root, opts.sub, changed.map((path) => ({ path, from: head })), opts.install);
    dirs.push(beforeDir);
    const afterDir = await checkout(head, root, opts.sub, [], opts.install);
    dirs.push(afterDir);
    opts.onPhase?.("Without your change: running the tests (1 of 2)");
    const baseFailures = new Map;
    const before = await runTests(join2(beforeDir, opts.sub), opts.template, files, true, baseFailures);
    opts.onPhase?.("With your change: running the tests (2 of 2)");
    const failures = new Map;
    const after = await runTests(join2(afterDir, opts.sub), opts.template, files, opts.quiet, failures);
    const refs = `${branch}
${log}`;
    const planned = await opts.cases(refs);
    const candidates = opts.rerun ? judge(planned.cases, before, after).filter((v) => v.verdict === "proven") : [];
    const reruns = { before: [], after: [], afterFailures: [] };
    const notes = [];
    if (candidates.length) {
      const here = join2(afterDir, opts.sub);
      const tracked = files.length ? [] : (await git(["ls-files"], here)).split(`
`).filter((f) => f && opts.tests.test(f));
      const plan = await rerunPlan(here, files, tracked, candidates, opts.template);
      if (plan.note)
        notes.push(plan.note);
      reruns.skip = plan.skip;
      if (plan.files.length) {
        for (let i = 1;i <= RERUNS; i++) {
          opts.onPhase?.(`Running the tests again to check they are stable (${i} of ${RERUNS})`);
          reruns.before.push(await runTests(join2(beforeDir, opts.sub), opts.template, plan.files, true, undefined, undefined, { again: true }));
          const rerunFailures = new Map;
          reruns.after.push(await runTests(join2(afterDir, opts.sub), opts.template, plan.files, true, rerunFailures, undefined, { again: true }));
          reruns.afterFailures.push(rerunFailures);
        }
      }
    }
    const workflows = await changedWorkflows(root, mergeBase, head);
    const configs = await changedConfig(root, mergeBase, head, `${prefix}tesna.yaml`);
    return { root, head, mergeBase, changed, before, after, failures, baseFailures, testDiff, planned, reruns, notes, workflows, configs };
  } finally {
    for (const d of dirs)
      await git(["worktree", "remove", "--force", d], root).catch(() => rm(d, { recursive: true, force: true }));
  }
}
var withoutComments = (text) => text.replace(/^\s*#.*$/gm, "");
var runsTesna = (text) => /\buses:\s*["']?tesna-dev\/|@tesna-dev\/cli|\btesna\s+prove\b/.test(withoutComments(text));
async function changedWorkflows(root, base, head) {
  const rows = (await git(["diff", "--name-status", "-M", base, head, "--", ".github/workflows"], root)).split(`
`).filter(Boolean);
  const show = (ref, path) => git(["show", `${ref}:${path}`], root).catch(() => "");
  const changed = [];
  for (const row of rows) {
    const paths = row.split("\t").slice(1).filter((p) => /\.ya?ml$/.test(p));
    const texts = await Promise.all(paths.flatMap((p) => [show(base, p), show(head, p)]));
    if (paths.length && texts.some(runsTesna))
      changed.push(paths.at(-1));
  }
  return changed;
}
var CONFIG_KEYS = ["test", "tests", "install"];
async function changedConfig(root, base, head, path) {
  const read = (ref) => git(["show", `${ref}:${path}`], root).then(parseYaml, () => ({}));
  const [was, now] = await Promise.all([read(base), read(head)]);
  const keys = CONFIG_KEYS.filter((k) => was[k] !== now[k]);
  return keys.length ? [{ file: path, keys }] : [];
}
function globToRegex(glob) {
  const parts = glob.split(/\s+/).filter(Boolean).map((g) => {
    let re = "";
    for (let i = 0;i < g.length; i++) {
      const c = g[i];
      if (c === "*" && g[i + 1] === "*") {
        re += g[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += g[i + 2] === "/" ? 2 : 1;
      } else if (c === "*")
        re += "[^/]*";
      else if (c === "?")
        re += "[^/]";
      else
        re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return re;
  });
  return new RegExp(`^(?:${parts.join("|")})$`);
}
var DEFAULT_TESTS = "**/*.test.* **/*.spec.* **/__tests__/** **/tests/** **/test/**";
var COUNT = {
  guard: ["guard still passes", "guards still pass"],
  proves_nothing: ["proves nothing", "prove nothing"],
  flaky: ["flaky", "flaky"],
  fails: ["fails", "fail"],
  no_baseline: ["test didn't run before", "tests didn't run before"],
  not_run: ["test didn't run", "tests didn't run"],
  not_automated: ["not automated", "not automated"]
};
var PROBLEMS = ["proves_nothing", "flaky", "fails", "no_baseline", "not_run", "not_automated"];
function tally(verdicts) {
  const agreed = verdicts.filter((v) => !v.assumed);
  const assumed = verdicts.filter((v) => v.assumed);
  const n = (list, k) => list.filter((v) => v.verdict === k).length;
  const text = (k, count) => `${count} ${COUNT[k][count === 1 ? 0 : 1]}`;
  return {
    proven: n(agreed, "proven"),
    total: agreed.length - n(agreed, "guard"),
    guard: n(agreed, "guard") ? text("guard", n(agreed, "guard")) : "",
    problems: PROBLEMS.filter((k) => n(verdicts, k)).map((kind) => ({ kind, count: n(verdicts, kind), text: text(kind, n(verdicts, kind)) })),
    agreed: agreed.length,
    assumed: assumed.length,
    agree: [...new Set(assumed.map((v) => v.story))].map((s) => `tesna agree ${s}`),
    unagreed: [...new Set(assumed.map((v) => v.story))].filter((s) => !agreed.some((v) => v.story === s && v.verdict !== "guard"))
  };
}
var passes = (verdicts) => verdicts.length > 0 && verdicts.every(isOk) && !tally(verdicts).unagreed.length;
var list = (items) => new Intl.ListFormat("en").format(items);
var assumedNote = (t, quote = "") => `${t.assumed} test case${t.assumed === 1 ? " is" : "s are"} assumed: nobody has agreed ${t.assumed === 1 ? "it" : "them"} yet. ${t.unagreed.length ? `${list(t.unagreed)} ${t.unagreed.length === 1 ? "has" : "have"} no agreed test case to prove, so prove does not pass. ` : ""}Once a person says ${t.assumed === 1 ? "it is" : "they are"} right: ${list(t.agree.map((c) => `${quote}${c}${quote}`))}${t.unagreed.length ? ", then run prove again" : ""}`;
var flagsTitle = (flags) => flags.some((f) => f.kind === "workflow_changed" || f.kind === "config_changed") ? "Changed files worth a look" : "Changed tests worth a look";
function summaryMarkdown(r) {
  const t = tally(r.verdicts);
  const icon = (v) => isOk(v) ? "✅" : v.verdict === "not_automated" ? "➖" : "❌";
  const cell = (s) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const headline = t.total || !t.assumed ? `${t.proven} of ${t.total} ${t.assumed ? "agreed " : ""}test cases proven` : t.agreed ? "No agreed test cases to prove yet" : "No agreed test cases yet";
  return [
    `### Tesna prove · ${headline}${t.assumed ? ` · ${t.assumed} assumed, not agreed yet${t.problems.map((p) => ` · ${p.text}`).join("")}` : ""}${t.guard && ` · ${t.guard}`}`,
    "",
    `Stories ${r.stories.join(", ")} on commit \`${r.commit.slice(0, 7)}\`. Each test must fail without the change and pass with it.`,
    "",
    "| | Story | Test case | Verdict |",
    "| --- | --- | --- | --- |",
    ...r.verdicts.map((v) => `| ${icon(v)} | ${cell(v.story_title ? `${v.story} ${v.story_title}` : v.story)} | ${cell(v.title)} | ${labelOf(v)}${v.runs ? ` (${runCounts(v)})` : ""}${v.assumed ? " (assumed, not agreed yet)" : ""} |`),
    "",
    ...t.assumed ? [assumedNote(t, "`"), ""] : [],
    ...r.verdicts.some((v) => v.advice) ? ["#### What to do", "", ...r.verdicts.filter((v) => v.advice).map((v) => `- ${cell(v.title)}: ${cell(v.advice)}`), ""] : [],
    ...r.notes?.length ? [...r.notes, ""] : [],
    ...r.flags?.length ? [`#### ${flagsTitle(r.flags)}`, "", ...r.flags.map((f) => `- \`${f.file}\`: ${cell(f.detail)}`), ""] : [],
    r.uploaded === undefined ? "Results were not uploaded: use a CI key (tsn_) as the token." : `Uploaded ${r.uploaded} results to Tesna.`,
    ""
  ].join(`
`);
}
var RUNNERS = [
  { word: "vitest", name: "Vitest", dep: "vitest", test: "npx vitest run {files} --reporter=junit --outputFile={junit}", errorIsNoRun: true },
  { word: "jest", name: "Jest", dep: "jest", test: "npx jest {files} --reporters=default --reporters=jest-junit", needs: "jest-junit", errorIsNoRun: true },
  { word: "mocha", name: "Mocha", dep: "mocha", test: "npx mocha {files} --reporter xunit --reporter-option output={junit}", errorIsNoRun: true },
  { word: "playwright", name: "Playwright", dep: "@playwright/test", test: "npx playwright test {files} --reporter=junit", errorIsNoRun: true, retriesOff: true, ci: { dep: "@playwright/test", run: "npx --no-install playwright install --with-deps" } },
  {
    word: "e2e run",
    at: /(?<!(?:--filter|-F|--prefix|-C|--cwd|--dir|--workspace|-w|\bworkspace)\s+)(?:(?<=^|\s)|(?<=\.bin\/))e2e(?:@[\w.^~<>=*-]+)? run\b/,
    name: "e2e",
    dep: "e2e",
    test: "npx e2e run {files} --reporter junit --retries 0 --output .e2e",
    errorIsNoRun: true,
    noVerdict: /^(?:ASSERTION_INCONCLUSIVE|MODEL_REFUSED|MODEL_OUTPUT_INVALID|CONTEXT_OVERFLOW|STEP_BUDGET_EXHAUSTED|STEP_NO_CONCLUSION|STEP_TIMEOUT|AUTOMATION_UNSUPPORTED|APP_NOT_OPEN)$/,
    ignore: ".e2e/",
    ci: { dep: "@e2e-dev/web", run: "npx --no-install e2e-web install chromium --with-deps" },
    node: 24
  },
  { word: "cypress", name: "Cypress" },
  { word: "pytest", name: "pytest", errorIsNoRun: true },
  { word: "node --test", name: "node:test", test: "node --test --test-reporter=junit --test-reporter-destination={junit} {files}", errorIsNoRun: true },
  { word: "bun test", name: "bun test", test: "bun test {files} --reporter=junit --reporter-outfile={junit}", errorIsNoRun: true }
];
var AT = new Map(RUNNERS.map((r) => [r, r.at ?? new RegExp(`(?<![\\w.-])${r.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w:.-])`)]));
function runnersIn(command) {
  return RUNNERS.map((r) => ({ r, i: command.search(AT.get(r)) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i).map((x) => x.r);
}
var frameworkOf = (command) => runnersIn(command)[0]?.name;
function ciSetup(command, deps = {}) {
  const found = runnersIn(command);
  return { node: Math.max(22, ...found.map((r) => r.node ?? 0)), steps: found.flatMap((r) => r.ci && (r.ci.dep in deps) ? [r.ci.run] : []) };
}
function rulesFor(command, facts, scriptMissing = false) {
  const found = runnersIn(command);
  return {
    error: found.length > 0 && found.every((r) => r.errorIsNoRun) ? "errored" : "failed",
    noVerdict: found.find((r) => r.noVerdict)?.noVerdict,
    facts,
    playwright: found.some((r) => r.name === "Playwright"),
    ...scriptMissing ? { scriptMissing } : {}
  };
}
function detectRunner(pkg) {
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const script = pkg?.scripts?.test ?? "";
  const named = runnersIn(script).filter((r) => r.test);
  const runner = named[0] ?? RUNNERS.find((r) => r.test && r.dep && (r.dep in deps) && !/^(?:workspace|file|link|portal):/.test(deps[r.dep]));
  if (!runner?.test)
    return;
  return { name: runner.name, test: runner.test, needs: runner.needs && !(runner.needs in deps) ? runner.needs : undefined, ignore: runner.ignore };
}
var TEST_EXAMPLES = RUNNERS.filter((r) => r.word === "vitest" || r.word === "node --test").map((r) => `  test: ${r.test}`).join(`
`);

// src/check.ts
var LABEL2 = { passing: "has a passing test", failing: "failing", missing: "no test yet" };
var CLI = "npx @tesna-dev/cli";
var NO_REPORT = "The test command wrote no JUnit report, so no test could be read. Run it yourself to see why.";
async function evaluate(keys, opts) {
  const { config, sub } = await findConfig();
  const project = opts.project ?? config.project;
  if (!project)
    throw new CliError("No project. Run `tesna init` first.", EXIT.usage);
  if (!config.test)
    throw new CliError("tesna.yaml has no test command. Run `tesna init` to detect it, or add one with {files} and {junit}.", EXIT.usage);
  const root = await git(["rev-parse", "--show-toplevel"]);
  const mergeBase = await git(["merge-base", await baseRef(opts.base), "HEAD"], root);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "");
  const log = await git(["log", "--format=%s%n%b", `${mergeBase}..HEAD`], root);
  const named = keys.length ? keys.map((k) => k.toUpperCase()) : storyKeys(`${branch}
${log}`, project);
  const tracked = await git(["diff", "--name-only", "--diff-filter=AMR", mergeBase], root);
  const untracked = await git(["ls-files", "--others", "--exclude-standard"], root);
  const changed = [...new Set(`${tracked}
${untracked}`.split(`
`).filter(Boolean))];
  if (!named.length || opts.hook && !changed.length)
    return { stories: [], rows: [] };
  const stories = [];
  const cases = [];
  for (const story of named) {
    const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/test-cases`);
    if (res.status === 404 && !keys.length)
      continue;
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new CliError(`${story}: ${failureText2(body, res.status)}`, EXIT.failed);
    stories.push(story);
    for (const t of body.test_cases ?? [])
      cases.push({ story, title: t.title, test_key: t.test_key });
  }
  const testKeys = cases.flatMap((c) => c.test_key ? ["-e", c.test_key] : []);
  const keyed = testKeys.length ? (await git(["grep", "-l", "-I", "-i", "-F", "--untracked", ...testKeys], root).catch(() => "")).split(`
`).filter(Boolean) : [];
  const prefix = sub ? `${sub}/` : "";
  const tests = globToRegex(config.tests ?? DEFAULT_TESTS);
  const files = [...new Set([...changed, ...keyed])].filter((f) => f.startsWith(prefix) && tests.test(f.slice(prefix.length))).map((f) => f.slice(prefix.length));
  let results = new Map;
  if (files.length && cases.length) {
    const dir2 = await mkdtemp2(join3(tmpdir2(), "tesna-check-"));
    try {
      results = await runTests(join3(root, sub), config.test, files, true, undefined, join3(dir2, "junit.xml"), { classify: false });
    } finally {
      await rm2(dir2, { recursive: true, force: true });
    }
  }
  const rows = cases.map((c) => {
    const outcome = find(results, c);
    return { ...c, status: outcome === "passed" ? "passing" : outcome === "failed" || outcome === "errored" ? "failing" : "missing" };
  });
  return { stories, rows, note: files.length && cases.length && !results.size ? NO_REPORT : undefined };
}
var describe = (r) => `${r.story}  ${r.title}${r.test_key ? ` (${r.test_key})` : ""}`;
async function packageDirs() {
  if ((await findConfig()).config.project)
    return [process.cwd()];
  const root = await git(["rev-parse", "--show-toplevel"]);
  const found = await git(["ls-files", "--cached", "--others", "--exclude-standard", "--", "tesna.yaml", "**/tesna.yaml"], root);
  return found.split(`
`).filter(Boolean).map((f) => join3(root, dirname2(f)));
}
function holdReason(list2, open, total, notes, n, of) {
  const names = list2.join(", ");
  const lines = open.map((r) => `- ${describe(r)}: ${LABEL2[r.status]}`);
  if (of > 1 && n >= of)
    return [
      `Tesna: stopping with ${names} unproven after ${of} ${of === 1 ? "try" : "tries"}. ${open.length} of ${total} test cases have no passing test yet.`,
      ...lines,
      ...notes,
      "This was the last try: Tesna will let your next stop through. The pull request check still decides.",
      "Tell the person which agreed test case still has no passing test, and why. Do not change, delete or weaken an agreed test to get green; propose the change in Tesna instead."
    ].join(`
`);
  const left = of - n;
  return [
    `Tesna: before you call ${names} done, ${open.length} of ${total} test cases have no passing test yet.${of > 1 ? ` This is try ${n} of ${of}.` : ""}`,
    ...lines,
    ...notes,
    `If you only answered a question or are waiting for the user, or the person told you to stop or not to write tests, say so and stop: ${left ? `this check sends you back ${left === 1 ? "one more time" : `${left} more times`} at most` : "this check will not ask again right away"}.`,
    "Otherwise write or fix the code and the tests (put each test key in its test's name). Do not change, delete or weaken an agreed test to get green; propose the change in Tesna instead.",
    `Then run \`${CLI} check ${list2.join(" ")}\` until it passes. Before you open a pull request, commit and run \`${CLI} prove ${list2.join(" ")}\`.`
  ].join(`
`);
}
async function hook(keys, opts) {
  try {
    let input = null;
    try {
      input = JSON.parse(opts.input);
    } catch {}
    if (!input || typeof input !== "object" || typeof input.stop_hook_active !== "boolean")
      return EXIT.ok;
    const session = sessionOf(input.session_id);
    if (input.stop_hook_active && !session)
      return EXIT.ok;
    if (typeof input.cwd === "string")
      process.chdir(input.cwd);
    const stories = [];
    const rows = [];
    const notes = new Set;
    for (const dir2 of await packageDirs()) {
      process.chdir(dir2);
      const part = await evaluate(keys, { ...opts, hook: true }).catch(() => null);
      if (!part)
        continue;
      stories.push(...part.stories);
      rows.push(...part.rows);
      if (part.note)
        notes.add(part.note);
    }
    const open = rows.filter((r) => r.status !== "passing");
    const list2 = [...new Set(stories)];
    const state = [...list2].sort().join(",");
    if (!open.length) {
      if (session && list2.length)
        await clear(session, state).catch(() => {});
      return EXIT.ok;
    }
    let n;
    if (session)
      n = await take(session, state, open.length).catch(() => {
        return;
      });
    if (n === null)
      return EXIT.ok;
    if (n === undefined && input.stop_hook_active)
      return EXIT.ok;
    const of = n === undefined ? 1 : TRIES;
    console.log(JSON.stringify({ decision: "block", reason: holdReason(list2, open, rows.length, notes, n ?? 1, of) }));
  } catch {}
  return EXIT.ok;
}
async function check(keys, opts) {
  if (opts.hook)
    return hook(keys, opts);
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
  for (const r of open)
    console.log(`${r.status === "failing" ? "✗" : "·"} ${r.story}  ${r.title}
    ${r.test_key ?? "no test key"}: ${LABEL2[r.status]}`);
  if (note)
    console.log(note);
  const list2 = stories.join(" ");
  if (!rows.length)
    console.log(`${list2} has no test cases to check.`);
  else if (ok)
    console.log(`All ${rows.length} test cases of ${list2} have a passing test. Before you open a pull request: ${CLI} prove ${list2}`);
  else
    console.log(`
${rows.length - open.length} of ${rows.length} test cases have a passing test. Fix the rest, then run: ${CLI} check ${list2}`);
  return ok ? EXIT.ok : EXIT.failed;
}

// src/ci.ts
import { existsSync as existsSync2, readdirSync, readFileSync as readFileSync2 } from "node:fs";
import { join as join4 } from "node:path";
var WORKFLOW = ".github/workflows/tesna.yml";
var read = (path) => {
  try {
    return readFileSync2(path, "utf8");
  } catch {
    return "";
  }
};
function dependencies(dir2) {
  try {
    const pkg = JSON.parse(read(join4(dir2, "package.json")));
    return { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return {};
  }
}
function manager(root, dir2) {
  const has = (file) => existsSync2(join4(root, dir2, file));
  if (has("bun.lock") || has("bun.lockb"))
    return { lock: true, setup: ["      - uses: oven-sh/setup-bun@v2"], install: "bun install --frozen-lockfile" };
  if (has("pnpm-lock.yaml")) {
    const pinned = /"packageManager"\s*:/.test(read(join4(root, dir2, "package.json")));
    const options = pinned ? dir2 ? [`          package_json_file: ${yaml(`${dir2}/package.json`)}`] : [] : ["          version: latest"];
    return { lock: true, setup: ["      - uses: pnpm/action-setup@v4", ...options.length ? ["        with:", ...options] : []], install: "pnpm install --frozen-lockfile" };
  }
  if (has("yarn.lock"))
    return { lock: true, setup: ["      - run: corepack enable"], install: has(".yarnrc.yml") ? "yarn install --immutable" : "yarn install --frozen-lockfile" };
  if (has("package-lock.json"))
    return { lock: true, setup: [], install: "npm ci" };
  if (has("package.json"))
    return { lock: false, setup: [], install: "npm install --no-package-lock" };
  return;
}
var yaml = (value) => /^[\w./-]+$/.test(value) ? value : JSON.stringify(value);
var folder = (value) => value.trim().replace(/^\.\//, "").replace(/\/+$/, "").replace(/^\.$/, "");
var DEFAULT_DIR = /^\s*defaults:\s*\n\s*run:\s*\n(?:\s*shell:.*\n)?\s*working-directory:\s*["']?([^"'\n#]+)/m;
function provedFolders(text) {
  const lines = text.split(`
`).filter((line) => line.trim() && !line.trim().startsWith("#"));
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  const top = lines.slice(0, Math.max(start, 0)).join(`
`);
  const body = start < 0 ? lines : lines.slice(start + 1);
  const jobIndent = body.length ? body[0].search(/\S/) : 0;
  const jobs = [];
  for (const line of body) {
    const at = line.search(/\S/);
    if (start >= 0 && at < jobIndent)
      break;
    if (at === jobIndent || !jobs.length)
      jobs.push([line]);
    else
      jobs[jobs.length - 1].push(line);
  }
  const workflowDefault = top.match(DEFAULT_DIR)?.[1];
  return jobs.flatMap((job) => {
    const defaults = job.join(`
`).match(DEFAULT_DIR)?.[1] ?? workflowDefault;
    const steps = [];
    let indent = -1;
    for (const line of job) {
      const at = line.search(/\S/);
      if (/^\s*- /.test(line)) {
        steps.push(line);
        indent = at;
      } else if (indent >= 0 && at > indent)
        steps[steps.length - 1] += `
${line}`;
      else
        indent = -1;
    }
    return steps.flatMap((step) => {
      const action = /uses:\s*["']?tesna-dev\/cli@/.test(step);
      if (!action && !/@tesna-dev\/cli\S*\s+prove\b/.test(step))
        return [];
      const own = step.match(/working-directory:\s*["']?([^"'\n#]+)/)?.[1];
      if (own !== undefined)
        return [folder(own)];
      if (action)
        return [""];
      return [folder(step.match(/\bcd\s+["']?([^\s"'&;]+)/)?.[1] ?? defaults ?? "")];
    });
  });
}
function tesnaWorkflow(root, sub = "") {
  const dir2 = join4(root, ".github", "workflows");
  try {
    const file = readdirSync(dir2).find((name) => /\.ya?ml$/.test(name) && provedFolders(read(join4(dir2, name))).includes(folder(sub)));
    return file ? `.github/workflows/${file}` : undefined;
  } catch {
    return;
  }
}
function workflowPath(root, sub) {
  const names = [WORKFLOW, ...sub ? [`.github/workflows/tesna-${sub.replace(/[^\w.-]+/g, "-")}.yml`] : []];
  return names.find((name) => !existsSync2(join4(root, name)));
}
function workflow(root, sub, test, keyless) {
  const dirs = [...new Set(["", sub])];
  const locked = dirs.filter((d) => manager(root, d)?.lock);
  const workspaces = /"workspaces"\s*:/.test(read(join4(root, "package.json"))) || existsSync2(join4(root, "pnpm-workspace.yaml"));
  const bare = dirs.filter((d) => manager(root, d));
  const unlocked = workspaces || !bare.includes(sub) ? bare.slice(0, 1) : [sub];
  const installs = (locked.length ? locked : unlocked).map((d) => ({ dir: d, pm: manager(root, d) }));
  const { node, steps } = ciSetup(test, { ...dependencies(root), ...dependencies(join4(root, sub)) });
  const inDir = (d, indent = "        ") => d ? [`${indent}working-directory: ${yaml(d)}`] : [];
  const setup = [...new Set(installs.map((i) => i.pm.setup.join(`
`)).filter(Boolean))].flatMap((block) => block.split(`
`));
  return [
    "name: Tesna prove",
    "on: pull_request",
    "jobs:",
    "  prove:",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: read",
    "      statuses: write",
    "      pull-requests: write",
    ...keyless ? ["      id-token: write"] : [],
    "    steps:",
    "      - uses: actions/checkout@v4",
    ...installs.length ? ["      - uses: actions/setup-node@v4", "        with:", `          node-version: ${node}`, ...setup] : [],
    ...installs.flatMap((i) => [`      - run: ${i.pm.install}`, ...inDir(i.dir)]),
    ...steps.flatMap((step) => [`      - run: ${step}`, ...inDir(sub)]),
    "      - uses: tesna-dev/cli@v0",
    ...keyless ? [] : ["        with:", "          token: ${{ secrets.TESNA_TOKEN }}"],
    ...keyless && (keyless.binding || sub) ? ["        with:"] : [],
    ...keyless?.binding ? [`          binding: ${JSON.stringify(keyless.binding)}`] : [],
    ...inDir(sub, "          "),
    ""
  ].join(`
`);
}
function ciMode(text) {
  const code = text.split(`
`).filter((line) => !line.trim().startsWith("#")).join(`
`);
  return {
    idToken: /^\s*id-token:\s*write\b/m.test(code),
    binding: /^\s*binding:\s*\S/m.test(code) || /TESNA_BINDING|X-Tesna-Binding/i.test(code),
    key: /^\s*token:\s*\S/m.test(code) || /TESNA_TOKEN/.test(code)
  };
}
var KEY = /^(["']?)([\w.-]+)\1\s*:(?=\s|$)/;
var USES = /^(\s*(?:- +)?)uses:\s*(?:"tesna-dev\/cli@[^"\s]*"|'tesna-dev\/cli@[^'\s]*'|tesna-dev\/cli@[^\s#"']*)\s*(?:#.*)?$/;
var TESNA_USES = /^\s*(?:- +)?uses:\s*["']?tesna-dev\/cli@/;
var BLOCK_HEADER = /^(\s*(?:- +)*)(?:["']?[\w.-]+["']?\s*:\s+)?[|>][+-]?\d?[+-]?\s*(?:#.*)?$/;
var BINDING_ENTRY = /^(\s*)((?:"binding"|'binding'|binding)\s*:)(\s*)(.*)$/;
var QUOTED = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/;
var indentOf = (line) => line.search(/\S/);
var pad = (n) => " ".repeat(n);
var noCr = (line) => line.replace(/\r$/, "");
function liveLines(lines) {
  let limit = -1;
  return lines.map((line) => {
    const blank = line.trim() === "";
    const inside = limit >= 0 && (blank || indentOf(line) > limit);
    if (!inside)
      limit = -1;
    const live = !inside && !blank && !line.trim().startsWith("#");
    const header = live ? BLOCK_HEADER.exec(line) : null;
    if (header)
      limit = header[1].length;
    return live;
  });
}
function tesnaSteps(lines) {
  const live = liveLines(lines);
  const steps = [];
  for (let i = 0;i < lines.length; i++) {
    if (!live[i] || !TESNA_USES.test(lines[i]))
      continue;
    const head = USES.exec(lines[i]);
    if (!head)
      return;
    const col = head[1].length;
    let start = /- +$/.test(head[1]) ? i : -1;
    for (let j = i - 1;j >= 0 && start < 0; j--) {
      if (!live[j])
        continue;
      const dash = /^(\s*- +)/.exec(lines[j]);
      if (dash && dash[1].length === col)
        start = j;
      else if (indentOf(lines[j]) < col)
        return;
    }
    if (start < 0)
      return;
    let end = lines.length;
    for (let k = i + 1;k < lines.length; k++) {
      if (live[k] && indentOf(lines[k]) < col) {
        end = k;
        break;
      }
    }
    const entries = [];
    for (let l = start;l < end; l++) {
      if (!live[l] || l !== start && indentOf(lines[l]) > col)
        continue;
      const content = lines[l].slice(col);
      const key = KEY.exec(content);
      if (!key)
        return;
      entries.push({ at: l, key: key[2], rest: content.slice(key[0].length).trim() });
    }
    if (entries.filter((e) => e.key === "uses").length !== 1)
      return;
    const next = live.findIndex((on, k) => k > i && on);
    if (next >= 0 && next < end && indentOf(lines[next]) > col)
      return;
    const step = { uses: i, col, indent: col + 2, bindings: [] };
    const withs = entries.filter((e) => e.key === "with");
    if (withs.length > 1)
      return;
    if (withs.length) {
      const [w] = withs;
      if (w.rest !== "" && !w.rest.startsWith("#"))
        return;
      step.withAt = w.at;
      let child = -1;
      let last = "";
      for (let l = w.at + 1;l < end; l++) {
        if (!live[l])
          continue;
        const at = indentOf(lines[l]);
        if (at <= col)
          break;
        if (child < 0) {
          child = at;
          step.indent = at;
        }
        if (at < child)
          return;
        if (at > child) {
          if (last === "binding")
            return;
          continue;
        }
        const key = KEY.exec(lines[l].slice(child));
        if (!key)
          return;
        last = key[2];
        if (last === "binding")
          step.bindings.push(l);
      }
    }
    steps.push(step);
  }
  return steps;
}
function rewrite(line, value) {
  const m = BINDING_ENTRY.exec(line);
  if (!m)
    return;
  const [, lead, key, gap, rest] = m;
  const quoted = QUOTED.exec(rest);
  let current;
  let tail;
  if (quoted) {
    current = quoted[0];
    tail = rest.slice(current.length);
  } else if (rest === "" || rest.startsWith("#")) {
    current = "";
    tail = rest;
  } else if (/^[|>[{&*!%@`"']/.test(rest)) {
    return;
  } else {
    const plain = /^(.*?)(\s+#.*)?$/.exec(rest);
    current = plain[1];
    tail = plain[2] ?? "";
    if (/:(\s|$)/.test(current))
      return;
  }
  if (!/^\s*(?:#.*)?$/.test(tail) || /\$\{\{|^["']?\$/.test(current))
    return;
  return current === "" ? `${lead}${key}${gap || " "}${value}${tail ? ` ${tail}` : ""}` : `${lead}${key}${gap}${value}${tail}`;
}
var commentOf = (line) => /\s#.*$/.exec(line)?.[0] ?? "";
function sound(before, after, value) {
  const was = tesnaSteps(before.map(noCr));
  const now = tesnaSteps(after.map(noCr));
  if (!was || !now || was.length !== now.length)
    return false;
  const holds = now.every((s) => {
    if (s.bindings.length !== 1)
      return false;
    const m = BINDING_ENTRY.exec(noCr(after[s.bindings[0]]));
    return Boolean(m) && m[4].startsWith(value) && /^\s*(?:#.*)?$/.test(m[4].slice(value.length));
  });
  if (!holds)
    return false;
  let i = 0;
  for (const line of after) {
    const old = before[i];
    if (line === old)
      i++;
    else if (old !== undefined && BINDING_ENTRY.test(noCr(old)) && BINDING_ENTRY.test(noCr(line)) && BINDING_ENTRY.exec(noCr(old))[2] === BINDING_ENTRY.exec(noCr(line))[2] && commentOf(old) === commentOf(line))
      i++;
    else if (!/^\s*(?:with:|binding: ".*")\r?$/.test(line))
      return false;
  }
  return i === before.length;
}
function carriesBinding(text) {
  const lines = text.split(`
`).map(noCr);
  return (tesnaSteps(lines) ?? []).some((s) => s.bindings.some((at) => /^\s*["']?binding["']?\s*:\s*[^\s#]/.test(lines[at])));
}
function withBinding(text, binding) {
  const value = JSON.stringify(binding);
  const raw = text.split(`
`);
  const lines = raw.map(noCr);
  const steps = tesnaSteps(lines);
  if (!steps?.length)
    return;
  const out = [...raw];
  const eol = text.includes(`\r
`) ? "\r" : "";
  for (const s of [...steps].reverse()) {
    if (s.bindings.length > 1)
      return;
    if (s.bindings.length) {
      const at = s.bindings[0];
      const line = rewrite(lines[at], value);
      if (line === undefined)
        return;
      out[at] = line + (raw[at].endsWith("\r") ? "\r" : "");
      continue;
    }
    const anchor = s.withAt ?? s.uses;
    const added = s.withAt === undefined ? [`${pad(s.col)}with:`, `${pad(s.col + 2)}binding: ${value}`] : [`${pad(s.indent)}binding: ${value}`];
    const end = raw[anchor].endsWith("\r") ? "\r" : eol;
    if (anchor === raw.length - 1 && end)
      return;
    out.splice(anchor + 1, 0, ...added.map((line) => line + end));
  }
  return sound(raw, out, value) ? out.join(`
`) : undefined;
}

// src/demo.ts
import { mkdir as mkdir3, writeFile as writeFile3 } from "node:fs/promises";
import { join as join5 } from "node:path";
var DEMO_STORY = "DEMO-1";
var DEMO_VERDICTS = "proven,guard,proves_nothing";
var BEFORE = `export function price(cents, code) {
  return cents;
}
`;
var AFTER = `export function price(cents, code) {
  return code === "SAVE10" ? Math.round(cents * 0.9) : cents;
}
`;
var TESTS = `import assert from "node:assert/strict";
import test from "node:test";
import { price } from "./price.mjs";

test("demo-1.save10 takes 10% off", () => {
  assert.equal(price(2000, "SAVE10"), 1800);
});

test("demo-1.no-code keeps the price", () => {
  assert.equal(price(2000), 2000);
});

test("demo-1.never-negative is never below zero", () => {
  assert.ok(price(0, "SAVE10") >= 0);
});
`;
var CASES = [
  { story: DEMO_STORY, story_title: "Discount codes", title: "SAVE10 takes 10% off the price", test_key: "demo-1.save10" },
  { story: DEMO_STORY, story_title: "Discount codes", title: "A price with no code stays the same", test_key: "demo-1.no-code", guard: true },
  { story: DEMO_STORY, story_title: "Discount codes", title: "A price is never negative", test_key: "demo-1.never-negative" }
];
async function createDemo(dir2) {
  await mkdir3(dir2, { recursive: true });
  const commit = async (message) => {
    await git(["add", "-A"], dir2);
    await git(["-c", "user.name=Tesna", "-c", "user.email=demo@tesna.dev", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message], dir2);
  };
  await git(["init", "-q"], dir2);
  await writeFile3(join5(dir2, "price.mjs"), BEFORE);
  await commit("Add price");
  const base = await git(["rev-parse", "HEAD"], dir2);
  await writeFile3(join5(dir2, "price.mjs"), AFTER);
  await writeFile3(join5(dir2, "price.test.mjs"), TESTS);
  await commit("SAVE10 takes 10% off");
  return { base, test: detectRunner({ scripts: { test: "node --test" } }).test, cases: CASES };
}

// src/doctor.ts
import { execFile as execFile2 } from "node:child_process";
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { dirname as dirname3, join as join6, relative } from "node:path";
import { promisify as promisify2 } from "node:util";
var exec2 = promisify2(execFile2);
var CLI2 = "npx @tesna-dev/cli";
async function secretIsSet(root) {
  try {
    if (!/github\.com/.test(await git(["remote", "get-url", "origin"], root)))
      return;
    const { stdout } = await exec2("gh", ["secret", "list", "--json", "name", "-q", ".[].name"], { cwd: root, timeout: 1e4 });
    return stdout.split(`
`).includes("TESNA_TOKEN");
  } catch {
    return;
  }
}
function keyFix(workspace) {
  const link = ciKeyLink(workspace);
  return link ? `If it isn't an organization or environment secret either:
    Create the CI key: ${link}
    ${STORE_SECRET}` : "If it isn't an organization or environment secret either: create a CI key in Tesna (Settings > API keys), then gh secret set TESNA_TOKEN";
}
async function checks() {
  const out = [];
  let ci;
  const add = (level, text, fix) => out.push({ level, text, fix });
  const node = process.versions.node;
  if (Number(node.split(".")[0]) < 20)
    add("fail", `Node ${node} is older than 20. Tesna needs Node 20 or newer`, "Install Node 20 or newer");
  let projects;
  let workspace;
  try {
    ({ projects, workspace } = await listProjects(true));
    add("ok", `Signed in to Tesna (${projects.length} project${projects.length === 1 ? "" : "s"})`);
  } catch (e) {
    add("fail", e instanceof CliError && e.code === EXIT.unreachable ? e.message : "Not signed in to Tesna", `${CLI2} login`);
  }
  const { config, dir: dir2, sub } = await findConfig();
  const root = gitRoot();
  const code = (text) => text.split(`
`).filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line)).join(`
`);
  const installed = (name) => [dir2, ...root ? [root] : []].some((d) => {
    if (existsSync3(join6(d, "node_modules", name)))
      return true;
    try {
      const pkg = JSON.parse(readFileSync3(join6(d, "package.json"), "utf8"));
      return name in { ...pkg.dependencies, ...pkg.devDependencies };
    } catch {
      return false;
    }
  });
  if (!config.project)
    add("fail", "No tesna.yaml with a project here", `${CLI2} init`);
  else if (projects && !projects.some((p) => p.key.toLowerCase() === config.project.toLowerCase())) {
    add("fail", `tesna.yaml names project ${config.project}, which this workspace doesn't have`, `Projects: ${projects.map((p) => p.key).join(", ") || "none"}. Fix the project line, or sign in to the other workspace.`);
  } else
    add("ok", `tesna.yaml: project ${config.project}`);
  const test = config.test ?? "";
  const runner = frameworkOf(test);
  if (!test)
    add("fail", "tesna.yaml has no test command, so check and prove can't run", `${CLI2} init detects it, or add a test line with {files} and {junit}`);
  else {
    add("ok", `Test command: ${runner ?? "your own command"}`);
    if (!test.includes("{files}"))
      add("warn", "The test command has no {files}, so every run runs every test", "Add {files} where the test files go");
    if (runner === "Jest" && !installed("jest-junit"))
      add("fail", "Jest needs jest-junit to write its report", "npm install -D jest-junit");
    if (runner === "e2e") {
      const report = e2eReport(dir2);
      const e2eDir = report ? dirname3(dirname3(report)) : undefined;
      const configText = e2eDir ? (await Promise.all(["ts", "mts", "js", "mjs"].map((ext) => readText(join6(e2eDir, `e2e.config.${ext}`))))).find((t) => t !== null) : undefined;
      if (!configText)
        add("warn", "No e2e.config found from here", "Run npx e2e init, or run tesna from the folder that has it");
      else if (!/\bcommand\s*:/.test(code(configText)))
        add("warn", "e2e doesn't start your app (no app.command in e2e.config)", "prove runs the tests in two checkouts. Add app.command so each one starts its own app");
      const ignored = e2eDir ? await git(["check-ignore", "-q", ".e2e/junit.xml"], e2eDir).then(() => true, () => false) : true;
      if (!ignored)
        add("warn", "git doesn't ignore .e2e/, so check leaves files that stop prove", "Add .e2e/ to .gitignore");
    }
    if (runner === "Playwright") {
      const configText = (await Promise.all(["ts", "mts", "js", "mjs", "cjs"].map((ext) => readText(join6(dir2, `playwright.config.${ext}`))))).find((t) => t !== null);
      if (configText && !/\bwebServer\s*:/.test(code(configText)))
        add("warn", "Playwright doesn't start your app (no webServer in playwright.config)", "prove runs the tests in two checkouts. Add webServer so each one starts its own app");
    }
  }
  if (!root)
    add("fail", "Not inside a git repository", "prove compares two commits: run git init and commit your work");
  else {
    const base = await baseRef().catch(() => {
      return;
    });
    if (base)
      add("ok", `git: base branch ${base}`);
    else
      add("warn", "No base branch found (origin/main, origin/master, main, master)", "Pass --base <ref> to check and prove");
    const workflow2 = tesnaWorkflow(root, sub);
    if (!workflow2)
      add("warn", "No GitHub Actions workflow runs tesna prove yet", `${CLI2} init --ci${dir2 === process.cwd() ? "" : `, from ${relative(process.cwd(), dir2) || "."}`}`);
    else {
      add("ok", `CI: ${workflow2} runs tesna prove`);
      const mode = ciMode(await readText(join6(root, workflow2)) ?? "");
      ci = { workflow: workflow2, mode: mode.key ? "key" : mode.idToken ? "keyless" : "none" };
      if (mode.key) {
        add("ok", mode.idToken ? "CI uses a CI key (the TESNA_TOKEN secret), which wins over the GitHub identity token the job could also send" : "CI uses a CI key (the TESNA_TOKEN secret)");
        const secret = await secretIsSet(root);
        if (secret === false)
          add("warn", "No TESNA_TOKEN among the repository's secrets", keyFix(workspace));
        else if (secret)
          add("ok", "CI: the TESNA_TOKEN secret is set");
      } else if (mode.idToken) {
        add("ok", "CI is keyless: GitHub vouches for each run, so there is no CI key and no secret");
        if (!mode.binding)
          add("ok", "The workflow has no binding code, which is right once Tesna has bound the repository on its first run", `If a run is refused as not trusted, run ${CLI2} init --ci again: it asks Tesna and puts a new binding code in this file`);
      } else {
        add("warn", mode.binding ? "The workflow has a binding code but its job lacks `permissions: id-token: write`, so GitHub gives the run no identity token" : "The workflow sends no TESNA_TOKEN and its job lacks `permissions: id-token: write`, so its upload has no credentials", `Add id-token: write to the job's permissions${mode.binding ? "" : `, or give the Tesna step token: \${{ secrets.TESNA_TOKEN }}. To trust the repository: ${CLI2} init --ci`}`);
      }
    }
  }
  const agents = await readText(join6(dir2, "AGENTS.md")) ?? "";
  if (/^## Tesna\s*$/m.test(agents))
    add("ok", "AGENTS.md tells your agent about Tesna");
  else
    add("warn", "AGENTS.md has no Tesna section, so your agent doesn't know to use it", `${CLI2} init`);
  const settings = root && existsSync3(join6(root, ".claude", "settings.json")) ? await readText(join6(root, ".claude", "settings.json")) ?? "" : "";
  const forms = stopHooks(settings);
  const form = (f) => forms.filter((h) => h.form === f);
  if (form("old").length)
    add("warn", "The Claude Code Stop hook is the old command, which can wait over a minute and print an npm error when npm can't be reached", `${CLI2} init --hooks replaces it`);
  if (form("pinned").length)
    add("warn", "The Claude Code Stop hook names one CLI version, and does nothing when npm's cached package list does not have it", `${CLI2} init --hooks replaces it`);
  if (form("custom").length)
    add("warn", "The Claude Code Stop hook is written by hand in an older form, which can wait on npm", `Replace its command with: ${STOP_HOOK}`);
  if ((form("current").length || form("kept").length) && !form("old").length && !form("pinned").length && !form("custom").length)
    add("ok", "Claude Code Stop hook is installed");
  return { out, ci };
}
async function doctor(json) {
  const { out: all, ci } = await checks();
  const ok = all.every((c) => c.level !== "fail");
  if (json)
    console.log(JSON.stringify({ ok, ci, checks: all }, null, 2));
  else {
    const glyph = { ok: "✓", warn: "!", fail: "✗" };
    for (const c of all) {
      console.log(`${glyph[c.level]} ${c.text}`);
      if (c.fix)
        console.log(`    ${c.fix}`);
    }
    const count = (level) => all.filter((c) => c.level === level).length;
    console.log(`
${ok ? count("warn") ? `Ready, with ${count("warn")} thing${count("warn") === 1 ? "" : "s"} worth a look.` : "Everything is set up." : `${count("fail")} problem${count("fail") === 1 ? "" : "s"} to fix.`}`);
  }
  return ok ? EXIT.ok : EXIT.failed;
}

// src/github.ts
import { readFileSync as readFileSync4 } from "node:fs";

// src/html-report.ts
var esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
function artifactIdentifier(sub = "") {
  const clean = sub.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean ? `tesna-prove-${clean}`.slice(0, 64).replace(/[._-]+$/, "") : "tesna-prove";
}
function artifactTitle(r, sub = "") {
  const t = tally(r.verdicts);
  const scope = r.stories.length ? r.stories.slice(0, 3).join(", ") + (r.stories.length > 3 ? ` +${r.stories.length - 3}` : "") : "Proof report";
  const prefix = sub ? `Tesna prove (${sub})` : "Tesna prove";
  const ratio = t.total ? `${t.proven}/${t.total} proven` : t.guard || "no agreed checks";
  return `${prefix} · ${scope} (${ratio})`.slice(0, 140);
}
function overallProof(verdicts) {
  if (!verdicts.length)
    return "not_run";
  if (verdicts.some((v) => v.verdict === "fails"))
    return "fails";
  if (verdicts.some((v) => v.verdict === "flaky"))
    return "flaky";
  if (verdicts.some((v) => v.verdict === "proves_nothing"))
    return "proves_nothing";
  if (verdicts.some((v) => v.verdict === "no_baseline"))
    return "no_baseline";
  if (verdicts.some((v) => v.verdict === "not_run" || v.verdict === "not_automated"))
    return "not_run";
  if (tally(verdicts).unagreed.length)
    return;
  if (verdicts.some((v) => v.verdict === "proven"))
    return "proven";
  return "guard";
}
function category(v) {
  if (v.verdict === "proven")
    return "proven";
  if (v.verdict === "guard")
    return "guard";
  return "problem";
}
function outcomeChip(o) {
  if (!o || o === "missing")
    return `<span class="chip muted">not run</span>`;
  if (o === "passed")
    return `<span class="chip pass">passed</span>`;
  if (o === "failed" || o === "errored")
    return `<span class="chip fail">${esc(o)}</span>`;
  return `<span class="chip muted">${esc(o)}</span>`;
}
function verdictChip(v) {
  if (v.verdict === "proven")
    return `<span class="chip pass">proven</span>`;
  if (v.verdict === "guard")
    return `<span class="chip pass">guard</span>`;
  if (v.verdict === "fails")
    return `<span class="chip fail">fails</span>`;
  if (v.verdict === "proves_nothing" || v.verdict === "no_baseline" || v.verdict === "flaky")
    return `<span class="chip warn">${esc(v.verdict.replaceAll("_", " "))}</span>`;
  return `<span class="chip muted">${esc(v.verdict.replaceAll("_", " "))}</span>`;
}
function renderHtmlReport(r, options = {}) {
  const t = tally(r.verdicts);
  const overall = overallProof(r.verdicts);
  const ok = r.ok ?? passes(r.verdicts);
  const state = ok ? "Proven" : overall?.replaceAll("_", " ") ?? "not agreed yet";
  const sub = options.sub ?? "";
  const envName = options.env ?? "Web";
  const headShort = r.commit.slice(0, 7);
  const baseShort = r.base ? r.base.slice(0, 7) : "";
  const counts = {
    all: r.verdicts.length,
    proven: r.verdicts.filter((v) => v.verdict === "proven").length,
    guard: r.verdicts.filter((v) => v.verdict === "guard").length,
    problem: r.verdicts.filter((v) => !isOk(v)).length
  };
  const rows = r.verdicts.map((v) => {
    const cat = category(v);
    const msg = v.message ? `<details class="log"><summary>Failure details</summary><pre>${esc(v.message.slice(0, 4000))}</pre></details>` : "";
    const key = v.test_key ? `<span class="key">${esc(v.test_key)}</span>` : "";
    const assumed = v.assumed ? ` <span class="chip warn">assumed</span>` : "";
    return `<tr data-cat="${cat}">
        <td>
          <div class="case-title">${esc(v.title)}${assumed}</div>
          <div class="case-sub"><span class="story">${esc(v.story)}</span>${key}</div>
          ${msg}
        </td>
        <td>${outcomeChip(v.before)}</td>
        <td>${outcomeChip(v.after)}</td>
        <td>${verdictChip(v)}<div class="verdict-note">${esc(labelOf(v))}</div></td>
      </tr>`;
  }).join(`
`);
  const flagsHtml = r.flags?.length ? `<section class="panel flags">
        <h2>Changed tests worth a look (${r.flags.length})</h2>
        <ul>${r.flags.map((f) => `<li><code>${esc(f.file)}</code> — <strong>${esc(f.kind)}</strong>: ${esc(f.detail)}</li>`).join("")}</ul>
      </section>` : "";
  const assumedHtml = t.assumed ? `<p class="notice">${esc(assumedNote(t))}</p>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(artifactTitle(r, sub))}</title>
<style>
:root{color-scheme:dark light;--bg:#090b0e;--panel:#12161d;--surface:#0e1218;--line:#1f2631;--ink:#edf1f7;--soft:#b8c1d1;--muted:#7d8799;--pass:#22d392;--pass-bg:rgba(34,211,146,.14);--fail:#f25c66;--fail-bg:rgba(242,92,102,.14);--warn:#f5a524;--warn-bg:rgba(245,165,36,.14)}
@media (prefers-color-scheme:light){:root{--bg:#f8f9fa;--panel:#ffffff;--surface:#f3f4f6;--line:#e5e7eb;--ink:#111827;--soft:#374151;--muted:#6b7280;--pass:#059669;--pass-bg:#ecfdf5;--fail:#dc2626;--fail-bg:#fef2f2;--warn:#b45309;--warn-bg:#fffbeb}}
*{box-sizing:border-box;margin:0}
body{font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--ink);padding:24px;line-height:1.45}
.wrap{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 20px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.h-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h1{font-size:18px;font-weight:700;letter-spacing:-.02em}
.meta{margin-top:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:8px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.kpi{padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.kpi-l{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.kpi-v{margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:22px;font-weight:700}
.filters{display:flex;flex-wrap:wrap;gap:6px}
.fbtn{position:relative;font:inherit;font-size:12px;font-weight:600;padding:6px 11px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--soft);cursor:pointer}
.fbtn input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.fbtn:has(:checked){border-color:var(--pass);color:var(--ink);background:var(--pass-bg)}
.fbtn:has(:focus-visible){outline:2px solid var(--pass);outline-offset:2px}
.wrap:has([value="proven"]:checked) tr[data-cat]:not([data-cat="proven"]),.wrap:has([value="guard"]:checked) tr[data-cat]:not([data-cat="guard"]),.wrap:has([value="problem"]:checked) tr[data-cat]:not([data-cat="problem"]){display:none}
.panel{border:1px solid var(--line);border-radius:12px;background:var(--panel);overflow:hidden}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;padding:10px 14px;background:var(--surface);border-bottom:1px solid var(--line);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
td{padding:12px 14px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:none}
.case-title{font-weight:600;color:var(--ink)}
.case-sub{margin-top:3px;display:flex;flex-wrap:wrap;gap:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--muted)}
.story{color:var(--soft);font-weight:600}
.verdict-note{margin-top:4px;font-size:11px;color:var(--muted)}
.chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:600;white-space:nowrap}
.chip.pass{background:var(--pass-bg);color:var(--pass)}
.chip.fail{background:var(--fail-bg);color:var(--fail)}
.chip.warn{background:var(--warn-bg);color:var(--warn)}
.chip.muted{background:var(--surface);color:var(--muted)}
.log{margin-top:8px}
.log summary{font-size:12px;color:var(--fail);cursor:pointer;font-weight:500}
.log pre{margin-top:6px;padding:10px 12px;border-radius:8px;background:var(--surface);border:1px solid var(--line);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--soft);overflow-x:auto;white-space:pre-wrap}
.flags{padding:14px 18px}
.flags h2{font-size:13px;font-weight:700;color:var(--warn);margin-bottom:8px}
.flags ul{padding-left:18px;font-size:12px;color:var(--soft);display:flex;flex-direction:column;gap:4px}
.notice{padding:11px 14px;border-radius:10px;border:1px solid var(--line);background:var(--warn-bg);color:var(--warn);font-size:12px}
.foot{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--muted)}
</style>
</head>
<body>
<div class="wrap">
  <header class="head">
    <div>
      <div class="h-row">
        <h1>Tesna prove${sub ? ` · ${esc(sub)}` : ""}${r.stories.length ? ` · ${esc(r.stories.join(", "))}` : ""}</h1>
        <span class="chip ${ok ? "pass" : overall === "fails" ? "fail" : "warn"}">${esc(state)}</span>
      </div>
      <div class="meta">
        <span>${baseShort ? `Base ${esc(baseShort)} → ` : ""}PR ${esc(headShort)}</span>
        <span>·</span>
        <span>${esc(envName)}</span>
        <span>·</span>
        <span>${t.total || !t.assumed ? `${t.proven} of ${t.total} agreed tests proven` : "No agreed tests to prove yet"}${t.guard ? ` · ${esc(t.guard)}` : ""}</span>
      </div>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="kpi-l">Proven</div><div class="kpi-v" style="color:var(--pass)">${counts.proven}</div></div>
    <div class="kpi"><div class="kpi-l">Guards</div><div class="kpi-v">${counts.guard}</div></div>
    <div class="kpi"><div class="kpi-l">Problems</div><div class="kpi-v" style="color:${counts.problem ? "var(--fail)" : "var(--ink)"}">${counts.problem}</div></div>
    <div class="kpi"><div class="kpi-l">Commit</div><div class="kpi-v">${esc(headShort)}</div></div>
  </section>

  ${assumedHtml}

  <div class="filters" role="radiogroup" aria-label="Filter verdicts">
    <label class="fbtn"><input type="radio" name="verdict" value="all" checked>All (${counts.all})</label>
    <label class="fbtn"><input type="radio" name="verdict" value="proven">Proven (${counts.proven})</label>
    <label class="fbtn"><input type="radio" name="verdict" value="guard">Guards (${counts.guard})</label>
    <label class="fbtn"><input type="radio" name="verdict" value="problem">Problems (${counts.problem})</label>
  </div>

  <div class="panel">
    <table>
      <thead>
        <tr><th>Test case</th><th style="width:105px">Before</th><th style="width:105px">After</th><th style="width:220px">Verdict</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>

  ${flagsHtml}

  <footer class="foot">
    <span>${esc(artifactIdentifier(sub))} · commit ${esc(r.commit)}</span>
    <span>Self-contained verification artifact · tesna.dev</span>
  </footer>
</div>
</body>
</html>`;
}

// src/github.ts
var marker = (sub = "") => `<!-- tesna-prove${sub && ` ${sub}`} -->`;
var clip = (text) => text.length > 140 ? `${text.slice(0, 139)}…` : text;
function statusDescription(r) {
  const t = tally(r.verdicts);
  const head = t.total || !t.assumed ? `${t.proven} of ${t.total} agreed tests proven${t.total && passes(r.verdicts) ? ": failed before, pass after" : ""}` : t.agreed ? "No agreed tests to prove yet" : "No agreed tests yet";
  const agree = !t.problems.length && t.unagreed.length && `agree ${t.unagreed.join(", ")} in Tesna, then run this again`;
  return clip(`${head}${[t.assumed && `${t.assumed} assumed, not agreed yet`, agree, ...t.problems.map((p) => p.text), t.guard].filter(Boolean).map((s) => ` · ${s}`).join("")}`);
}
var commentBody = (r, sub = "") => `${marker(sub)}
${summaryMarkdown(r)}
<sub>Checked by [Tesna](https://tesna.dev).</sub>
`;
async function api(env, method, path, body, extraHeaders = {}) {
  const res = await fetch(`${(env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "")}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.TESNA_GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      ...extraHeaders
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) {
    const message = (await res.json().catch(() => ({}))).message;
    throw Object.assign(new Error(`${method} ${path} answered ${res.status}${message ? `: ${message}` : ""}`), { status: res.status });
  }
  return res.json().catch(() => ({}));
}
async function attempt(what, permission, fn) {
  try {
    await fn();
  } catch (e) {
    const status = e.status;
    const hint = status === 403 || status === 404 ? ` Give the job \`${permission}: write\` (pull requests from forks only get a read-only token).` : "";
    process.stderr.write(`tesna: couldn't ${what}: ${e instanceof Error ? e.message : e}.${hint}
`);
  }
}
function pullRequestNumber(env) {
  try {
    const n = JSON.parse(readFileSync4(env.GITHUB_EVENT_PATH ?? "", "utf8")).pull_request?.number;
    return Number.isInteger(n) ? n : undefined;
  } catch {
    return;
  }
}
async function setStatus(env, sub, commit, state, description) {
  const repo = env.GITHUB_REPOSITORY;
  if (!env.TESNA_GITHUB_TOKEN || !repo || env.TESNA_STATUS === "false")
    return;
  const run = env.GITHUB_RUN_ID && `${env.GITHUB_SERVER_URL || "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  await attempt("set the commit status", "statuses", () => api(env, "POST", `/repos/${repo}/statuses/${commit}`, {
    state,
    context: sub ? `Tesna prove (${sub})` : "Tesna prove",
    description,
    ...run && { target_url: run }
  }));
}
async function publishStopped(reason, env = process.env, sub = "") {
  const commit = prHeadSha(env);
  if (!commit)
    return;
  const own = env.TESNA_URL?.replace(/\/+$/, "");
  const [line] = (own ? reason.replaceAll(own, "[address]") : reason).split(`
`);
  const shown = line.startsWith("Command failed: ") ? "A git command failed, so there is no result. The job log shows it." : line;
  await setStatus(env, sub, commit, "error", clip(shown.replace(/\w+:\/\/\S*[^\s.,;:)'"`]/g, "[address]")));
}
async function publish(r, env = process.env, sub = "") {
  const repo = env.GITHUB_REPOSITORY;
  const number = pullRequestNumber(env);
  if (!env.TESNA_GITHUB_TOKEN || !repo || !number)
    return;
  await setStatus(env, sub, r.commit, r.ok ? "success" : "failure", statusDescription(r));
  if (env.TESNA_COMMENT !== "false") {
    await attempt("write the pull request comment", "pull-requests", async () => {
      const base = `/repos/${repo}/issues`;
      for (let page = 1;; page++) {
        const comments = await api(env, "GET", `${base}/${number}/comments?per_page=100&page=${page}`);
        const mine = comments.find((c) => c.body?.includes(marker(sub)));
        if (mine)
          return api(env, "PATCH", `${base}/comments/${mine.id}`, { body: commentBody(r, sub) });
        if (comments.length < 100)
          return api(env, "POST", `${base}/${number}/comments`, { body: commentBody(r, sub) });
      }
    });
  }
  if (env.TESNA_ARTIFACT !== "false") {
    const identifier = artifactIdentifier(sub);
    await attempt("publish the pull request artifact", "pull-requests", () => api(env, "PUT", `/repos/${repo}/pulls/${number}/artifacts/${encodeURIComponent(identifier)}`, {
      type: "embedded_html",
      body: renderHtmlReport(r, { sub, env: env.TESNA_ENV || "Web" }),
      commit_oid: r.commit
    }, { "X-GitHub-Api-Version": "2026-03-10" }));
  }
}

// src/keyless.ts
import { execFileSync } from "node:child_process";
import { mkdir as mkdir4, readFile as readFile3, rm as rm3, writeFile as writeFile4 } from "node:fs/promises";
import { dirname as dirname4, join as join7, resolve } from "node:path";
var BINDING_HEADER = "X-Tesna-Binding";
var INIT_CI = "npx @tesna-dev/cli init --ci";
var WAIT_SECONDS = 600;
var BINDING_SHAPE = /^[\w-]{20,200}$/;
var REPOSITORY_SHAPE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
var oidcAvailable = (env = process.env) => Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
async function githubToken(tesnaUrl, env = process.env) {
  const hint = "Check that the job has `permissions: id-token: write`.";
  let res;
  try {
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    url.searchParams.set("audience", new URL(tesnaUrl).origin);
    res = await fetch(url, { headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new CliError(`Can't reach GitHub to get this job's identity token. Run the job again. ${hint}`, EXIT.unreachable);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.value !== "string" || !body.value) {
    throw new CliError(`GitHub didn't give this job an identity token (it answered ${res.status}). ${hint}`, EXIT.failed);
  }
  return body.value;
}
function errorText(body) {
  const e = body.error;
  const text = typeof e === "string" ? e : e && typeof e === "object" && typeof e.message === "string" ? e.message : "";
  return text.trim().replace(/[.\s]+$/, "");
}
var LOCAL_HOST = /^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/;
function refuseInsecure(url) {
  const { protocol, hostname, origin } = new URL(url);
  if (protocol === "http:" && !LOCAL_HOST.test(hostname)) {
    throw new CliError(`Keyless CI won't send GitHub's identity token or a binding code over plain http to ${origin}. Set TESNA_URL to its https address.`, EXIT.usage);
  }
}
async function fetchSameOrigin(url, init) {
  const origin = new URL(url).origin;
  let target = url;
  let current = init;
  for (let hops = 0;hops < 5; hops++) {
    const res = await fetch(target, { ...current, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location)
      return res;
    const next = new URL(location, target);
    if (next.origin !== origin) {
      throw new CliError(`Tesna answered with a redirect to another address (${next.origin}). The CLI doesn't send a GitHub identity token, a binding code or a request code to another address, so it stopped. Check that TESNA_URL is the address Tesna itself serves.`, EXIT.failed);
    }
    target = next.href;
    if (res.status === 303 || (res.status === 301 || res.status === 302) && current.method === "POST")
      current = { ...current, method: "GET", body: undefined };
  }
  throw new CliError("Tesna redirected the request too many times. Check that TESNA_URL is the address Tesna itself serves.", EXIT.failed);
}
function refusalError(status, body, env = process.env) {
  const repository = env.GITHUB_REPOSITORY || "This repository";
  const event = env.GITHUB_EVENT_NAME || "this kind of";
  const asked = env.GITHUB_REPOSITORY ? ` --repository ${env.GITHUB_REPOSITORY}` : "";
  const known = {
    invalid_token: [`Tesna didn't accept this job's GitHub identity token. Check that the job has \`permissions: id-token: write\` and that TESNA_URL is the Tesna address you ran \`tesna init --ci\` against.`, EXIT.usage],
    repository_not_trusted: [`${repository} isn't trusted by a Tesna project, or the binding code in the workflow is missing, wrong, expired (a code works for one day) or already used. Run \`${INIT_CI}\` in the repository: it asks Tesna again, you approve the link, and it updates the binding code in the workflow, which you commit. If Tesna answers that the repository is already trusted, a workspace owner or admin revokes its entry in Settings > API keys first (for example after the repository was deleted and re-created), then run it again.`, EXIT.failed],
    name_mismatch: [`${repository} isn't the name that was approved, so Tesna cancelled that approval. Run \`${INIT_CI}${asked}\` with the name GitHub shows now, approve the link, and commit the workflow it updates.`, EXIT.failed],
    repository_changed: [`${repository} changed owner since Tesna trusted it, so Tesna no longer trusts it. A workspace owner or admin revokes the old entry in Settings > API keys, then run \`${INIT_CI}\` again.`, EXIT.failed],
    event_not_allowed: [`Tesna doesn't take results from ${event} runs. Run tesna prove on pull_request, push or workflow_dispatch.`, EXIT.failed],
    commit_mismatch: [`Tesna only takes results from this run for the commit the run is for. Run tesna prove on the commit the workflow checked out, before anything moves it to another one.`, EXIT.failed],
    keyless_ci_disabled: [`This Tesna doesn't accept GitHub identity tokens. Create a CI key in Tesna (Settings > API keys) and store it as the TESNA_TOKEN secret, or ask whoever runs Tesna to turn keyless CI on.`, EXIT.failed],
    too_many_failures: [`Tesna has refused too many tokens from here lately. Wait ten minutes, then run the job again.`, EXIT.failed],
    key_set_unavailable: [`Tesna couldn't fetch GitHub's signing keys just now. Run the job again in a minute.`, EXIT.unreachable]
  };
  const entry = typeof body.code === "string" && Object.hasOwn(known, body.code) ? known[body.code] : undefined;
  if (entry)
    return new CliError(entry[0], entry[1]);
  const detail = errorText(body);
  if (status === 401)
    return new CliError(`Tesna refused this job's GitHub identity token${detail ? `: ${detail}` : ""}. Check that the job has \`permissions: id-token: write\`.`, EXIT.usage);
  return;
}
function repositoryFromRemote(remote) {
  const match = remote.trim().match(/^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?|[^@/\s]+@)github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/*$/i);
  const name = match ? `${match[1]}/${match[2]}` : undefined;
  return name && REPOSITORY_SHAPE.test(name) ? name : undefined;
}
var repositoryOk = (value) => REPOSITORY_SHAPE.test(value.trim());
var gitPath = () => {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? join7(resolve(out), "tesna-trust.json") : undefined;
  } catch {
    return;
  }
};
async function readPending(url, repository, project) {
  const path = gitPath();
  if (!path)
    return;
  try {
    const saved = JSON.parse(await readFile3(path, "utf8"));
    const sound2 = saved && saved.url === url && typeof saved.request_code === "string" && typeof saved.approval_url === "string" && typeof saved.project === "string";
    return sound2 && saved.repository.toLowerCase() === repository.toLowerCase() && saved.project.toLowerCase() === project.toLowerCase() ? saved : undefined;
  } catch {
    return;
  }
}
async function savePending(pending) {
  const path = gitPath();
  if (!path)
    return;
  await mkdir4(dirname4(path), { recursive: true });
  await writeFile4(path, `${JSON.stringify(pending)}
`, { mode: 384 });
}
async function clearPending() {
  const path = gitPath();
  if (path)
    await rm3(path, { force: true });
}
async function collectBinding(url, requestCode) {
  let res;
  try {
    res = await fetchSameOrigin(`${url}/api/v1/trusted-repositories/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request_code: requestCode }),
      signal: AbortSignal.timeout(15000)
    });
  } catch (e) {
    if (e instanceof CliError)
      throw e;
    throw new CliError(`Can't reach Tesna at ${url}. Run \`${INIT_CI}\` again to pick up where this left off.`, EXIT.unreachable);
  }
  if (res.status === 202 || res.status === 429)
    return { state: "pending" };
  if (res.status === 403)
    return { state: "declined" };
  if (res.status === 410)
    return { state: "gone" };
  if (res.status === 404)
    return { state: "off" };
  if (res.status >= 500)
    throw new CliError(`Tesna answered ${res.status}. Run \`${INIT_CI}\` again in a minute to pick up where this left off.`, EXIT.unreachable);
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || body.status !== "approved") {
    if (body.status === "pending")
      return { state: "pending" };
    throw new CliError(`Tesna answered ${res.status} to the approval check, which the CLI doesn't know how to read.`, EXIT.failed);
  }
  if (typeof body.binding_code !== "string" || !BINDING_SHAPE.test(body.binding_code)) {
    throw new CliError("Tesna approved the request but sent a binding code in a shape the CLI doesn't accept, so it wrote nothing. Update the CLI and run it again.", EXIT.failed);
  }
  return { state: "approved", binding: body.binding_code, repository: typeof body.repository === "string" ? body.repository : "" };
}
async function waitForApproval(poll, wait) {
  const sleep = wait.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = wait.now ?? Date.now;
  const end = now() + wait.seconds * 1000;
  let nextNote = now() + 15000;
  for (;; ) {
    const got = await poll();
    if (got.state !== "pending")
      return got;
    if (now() >= end)
      return { state: "timeout" };
    if (now() >= nextNote) {
      const left = Math.max(0, Math.ceil((end - now()) / 1000));
      wait.say(`Still waiting for approval (${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left)…
`);
      nextNote = now() + 15000;
    }
    await sleep(Math.max(1, wait.interval) * 1000);
  }
}
var NO_TOOL = "This Tesna doesn't offer keyless CI";
var NOT_ADMIN = "Only a workspace owner or admin can trust a repository, and you aren't one here";
var READ_ONLY = "Your saved sign-in can't ask Tesna to trust a repository (run `tesna login` again for that)";
async function askTrust(project, repository) {
  let res;
  try {
    res = await callTool("trust_repository", { project, repository });
  } catch (e) {
    if (!(e instanceof CliError) || e.code !== EXIT.failed)
      throw e;
    const message = e.message.trim();
    if (message === "Unknown tool: trust_repository")
      return { kind: "not_offered", why: NO_TOOL };
    if (/owners and admins/.test(message))
      return { kind: "not_offered", why: NOT_ADMIN };
    if (/read only/.test(message))
      return { kind: "not_offered", why: READ_ONLY };
    return { kind: "refused", message: message.split(`
`)[0] };
  }
  if (res.status === "waiting_for_approval" && typeof res.approval_url === "string" && typeof res.request_code === "string") {
    const poll = res.poll;
    return {
      kind: "waiting",
      approvalUrl: res.approval_url,
      requestCode: res.request_code,
      expiresIn: typeof res.expires_in === "number" ? res.expires_in : WAIT_SECONDS,
      interval: typeof poll?.interval === "number" ? poll.interval : 2
    };
  }
  if (res.status === "active")
    return { kind: "trusted", bound: typeof res.repository_id === "number" };
  return { kind: "not_offered", why: NO_TOOL };
}
var keyReason = (why) => `${why}, so the workflow uses a CI key.`;
async function keylessSetup(c) {
  const { repository, project } = c;
  const left = c.workflow ? "The workflow was not changed." : "No workflow was written.";
  const again = `${INIT_CI}${c.remote ? "" : ` --repository ${repository}`}`;
  const blocked = (message) => ({ mode: "blocked", repository, message });
  const unavailable = (why) => c.workflow ? { mode: "left", repository } : { mode: "key", repository, why };
  if (c.admin === false)
    return unavailable(NOT_ADMIN);
  if (!repository) {
    return blocked(`Keyless CI needs the GitHub repository's name, and this folder's origin remote is missing or isn't a github.com address the CLI can read (a host alias such as git@work:acme/shop.git isn't). Run \`${INIT_CI} --repository owner/name\` with the name GitHub shows. On GitHub Enterprise Server keyless CI isn't offered (Tesna trusts tokens issued by github.com): use the key-based workflow in the README. ${left}`);
  }
  const saved = await readPending(c.url, repository, project);
  if (saved?.binding_code)
    return { mode: "keyless", repository, project: saved.project, binding: saved.binding_code };
  if (saved) {
    const got2 = await settle2(c, saved, WAIT_SECONDS);
    if (got2.state !== "gone")
      return outcome(c, saved, got2, again, unavailable, blocked);
    await clearPending();
  }
  c.say(`Asking Tesna to trust ${repository} for project ${project} (${c.remote ? "the name of the origin remote; if GitHub calls it something else now, run again with --repository owner/name" : "from --repository"}).
`);
  const asked = await askTrust(project, repository);
  if (asked.kind === "not_offered")
    return unavailable(asked.why);
  if (asked.kind === "refused") {
    const sentence = `${asked.message}${/[.!?]$/.test(asked.message) ? "" : "."}`;
    return blocked(`Tesna wouldn't take the request to trust ${repository}: ${sentence} ${left} Run \`${again}\` again when that is sorted out.`);
  }
  if (asked.kind === "trusted") {
    if (asked.bound)
      return { mode: "keyless", repository, project };
    if (c.workflow && c.carriesBinding)
      return { mode: "keyless", repository, project, unused: true };
    const revoke = `Tesna already has an approval for ${repository} that no workflow has used yet, and its one-time binding code was handed out earlier, so it can't be given again. A workspace owner or admin revokes it in Settings > API keys, then run \`${INIT_CI}\` again.`;
    return blocked(c.workflow ? revoke : `${revoke} Left alone, it stops counting a day after the code was issued, and \`${INIT_CI}\` then asks again.`);
  }
  const pending = { url: c.url, repository, project, request_code: asked.requestCode, approval_url: asked.approvalUrl };
  await savePending(pending);
  c.say(`
Approve it in your browser, signed in as a workspace owner or admin:
  ${asked.approvalUrl}
`);
  if (c.interactive)
    c.open(asked.approvalUrl);
  const got = c.interactive ? await settle2(c, pending, Math.min(asked.expiresIn, WAIT_SECONDS), asked.interval) : { state: "pending" };
  return outcome(c, pending, got, again, unavailable, blocked);
}
async function settle2(c, pending, seconds, interval = 2) {
  const poll = () => collectBinding(c.url, pending.request_code);
  if (!c.interactive)
    return poll();
  c.say(`
Waiting for approval, up to ${Math.round(seconds / 60)} minutes. Ctrl+C stops waiting: run \`${INIT_CI}\` again to pick up where this left off.
`);
  return waitForApproval(poll, { seconds, interval, say: c.say, ...c.wait });
}
async function outcome(c, pending, got, again, unavailable, blocked) {
  const { repository, project } = pending;
  if (got.state === "approved") {
    await savePending({ ...pending, binding_code: got.binding });
    return { mode: "keyless", repository, project, binding: got.binding };
  }
  if (got.state === "off") {
    await clearPending();
    return unavailable(NO_TOOL);
  }
  if (got.state === "declined") {
    await clearPending();
    return blocked(`The request to trust ${repository} was declined in the browser, so ${c.workflow ? "the workflow was not changed" : "no workflow was written"}. Run \`${again}\` to ask again, and have a workspace owner or admin approve the new link.`);
  }
  if (got.state === "gone") {
    await clearPending();
    return blocked(`The request for ${repository} expired before anyone approved it. Run \`${again}\` to ask again.`);
  }
  return { mode: "waiting", repository, project, approvalUrl: pending.approval_url, timedOut: c.interactive };
}

// src/report.ts
var WORDS = {
  proven: "proven",
  guard: "guard: still passes",
  proves_nothing: "proves nothing",
  no_baseline: "didn't run before",
  flaky: "flaky",
  fails: "fails",
  not_run: "didn't run",
  not_automated: "not automated"
};
var ADVICE2 = {
  proves_nothing: "make it fail first, or have a person mark it as a guard",
  fails: "fix the code, not the test case",
  no_baseline: "it must run on the base commit and fail there: the file may crash, or the app may not start",
  flaky: "make the test give the same result every time, then run prove again",
  not_run: "put the test key in the test's name, or run with --verbose",
  not_automated: "write the test, then run tesna link <TEST_KEY> <file>"
};
var SILENT_WORD = "no rerun result";
var SILENT_ADVICE = "the run wrote no report, so check the test command for a crash, a failing step before the tests or too little memory, then run prove again";
var STYLE = {
  proven: ["✓", 32],
  guard: ["✓", 32],
  proves_nothing: ["✗", 33],
  no_baseline: ["✗", 33],
  flaky: ["~", 33],
  fails: ["✗", 31],
  not_run: ["✗", 33],
  not_automated: ["·", 2]
};
var useColor = (stream, env = process.env) => Boolean(stream.isTTY) && !env.NO_COLOR && env.TERM !== "dumb";
function progress(stream, live = true) {
  const tty = Boolean(stream.isTTY) && live;
  let text = "";
  let since = 0;
  let timer;
  const draw = () => stream.write(`\r\x1B[2K${text}${Date.now() - since >= 1000 ? ` ${Math.floor((Date.now() - since) / 1000)}s` : ""}`);
  return {
    set(next) {
      text = next;
      if (!tty)
        return stream.write(`${next}
`);
      since = Date.now();
      draw();
      timer ??= setInterval(draw, 1000).unref();
    },
    stop() {
      if (timer)
        clearInterval(timer);
      timer = undefined;
      if (tty && text)
        stream.write("\r\x1B[2K");
      text = "";
    }
  };
}
var NOT_PROVEN = "   not proven";
var clip2 = (s, width) => s.length > width ? `${s.slice(0, Math.max(0, width - 1))}…` : s;
function wrap(text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width)
      lines.push(line), line = word;
    else
      line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}
function renderReport(r, { color, width }) {
  const paint = (s, code) => color ? `\x1B[${code}m${s}\x1B[0m` : s;
  const t = tally(r.verdicts);
  const word = (v) => `${rerunSilent(v) ? SILENT_WORD : WORDS[v.verdict]}${v.assumed ? " (assumed)" : ""}`;
  const wordW = Math.max(...r.verdicts.map((v) => word(v).length));
  const outcome2 = (v) => v.before && v.after ? runCounts(v) || `${v.before} → ${v.after}` : "";
  const outW = Math.max(...r.verdicts.map((v) => outcome2(v).length));
  const room = (tailW2) => width - 6 - wordW - (outW ? outW + 2 : 0) - tailW2;
  const roomy = room(NOT_PROVEN.length) >= 24;
  const tail = (v) => roomy && v.verdict === "flaky" && outcome2(v) ? NOT_PROVEN : "";
  const tailW = Math.max(...r.verdicts.map((v) => tail(v).length));
  const titleW = Math.min(Math.max(12, room(tailW)), Math.max(...r.verdicts.map((v) => v.title.length)));
  const lines = [`tesna prove: ${r.stories.join(", ")} on ${r.commit.slice(0, 7)}${r.base ? `, base ${r.base.slice(0, 7)}` : ""}`];
  for (const story of r.stories) {
    const rows = r.verdicts.filter((v) => v.story === story);
    if (!rows.length)
      continue;
    lines.push("", paint(clip2(`${story}  ${rows[0].story_title ?? ""}`.trim(), width), 1));
    for (const v of rows) {
      const [glyph, code] = STYLE[v.verdict];
      lines.push(`  ${paint(`${glyph} ${word(v).padEnd(wordW)}`, code)}  ${clip2(v.title, titleW).padEnd(titleW)}${outW ? `  ${outcome2(v)}${tail(v)}` : ""}`.trimEnd());
      for (const line of (v.message ?? "").split(`
`).filter(Boolean))
        lines.push(paint(`      ${clip2(line, width - 6)}`, 2));
      for (const line of wrap(v.advice ?? "", width - 6))
        lines.push(paint(`      ${line}`, 2));
    }
  }
  if (r.flags?.length) {
    lines.push("", paint(flagsTitle(r.flags), 1));
    for (const f of r.flags)
      lines.push(`  ! ${f.file}`, paint(`      ${clip2(f.detail, width - 6)}`, 2));
  }
  lines.push("", t.total || !t.assumed ? `${t.proven} of ${t.total} agreed tests proven${t.problems.length && t.assumed || t.unagreed.length ? "" : ": failed before your change, pass with it"}.` : "No agreed tests to prove yet.");
  if (t.assumed)
    lines.push(assumedNote(t));
  if (t.guard)
    lines.push(`${t.guard}.`);
  if (r.notes?.length)
    lines.push("", ...r.notes);
  if (t.problems.length) {
    const silent = r.verdicts.filter(rerunSilent).length;
    const advice = (p) => p.kind === "flaky" && silent ? [...p.count > silent ? [`  ${p.count - silent} flaky: ${ADVICE2.flaky}`] : [], `  ${silent} gave no result when run again: ${SILENT_ADVICE}`] : [`  ${p.text}: ${ADVICE2[p.kind]}`];
    lines.push("", "Next:", ...t.problems.flatMap(advice));
  }
  return lines.join(`
`);
}

// src/tamper.ts
var ASSERT = /\bexpect\s*\(|\bassert\w*\s*[.(:]|^\s*assert\s|\.should\b|\brequire\.\w+\(|\bt\.(Error|Fatal)f?\(/;
var SKIP = /\b(it|test|describe|context|suite)\.(skip|skipIf|runIf|todo|fixme)\b|(?<![.\w])x(it|describe|test)\s*\(|@pytest\.mark\.(skip|xfail)|@(unittest\.)?skip\b|\bt\.Skip(f|Now)?\(|@Disabled\b|@Ignore\b/;
var ONLY = /\b(it|test|describe|context|suite)\.only\b|(?<![.\w])f(it|describe)\s*\(/;
var MARKERS = [
  ["skip_added", SKIP, "skips a test"],
  ["only_added", ONLY, "runs only this test, so the others are skipped"]
];
function tamperFlags(diff, keys) {
  const files = [];
  for (const line of diff.split(`
`)) {
    const header = line.match(/^diff --git a\/.+ b\/(.+)$/);
    if (header)
      files.push({ file: header[1], deleted: false, removed: [], added: [] });
    const f = files.at(-1);
    if (!f || header)
      continue;
    if (line.startsWith("deleted file mode"))
      f.deleted = true;
    else if (line.startsWith("-") && !line.startsWith("---"))
      f.removed.push(line.slice(1));
    else if (line.startsWith("+") && !line.startsWith("+++"))
      f.added.push(line.slice(1));
  }
  const count = (lines, re) => lines.filter((l) => re.test(l)).length;
  const flags = [];
  for (const f of files) {
    if (f.deleted) {
      flags.push({ kind: "test_file_deleted", file: f.file, detail: "test file deleted" });
      continue;
    }
    const gone = count(f.removed, ASSERT);
    const came = count(f.added, ASSERT);
    if (gone > came) {
      flags.push({ kind: "assertions_removed", file: f.file, detail: `${gone} assertion${gone === 1 ? "" : "s"} removed, ${came} added` });
    }
    for (const [kind, re, what] of MARKERS) {
      const line = f.added.find((l) => re.test(l));
      if (line && count(f.added, re) > count(f.removed, re))
        flags.push({ kind, file: f.file, detail: `${what}: ${line.trim().slice(0, 80)}` });
    }
  }
  const added = files.flatMap((f) => f.added);
  for (const key of keys) {
    if (!key || added.some((l) => mentions(l, key)))
      continue;
    const from = files.find((f) => f.removed.some((l) => mentions(l, key)));
    if (from)
      flags.push({ kind: "test_removed", file: from.file, detail: `the test for ${key} was removed` });
  }
  return flags;
}
var workflowFlags = (files) => files.map((file) => ({ kind: "workflow_changed", file, detail: "runs Tesna and changed here: read it before you trust this result" }));
var configFlags = (changes) => changes.map(({ file, keys }) => ({ kind: "config_changed", file, detail: `${keys.join(", ")} changed here: read it before you trust this result` }));

// src/cli.ts
var EXIT = { ok: 0, failed: 1, usage: 2, unreachable: 3 };
var DEFAULT_URL = "https://app.tesna.dev";
var DEMO = "npx @tesna-dev/cli demo";
var configPath = () => join8(process.env.XDG_CONFIG_HOME || join8(homedir2(), ".config"), "tesna", "config.json");
var HELP = `tesna: agree on the tests first, then prove each one fails before the change and passes after it

See a proof without an account: ${DEMO}

Usage: tesna <command> [options]

Commands:
  demo [--keep]        Prove a small change in a repository made in a temp folder: no account, no network.
                       Shows what proven, guard and proves nothing look like. --keep leaves the folder
  init [--hooks] [--ci] [--repository <owner/name>] [--name <text>]
                       Sign in, pick the project (or create the first one: --name is its name, default the
                       folder name), write tesna.yaml (project and test command) and add a Tesna section
                       to AGENTS.md. With --hooks, also add a Claude Code Stop hook to
                       .claude/settings.json that sends the agent back up to three times while agreed
                       tests don't pass. With --ci,
                       also add a GitHub Actions workflow that runs prove on every pull request: it asks
                       Tesna to trust this repository (a workspace owner or admin approves the link it
                       prints), so the workflow needs no CI key and no secret. It uses a CI key only when
                       Tesna can't offer keyless CI to you, and says why; any other refusal stops with
                       the next step and writes nothing. Without a terminal or with --json it prints the
                       link and stops; run it again after approving. Run it again on a keyless workflow
                       that Tesna now refuses (a binding code works for one day): it asks again and
                       rewrites only the binding code. With --dry-run, list what it would write and
                       write nothing
  doctor               Check the setup here: sign-in, tesna.yaml, the test command, git, CI and the
                       agent files. Says what to fix for each problem
  login [token]        Sign in through your browser (or save an agent token you already have)
  todo                 Stories in To Do, ready to work on
  story <KEY>          A story with its acceptance criteria and test cases
  start <KEY>          Claim a To Do story and move it to In Progress
  link <TEST_KEY> <file>
                       Link an automated test file to its test case, marking it Automated
  draft <file|->       Send a drafted breakdown (JSON, see draft --help) and get its review link
  agree [KEY] [points...]
                       Record that test cases are agreed. Without a key, publish the pending draft (--spec
                       picks one when several are pending). With a key, agree that story's assumed test
                       cases, or only the numbered ones (tesna agree CHE-12 1 3) or those with the test
                       keys you give (tesna agree CHE-12 che-12.shows-the-balance). A person has to ask
                       for it: agents run it only after the person said so in the conversation
  check [KEY...]       Quick check: run the tests changed on this branch (uncommitted ones too) once, here,
                       and say which test cases have a passing test. Exit 0 only when all do. With
                       --hook, it is a Claude Code Stop hook: it reads the hook's JSON on stdin, stays
                       silent unless tests are missing or failing, sends the agent back up to three
                       times per session, and never blocks when Tesna is down.
  prove [KEY...]       Run the linked tests before and after this branch's change. Each must fail
                       before and pass after. Without keys, proves the stories named in the branch
                       and its commits. With a CI key (tsn_), uploads the results and commit-pinned
                       HTML proof artifacts for this commit.

Options:
  --json               Machine-readable output
  --verbose            Show the test runner's own output in prove (the run with your change)
  --html <path>        With prove, write a self-contained HTML proof report to this path
  --project <key>      Project to use (default from tesna.yaml)
  --spec <title|id>    With agree and no key, the pending draft to publish
  --name <text>        With init in a workspace without projects, the name of the first project
  --base <ref>         Branch to compare against in check and prove (default origin/main)
  --env <name>         Environment for uploaded results (default from tesna.yaml, else Web)
  --framework <name>   Test framework for link (default guessed from tesna.yaml's test command)
  --hook               Run check as an agent Stop hook (see check)
  --hooks              With init, add the Stop hook to .claude/settings.json
  --ci                 With init, add .github/workflows/tesna.yml
  --repository <name>  With init --ci, the GitHub repository to trust, owner/name (default: the origin remote)
  --dry-run            With init, list the files it would write and write nothing
  --keep               With demo, keep the temp repository and print where it is
  --help               Show help
  --version            Show the installed version

Environment:
  TESNA_TOKEN          Agent token; overrides the saved one. In CI a CI key (tsn_) wins; without one a
                       GitHub Actions job sends its own identity token (keyless CI)
  TESNA_BINDING        The one-time binding code init --ci wrote to the workflow (keyless CI)
  TESNA_URL            Tesna address (default ${DEFAULT_URL})

Exit codes: 0 ok, 1 failed, 2 wrong usage, 3 Tesna unreachable`;
var DRAFT_HELP = `tesna draft <file|->

Reads a JSON object and sends it to Tesna as a draft for a person to review.
Nothing reaches the board until it is published.

  {
    "project": "TES",
    "title": "Gift cards at checkout",          (new spec; or "spec": "<id or title>")
    "text": "Shoppers can pay with a gift card...",
    "stories": [{
      "title": "Pay part of an order with a gift card",
      "description": "As a shopper, ...\\n\\nAcceptance criteria:\\n- ...",
      "tasks": ["Gift card field on the payment step"],
      "tests": [{ "title": "Gift card covers part of the order", "preconditions": "",
                  "steps": [{ "action": "Enter GC-20", "data": "", "expected": "20.00 applied" }] }],
      "gaps": [{ "question": "What does an expired card show?",
                 "options": [{ "answer": "The date it expired", "rule": "An expired card shows the date it expired" }] }]
    }]
  }`;

class CliError extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}
async function readConfig() {
  try {
    return JSON.parse(await readFile4(configPath(), "utf8"));
  } catch {
    return {};
  }
}
async function saveConfig(config) {
  await mkdir5(dirname5(configPath()), { recursive: true });
  await writeFile5(configPath(), `${JSON.stringify(config, null, 2)}
`, { mode: 384 });
  await chmod(configPath(), 384);
}
async function settings() {
  const config = await readConfig();
  return {
    token: process.env.TESNA_TOKEN || config.token,
    url: (process.env.TESNA_URL || config.url || DEFAULT_URL).replace(/\/+$/, "")
  };
}
async function request(path, init = {}, options = {}) {
  const { token, url } = await settings();
  const keyless = Boolean(options.keyless) && !token && oidcAvailable();
  if (!token && !keyless) {
    const inJob = process.env.GITHUB_ACTIONS === "true" || oidcAvailable();
    throw new CliError(!inJob ? `Not signed in. Run \`tesna init\`, or set TESNA_TOKEN.
To see a proof without an account: ${DEMO}` : options.keyless ? `This job has no credentials for Tesna. Add \`permissions: id-token: write\` to the job and run \`${INIT_CI}\` to trust this repository, or set the TESNA_TOKEN secret. Pull requests from forks get no GitHub identity token, so Tesna prove can't run on them.` : "Agent commands need a Tesna sign-in (`tesna login`) or an agent token in TESNA_TOKEN. A GitHub Actions job's identity token only works for `tesna prove`.", EXIT.usage);
  }
  if (keyless)
    refuseInsecure(url);
  const bearer = token ?? await githubToken(url);
  const binding = keyless ? process.env.TESNA_BINDING?.trim() : undefined;
  let res;
  try {
    res = await (keyless ? fetchSameOrigin : fetch)(`${url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", ...binding && { [BINDING_HEADER]: binding }, ...init.headers },
      signal: AbortSignal.timeout(15000)
    });
  } catch (e) {
    if (e instanceof CliError)
      throw e;
    throw new CliError(`Can't reach Tesna at ${url}. Keep working; try again later.`, EXIT.unreachable);
  }
  if (keyless && [401, 403, 429, 503].includes(res.status)) {
    const refused = refusalError(res.status, await res.clone().json().catch(() => ({})));
    if (refused)
      throw refused;
  }
  if (res.status === 401) {
    throw new CliError(process.env.TESNA_TOKEN ? "Tesna rejected the TESNA_TOKEN key: it's invalid, revoked or from another Tesna. Create a new one in Settings > API keys (CI) or Settings > Agents." : "Your saved sign-in was revoked. Run `tesna login` again.", EXIT.usage);
  }
  if (res.status >= 500)
    throw new CliError(`Tesna answered ${res.status}. Keep working; try again later.`, EXIT.unreachable);
  return res;
}
function failureText2(body, status) {
  const e = body.error;
  if (typeof e === "string" && e)
    return e;
  if (e && typeof e === "object" && typeof e.message === "string")
    return e.message;
  return String(status);
}
async function callTool(name, args) {
  const res = await request("/api/v1/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  });
  let body;
  try {
    body = await res.json();
  } catch {
    throw new CliError(`Tesna answered ${res.status} with something that isn't JSON. Is TESNA_URL right?`, EXIT.failed);
  }
  if (body.error)
    throw new CliError(typeof body.error === "string" ? body.error : body.error.message, EXIT.failed);
  if (!res.ok)
    throw new CliError(`Tesna answered ${res.status}`, EXIT.failed);
  const text = body.result?.content.find((c) => c.type === "text")?.text ?? "";
  if (body.result?.isError)
    throw new CliError(text || `${name} failed`, EXIT.failed);
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}
async function listProjects(keyless = false) {
  const res = await request("/api/v1/projects", {}, { keyless });
  if (!res.ok)
    throw new CliError(`Couldn't list projects (${res.status})`, EXIT.failed);
  return await res.json();
}
var STORE_SECRET = "Store it as a repository secret:  gh secret set TESNA_TOKEN";
function ciKeyLink(workspace) {
  if (!workspace?.url)
    return;
  return `${workspace.url.replace(/\/+$/, "")}/settings/api-keys?new=ci&name=${encodeURIComponent(repoName())}`;
}
function notSupported(e, tool) {
  return e instanceof CliError && e.message.trim() === `Unknown tool: ${tool}`;
}
var AGENTS_SECTION = `## Tesna

Stories and their approved test cases live in Tesna. Use the \`tesna\` CLI (\`npx @tesna-dev/cli --help\`, or \`tesna\` after \`npm install -g @tesna-dev/cli\`):

- When I describe a new feature or hand you a ticket, draft stories, test cases and open questions with \`npx @tesna-dev/cli draft\` (see \`npx @tesna-dev/cli draft --help\`) and give me the review link before writing code. Once I publish the draft, its stories are in To Do: list them with \`npx @tesna-dev/cli todo\`.
- When I agree test cases in this chat, record it with \`npx @tesna-dev/cli agree\` (a draft) or \`npx @tesna-dev/cli agree <KEY> [points]\` (a story). Only run it after I said so in this conversation, and tell me what you recorded. If it is refused, tell me what it says.
- Before coding a story, claim it with \`npx @tesna-dev/cli start <KEY>\` and read it with \`npx @tesna-dev/cli story <KEY> --json\`. Build until its test cases pass.
- While you work, run \`npx @tesna-dev/cli check\`: it runs the tests you changed and lists the test cases that still have no passing test. Don't call the work done before it passes.
- Write an automated test for each test case and put its test key in the test's name, e.g. \`test("tes-12.shows-the-balance shows the balance", ...)\`. Then link the file with \`npx @tesna-dev/cli link <TEST_KEY> <file>\`.
- Before opening a pull request, commit and run \`npx @tesna-dev/cli prove <KEY>\`. Keep going until every test case is proven: it must fail without your change and pass with it.
- Never change, delete, skip or weaken a test to get green; propose the change in Tesna instead. A test that passes even without your change proves nothing, unless I marked its test case as a guard.
`;
function withAgentsSection(existing) {
  if (/^## Tesna\s*$/m.test(existing))
    return existing;
  return existing.trim() ? `${existing.trimEnd()}

${AGENTS_SECTION}` : AGENTS_SECTION;
}
var STOP_HOOK = 'npx -y --prefer-offline --no-audit --fetch-retries=0 --fetch-timeout=5000 "@tesna-dev/cli@>=0.5.0" check --hook 2>/dev/null || true';
var OLD_STOP_HOOK = 'npx -y "@tesna-dev/cli@>=0.5.0" check --hook';
var PINNED_STOP_HOOK = /^npx -y --prefer-offline --fetch-retries=0 --fetch-timeout=5000 @tesna-dev\/cli@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? check --hook 2>\/dev\/null \|\| true$/;
function hookForm(command) {
  if (command === STOP_HOOK)
    return "current";
  if (command === OLD_STOP_HOOK)
    return "old";
  if (PINNED_STOP_HOOK.test(command))
    return "pinned";
  if (command.includes(STOP_HOOK))
    return "kept";
  if (!/check --hook/.test(command) || !/@tesna-dev\/cli|\btesna\b/.test(command))
    return;
  return /\bnpx\b/.test(command) && command.includes("@tesna-dev/cli") ? "custom" : "kept";
}
function stopHooks(text) {
  try {
    const stop = JSON.parse(text).hooks?.Stop;
    return (Array.isArray(stop) ? stop : []).flatMap((group) => Array.isArray(group?.hooks) ? group.hooks : []).flatMap((h) => {
      const form = typeof h?.command === "string" ? hookForm(h.command) : undefined;
      return form ? [{ form, command: h.command }] : [];
    });
  } catch {
    return [];
  }
}
function withStopHook(existing) {
  const unusable = () => new CliError(".claude/settings.json doesn't have the shape Claude Code expects, so --hooks left it alone. Fix it, or add the Stop hook yourself (see the README).", EXIT.usage);
  let settings2 = {};
  if (existing.trim()) {
    try {
      settings2 = JSON.parse(existing);
    } catch {
      throw unusable();
    }
    if (!settings2 || typeof settings2 !== "object" || Array.isArray(settings2))
      throw unusable();
  }
  const hooks = settings2.hooks ??= {};
  if (typeof hooks !== "object" || Array.isArray(hooks) || hooks.Stop !== undefined && !Array.isArray(hooks.Stop))
    throw unusable();
  const stop = hooks.Stop ??= [];
  let found = false;
  let kept = false;
  let added = false;
  let removed = 0;
  const replaced = [];
  const custom = [];
  const groups = stop.filter((group) => {
    if (!Array.isArray(group?.hooks))
      return true;
    const before = group.hooks.length;
    group.hooks = group.hooks.filter((h) => {
      const form = typeof h?.command === "string" ? hookForm(h.command) : undefined;
      if (form === "custom")
        custom.push(h.command);
      if (form === "kept")
        kept = true;
      if (form !== "current" && form !== "old" && form !== "pinned")
        return true;
      if (found) {
        removed++;
        return false;
      }
      found = true;
      if (form !== "current") {
        h.command = STOP_HOOK;
        replaced.push(form);
      }
      return true;
    });
    return group.hooks.length > 0 || before === 0;
  });
  if (!found && !kept && !custom.length) {
    groups.push({ hooks: [{ type: "command", command: STOP_HOOK, timeout: 300 }] });
    added = true;
  }
  hooks.Stop = groups;
  const changed = added || replaced.length > 0 || removed > 0;
  const indent = existing.match(/^([ \t]+)\S/m)?.[1].slice(0, 10) ?? 2;
  const text = changed ? `${JSON.stringify(settings2, null, indent)}${existing.trim() && !existing.endsWith(`
`) ? "" : `
`}` : null;
  return { text, added, replaced, removed, custom, kept: found || kept };
}
async function readText(path) {
  try {
    return await readFile4(path, "utf8");
  } catch {
    return null;
  }
}
async function ask(question) {
  if (!process.stdin.isTTY)
    throw new CliError(`${question.trim()} Run it in a terminal, or pass it as an option.`, EXIT.usage);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
function openBrowser(url) {
  if (process.env.CI)
    return;
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn2(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {}
}
async function browserLogin() {
  const { url } = await settings();
  const post = async (path, body) => {
    try {
      return await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw new CliError(`Can't reach Tesna at ${url}. Try again later.`, EXIT.unreachable);
    }
  };
  const started = await post("/api/v1/cli/login", { client: `${hostname().replace(/\.local$/, "")} · tesna CLI` });
  if (!started.ok)
    throw new CliError(`Tesna couldn't start a sign-in (${started.status}).`, EXIT.failed);
  const s = await started.json();
  process.stderr.write(`
Sign in to Tesna in your browser:
  ${s.verification_url}

Enter this code there:  ${s.user_code}
then pick the workspace and approve. Waiting…
`);
  openBrowser(s.verification_url);
  const deadline = Date.now() + s.expires_in * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, Math.max(1, s.interval) * 1000));
    const res = await post("/api/v1/cli/login/token", { device_code: s.device_code });
    if (res.status === 202)
      continue;
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.token) {
      process.stderr.write(`Signed in to ${body.workspace?.name ?? "Tesna"}.
`);
      return body.token;
    }
    throw new CliError(typeof body.error === "string" && body.error ? body.error : `Sign-in failed (${res.status}).`, EXIT.failed);
  }
  throw new CliError("The sign-in link expired. Run the command again.", EXIT.failed);
}
async function login(token) {
  const { url } = await settings();
  const value = token || await browserLogin();
  if (!value.startsWith("tsp_"))
    throw new CliError("That isn't an agent token. They start with tsp_.", EXIT.usage);
  await saveConfig({ ...await readConfig(), token: value, ...process.env.TESNA_URL && { url } });
  process.env.TESNA_TOKEN = value;
  await listProjects();
  return { saved: configPath() };
}
async function findRunner() {
  try {
    return detectRunner(JSON.parse(await readText("package.json") ?? "null"));
  } catch {
    return;
  }
}
async function init(project, json, opts) {
  if (!(await settings()).token)
    await login(undefined);
  const here = await readText("tesna.yaml");
  const above = here === null ? await findConfig() : undefined;
  if (above?.config.project && !project) {
    throw new CliError(`tesna.yaml is in ${relative2(process.cwd(), above.dir) || "."}. Run init there, or pass --project to set up another project in this folder.`, EXIT.usage);
  }
  const existing = here ?? "";
  const config = parseYaml(existing);
  const wanted = project ?? config.project;
  const root = gitRoot();
  if (opts.ci && !root)
    throw new CliError("--ci needs a git repository: the workflow goes in .github/workflows at its root.", EXIT.usage);
  if (opts.repository !== undefined && !repositoryOk(opts.repository))
    throw new CliError("--repository must be the full name of a GitHub repository, like acme/shop.", EXIT.usage);
  const hookPath = join8(root ?? process.cwd(), ".claude", "settings.json");
  const hookBefore = await readText(hookPath) ?? "";
  const hookChange = opts.hooks ? withStopHook(hookBefore) : undefined;
  const { projects, workspace } = await listProjects();
  let created;
  let picked;
  if (!projects.length) {
    if (wanted)
      throw new CliError(`This workspace${workspace?.name ? ` (${workspace.name})` : ""} doesn't have the project ${wanted}: it has no projects. You are probably signed in to another workspace. Run \`tesna login\` to switch, or remove the project line from tesna.yaml to create a new project here.`, EXIT.usage);
    picked = await firstProject(opts.name, json, opts.dryRun);
    created = picked.name;
  } else {
    picked = wanted ? projects.find((p) => p.key.toLowerCase() === wanted.toLowerCase() || p.name === wanted) : undefined;
    if (project && !picked)
      throw new CliError(`No project ${project}. Projects: ${projects.map((p) => p.key).join(", ")}`, EXIT.usage);
    if (!picked && projects.length === 1)
      picked = projects[0];
  }
  if (!picked) {
    if (json || !process.stdin.isTTY)
      throw new CliError(`Pass --project. Projects: ${projects.map((p) => p.key).join(", ")}`, EXIT.usage);
    projects.forEach((p, i) => console.log(`  ${i + 1}. ${p.name} (${p.key})`));
    picked = projects[Number(await ask("Project number: ")) - 1];
    if (!picked)
      throw new CliError("No such project.", EXIT.usage);
  }
  const runner = config.test ? undefined : await findRunner();
  const test = config.test ?? runner?.test ?? null;
  const writes = [];
  const put = async (path, text) => {
    if (await readText(path) !== text)
      writes.push({ path, text });
  };
  const yaml2 = setYamlKey(existing, "project", picked.key);
  await put("tesna.yaml", runner ? `${yaml2.trimEnd()}
test: ${runner.test}
` : yaml2);
  for (const f of ["AGENTS.md", ...await readText("CLAUDE.md") !== null ? ["CLAUDE.md"] : []])
    await put(f, withAgentsSection(await readText(f) ?? ""));
  const ignored = runner?.ignore ? await ignoreLine(runner.ignore) : undefined;
  if (ignored)
    writes.push(ignored);
  let hookFile;
  if (hookChange) {
    if (hookChange.text !== null)
      writes.push({ path: hookPath, text: hookChange.text });
    hookFile = { file: shown(hookPath), added: hookChange.text !== null, created: hookChange.added, replaced: hookChange.replaced, removed: hookChange.removed, custom: hookChange.custom, kept: hookChange.kept };
  }
  const sub = packagePath(process.cwd(), root);
  const existingWorkflow = root ? tesnaWorkflow(root, sub) : undefined;
  const existingText = root && existingWorkflow ? await readText(join8(root, existingWorkflow)) ?? "" : "";
  const existingMode = existingWorkflow ? ciMode(existingText) : undefined;
  const renewable = Boolean(existingMode?.idToken && !existingMode.key);
  let ci;
  let keyless;
  let updated = false;
  if (opts.ci && root) {
    const path = existingWorkflow ? undefined : workflowPath(root, sub);
    if ((path || renewable) && !opts.dryRun) {
      if (renewable && withBinding(existingText, "placeholder") === undefined) {
        keyless = { mode: "blocked", message: `${existingWorkflow} holds its binding code, or the step that takes it, where init can't safely rewrite it, so it asked Tesna for nothing and changed nothing. Delete the file and run \`${INIT_CI}\` to write a new one.` };
      } else {
        keyless = await keylessSetup({
          url: (await settings()).url,
          project: picked.key,
          repository: opts.repository?.trim() ?? repositoryFromRemote(gitOut(["remote", "get-url", "origin"])),
          admin: workspace?.role === undefined ? undefined : workspace.role === "owner" || workspace.role === "admin",
          interactive: !json && Boolean(process.stdin.isTTY) && !process.env.CI,
          remote: !opts.repository,
          workflow: renewable ? existingWorkflow : undefined,
          carriesBinding: renewable ? carriesBinding(existingText) : undefined,
          say: (text) => process.stderr.write(text),
          open: openBrowser
        });
      }
    }
    const unfinished = keyless?.mode === "waiting" || keyless?.mode === "blocked";
    if (path && !unfinished)
      writes.push({ path: join8(root, path), text: workflow(root, sub, test ?? "", keyless?.mode === "keyless" ? { binding: keyless.binding } : undefined) });
    if (renewable && existingWorkflow && keyless?.mode === "keyless" && keyless.binding) {
      const text = withBinding(existingText, keyless.binding);
      if (text !== undefined && text !== existingText) {
        writes.push({ path: join8(root, existingWorkflow), text });
        updated = true;
      }
    }
    ci = {
      file: existingWorkflow ?? path ?? WORKFLOW,
      added: Boolean(path) && !unfinished,
      inTheWay: !existingWorkflow && !path,
      existing: existingWorkflow ? true : undefined,
      kept: existingMode?.key ? "key" : undefined,
      updated: updated || undefined,
      unused: keyless?.mode === "keyless" && keyless.unused ? true : undefined,
      ...keyless && {
        mode: keyless.mode,
        repository: keyless.repository,
        project: keyless.mode === "keyless" || keyless.mode === "waiting" ? keyless.project : undefined,
        binding: keyless.mode === "keyless" ? keyless.binding ? "written" : "not needed" : undefined,
        reason: keyless.mode === "key" ? keyReason(keyless.why) : undefined,
        approval_url: keyless.mode === "waiting" && !keyless.timedOut ? keyless.approvalUrl : undefined,
        timed_out: keyless.mode === "waiting" ? keyless.timedOut : undefined,
        message: keyless.mode === "blocked" ? keyless.message : undefined,
        next: unfinished ? `${INIT_CI}${opts.repository ? ` --repository ${opts.repository}` : ""}` : undefined
      }
    };
  }
  if (!opts.dryRun) {
    const written = [];
    for (const w of writes) {
      try {
        await mkdir5(dirname5(resolve2(w.path)), { recursive: true });
        await writeFile5(w.path, w.text);
      } catch (e) {
        const reason = e instanceof Error ? e.message.split(", ")[0] : String(e);
        const fix = w.path === hookPath ? `Make it writable and run \`tesna init --hooks\` again, or set the Stop hook's command to: ${STOP_HOOK}` : "Make it writable and run `tesna init` again.";
        throw new CliError(`Couldn't write ${shown(w.path)} (${reason}). ${written.length ? `Already written: ${written.join(", ")}. ` : ""}${fix}`, EXIT.usage);
      }
      written.push(shown(w.path));
    }
    if (process.env.TESNA_URL)
      await saveConfig({ ...await readConfig(), url: (await settings()).url });
    if (keyless?.mode === "keyless" && (ci?.added || keyless.binding))
      await clearPending();
  }
  const names = writes.map((w) => shown(w.path));
  return {
    project: picked.key || null,
    created,
    wrote: opts.dryRun ? [] : names,
    would: opts.dryRun ? names : undefined,
    hooks: hookFile,
    ci,
    ciHint: !opts.ci && Boolean(root) && !existingWorkflow,
    url: (await settings()).url,
    keyLink: ciKeyLink(workspace),
    name: picked.name,
    agree_in_chat: picked.agree_in_chat,
    agentsLink: workspace?.url && `${workspace.url.replace(/\/+$/, "")}/settings/agents`,
    admin: workspace?.role === undefined ? undefined : workspace.role === "owner" || workspace.role === "admin",
    test,
    runner: runner?.name,
    needs: runner?.needs
  };
}
async function firstProject(name, json, dryRun) {
  const folder2 = repoName();
  const asked = name ?? (!json && process.stdin.isTTY ? await ask(`Name for your first project [${folder2}]: `) : "");
  const chosen = asked.trim() || folder2;
  if (dryRun)
    return { key: "", name: chosen };
  let res;
  try {
    res = await callTool("create_project", { name: chosen });
  } catch (e) {
    if (!(e instanceof CliError) || e.code !== EXIT.failed)
      throw e;
    const reason = notSupported(e, "create_project") ? "This Tesna can't create projects from the CLI yet." : e.message;
    throw new CliError(`${reason}
This workspace has no projects yet. Create one at ${(await settings()).url}, then run \`tesna init\` again.`, EXIT.failed);
  }
  if (typeof res.key !== "string")
    throw new CliError("Tesna created the project but didn't say its key. Run `tesna init` again to pick it up: don't create another.", EXIT.failed);
  return { key: res.key, name: String(res.name ?? chosen), agree_in_chat: typeof res.agree_in_chat === "boolean" ? res.agree_in_chat : undefined };
}
var shown = (path) => relative2(process.cwd(), resolve2(path)).split(sep).join("/");
async function ignoreLine(folder2) {
  const report = e2eReport(process.cwd());
  const dir2 = report ? dirname5(dirname5(report)) : process.cwd();
  try {
    await git(["check-ignore", "-q", join8(folder2, "junit.xml")], dir2);
    return;
  } catch (e) {
    if (e.code !== 1)
      return;
  }
  const path = join8(dir2, ".gitignore");
  const text = await readText(path) ?? "";
  return { path, text: `${text}${text && !text.endsWith(`
`) ? `
` : ""}${folder2}
` };
}
function printInit(res) {
  const names = res.would ?? res.wrote;
  const verb = res.would ? "Would write" : "Wrote";
  if (res.created)
    console.log(res.would ? `Would create the project "${res.created}". Nothing was created (--dry-run).` : `Created the project ${res.created} (${res.project}).`);
  const unfinished = res.ci?.mode === "waiting" || res.ci?.mode === "blocked";
  console.log(`${res.project ? `Project ${res.project}. ` : ""}${names.length ? `${verb} ${names.join(", ")}.` : unfinished ? "Nothing written yet." : "Nothing to write: everything is already set up."}${res.would ? " Nothing was written (--dry-run)." : ""}`);
  if (res.hooks) {
    const h = res.hooks;
    const duplicates = `${h.removed} duplicate Tesna Stop hook${h.removed === 1 ? "" : "s"}`;
    const message = h.created ? `${res.would ? "Would add" : "Added"} a Stop hook to ${h.file}: before Claude Code stops, it is sent back up to three times if a test case of a story on this branch has no passing test. The pull request check is the gate.` : h.replaced.length ? `${res.would ? "Would update" : "Updated"} the Tesna Stop hook in ${h.file}.${h.replaced.includes("old") ? " It no longer waits on npm when npm refuses connections, or once the CLI is cached." : ""}${h.replaced.includes("pinned") ? " It no longer names one CLI version, which could leave it doing nothing." : ""}${h.removed ? ` ${res.would ? "Would remove" : "Removed"} ${duplicates}.` : ""}` : h.removed ? `${res.would ? "Would remove" : "Removed"} ${duplicates} from ${h.file}; one is left.` : h.kept ? `${h.file} already has the Tesna Stop hook.` : "";
    if (message)
      console.log(`
${message}`);
    if (h.custom.length) {
      console.log(`
${h.file} has a Tesna Stop hook that is written by hand and in an older form, so init left it alone:
${h.custom.map((c) => `  ${c}`).join(`
`)}
It can wait on npm. ${h.kept ? "The file also has another Tesna Stop hook, so delete this one." : `Replace its command with:
  ${STOP_HOOK}`}`);
    }
  }
  if (res.ci)
    printCi(res.ci, res);
  if (res.runner)
    console.log(`
Found ${res.runner}. tesna prove will run:
  ${res.test}
Change the test line in tesna.yaml if your tests run another way.`);
  if (res.needs)
    console.log(`${res.runner} needs ${res.needs} to write its report: npm install -D ${res.needs}`);
  if (!res.test)
    console.log(`
No test runner found. Before tesna prove, add your test command to tesna.yaml, e.g.
${TEST_EXAMPLES}`);
  if (res.agree_in_chat !== undefined && res.admin !== undefined && !res.would) {
    console.log(!res.admin ? `
Only a workspace owner or admin can agree test cases, in Tesna or from the agent's chat. Your agent can still draft them.` : res.agree_in_chat ? `
Agreeing from your agent's chat is on for ${res.name}: when you say you agree, your agent records it with tesna agree, in your name.${res.agentsLink ? `
  Turn it off: ${res.agentsLink}` : ""}` : `
Agreeing from your agent's chat is off for ${res.name}: you approve drafts in Tesna, and tesna agree is refused.${res.agentsLink ? `
  To let your agent record your agreement, turn it on: ${res.agentsLink}` : ""}`);
  }
  if (res.ciHint)
    console.log("\nTo prove every pull request in CI, run `tesna init --ci`. Check the setup any time with `tesna doctor`.");
  console.log(`
Next: tell your coding agent what to build. It drafts the stories and test cases in Tesna and gives you a link to approve them.
` + "See what's ready to build with `tesna todo`.");
}
function printCi(ci, res) {
  const would = Boolean(res.would);
  const keyText = res.keyLink ? `  Create the CI key: ${res.keyLink}
  ${STORE_SECRET}` : `  1. Create one in Tesna under Settings > API keys (${res.url})
  2. ${STORE_SECRET}`;
  if (!ci.added && ci.inTheWay) {
    console.log(`
${ci.file} is already there and doesn't run tesna prove for this folder, so init left it alone. Add the action to it yourself (see the README).`);
  } else if (ci.mode === "waiting") {
    const verb = ci.existing ? "update" : "write";
    console.log(ci.timed_out ? `
Not finished: nobody approved the request in time, and its link has expired. Run this again for a new link, then approve that one:
  ${ci.next}` : `
Not finished: Tesna is waiting for a workspace owner or admin to approve it. Approving lets GitHub Actions runs in ${ci.repository} send proof to project ${ci.project} with no CI key.
  Approve: ${ci.approval_url}
Then run this again to ${verb} ${ci.file}:
  ${ci.next}`);
  } else if (ci.mode === "blocked") {
    console.log(`
Not finished: ${ci.message}`);
  } else if (ci.mode === "left") {
    console.log(`
${ci.file} already runs tesna prove, so init left it as it is. When a run is refused, a workspace owner or admin renews the binding code with \`${INIT_CI}\`.`);
  } else if (ci.kept === "key") {
    console.log(`
${ci.file} already runs tesna prove with a CI key, so init left it alone. To switch to keyless CI, delete ${ci.file} and run \`${INIT_CI}\` again.`);
  } else if (ci.updated) {
    console.log(`
Updated ${ci.file}: just the binding code changed. Commit it as it is, push, and open or update a pull request. The code works for one day: if no run uses it by then, run \`${INIT_CI}\` again.`);
  } else if (ci.mode === "keyless" && ci.existing && ci.unused) {
    console.log(`
${ci.file} already runs tesna prove. Tesna has an approval for ${ci.repository} that no run has used yet, and the binding code in the workflow works for one day after it was issued, so nothing changed. Commit and push the workflow. If no run uses the code in time, run \`${INIT_CI}\` again.`);
  } else if (ci.mode === "keyless" && ci.existing) {
    console.log(`
${ci.file} already runs tesna prove, and Tesna already trusts ${ci.repository} for project ${ci.project}, so nothing changed. If runs are still refused as not trusted or as changed owner (the repository was deleted and re-created, or moved to another owner), a workspace owner or admin revokes its entry in Settings > API keys, then run \`${INIT_CI}\` again.`);
  } else if (!ci.added) {
    console.log(`
${ci.file} already runs tesna prove.`);
  } else if (ci.mode === "keyless") {
    console.log(`
Added ${ci.file}: it runs tesna prove on every pull request.
Trusted ${ci.repository} to send proof to project ${ci.project}. No key or secret needed: GitHub vouches for each run.` + (ci.binding === "written" ? `
The workflow holds a one-time binding code that ties it to ${ci.repository} on its first run. Commit the file as it is.` : "") + `
Pull requests from forks get no GitHub identity token, so Tesna prove can't run on them.
Next: commit the workflow, push a branch and open a pull request.`);
  } else if (would) {
    console.log(`
Would add ${ci.file}: it runs tesna prove on every pull request. Without --dry-run, init first asks Tesna to trust this repository, so no CI key is needed when that works.`);
  } else {
    console.log(`
${ci.reason ? `${ci.reason}
` : ""}Added ${ci.file}: it runs tesna prove on every pull request. It needs a CI key:
${keyText}`);
  }
}
function gitOut(args) {
  try {
    return execFileSync2("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}
function repoName() {
  const fromRemote = gitOut(["remote", "get-url", "origin"]).replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:\\]/).pop();
  if (fromRemote)
    return fromRemote;
  const common = gitOut(["rev-parse", "--git-common-dir"]);
  return basename(common ? dirname5(resolve2(common)) : process.cwd());
}
function gitRoot() {
  try {
    return execFileSync2("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
var packagePath = (dir2, root = gitRoot()) => root ? relative2(root, dir2).split(sep).join("/") : "";
async function findConfig() {
  const root = gitRoot();
  for (let dir2 = process.cwd();; dir2 = dirname5(dir2)) {
    const text = await readText(join8(dir2, "tesna.yaml"));
    if (text !== null)
      return { config: parseYaml(text), dir: dir2, sub: packagePath(dir2, root) };
    if (dir2 === root || dirname5(dir2) === dir2)
      return { config: parseYaml(""), dir: process.cwd(), sub: "" };
  }
}
async function projectFromYaml() {
  return (await findConfig()).config.project;
}
function agreement(t) {
  if (t.agreed)
    return `Agreed${t.agreed.by ? ` by ${t.agreed.by}` : ""} ${t.agreed.via === "chat" ? "in the agent's chat" : "in Tesna"} on ${String(t.agreed.at).slice(0, 10)}`;
  if (t.assumed)
    return "Assumed: nobody has agreed it yet";
}
function printStory(story, cases) {
  const s = story.story ?? story;
  console.log(`${s.key ?? ""} ${s.title ?? ""}`.trim());
  if (s.status)
    console.log(`Status: ${s.status}`);
  if (s.description)
    console.log(`
${s.description}`);
  const tests = cases.test_cases ?? cases.tests ?? [];
  console.log(`
Test cases (${tests.length})`);
  tests.forEach((t, i) => {
    console.log(`
${i + 1}. ${t.title}`);
    const agreed = agreement(t);
    if (agreed)
      console.log(`   ${agreed}`);
    if (t.test_key)
      console.log(`   Test key: ${t.test_key}`);
    if (t.preconditions)
      console.log(`   Preconditions: ${t.preconditions}`);
    (t.steps ?? []).forEach((step, n) => console.log(`   ${n + 1}) ${step.action}${step.test_data ? ` [${step.test_data}]` : ""} -> ${step.expected}`));
  });
}
async function testKeys(story, items) {
  const isPoint = (item) => /^\d+$/.test(item);
  if (!items.some(isPoint))
    return items;
  const cases = await callTool("get_story_test_cases", { story_key: story });
  const tests = cases.test_cases ?? cases.tests ?? [];
  return items.map((item) => {
    if (!isPoint(item))
      return item;
    const point = Number(item);
    const keyed = tests.find((t) => t.test_key === item);
    if (keyed && tests[point - 1] && tests[point - 1] !== keyed) {
      throw new CliError(`${item} could mean test case ${point} or the test case whose test key is ${item}. Use the test key of the one you mean, or change the test key ${item} in Tesna.`, EXIT.usage);
    }
    if (keyed)
      return item;
    if (point < 1 || point > tests.length) {
      throw new CliError(`Test case ${item} doesn't exist: ${story} has ${tests.length ? `test cases 1 to ${tests.length}` : "no test cases"}. \`tesna story ${story}\` lists them.`, EXIT.usage);
    }
    const key = tests[point - 1].test_key;
    if (!key)
      throw new CliError(`Test case ${point} of ${story} has no test key. Run \`tesna story ${story}\` first, then use the test key it shows.`, EXIT.failed);
    return key;
  });
}
async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin)
    data += chunk;
  return data;
}
async function run(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      verbose: { type: "boolean" },
      help: { type: "boolean" },
      project: { type: "string" },
      base: { type: "string" },
      hook: { type: "boolean" },
      hooks: { type: "boolean" },
      ci: { type: "boolean" },
      "dry-run": { type: "boolean" },
      repository: { type: "string" },
      keep: { type: "boolean" },
      name: { type: "string" },
      spec: { type: "string" },
      env: { type: "string" },
      html: { type: "string" },
      framework: { type: "string" },
      version: { type: "boolean" }
    }
  });
  const [command, arg] = positionals;
  const json = Boolean(values.json);
  const out = (data, text) => json ? console.log(JSON.stringify(data, null, 2)) : text();
  if (values.version) {
    console.log(package_default.version);
    return EXIT.ok;
  }
  if (!command || command === "help" || values.help && command !== "draft") {
    console.log(HELP);
    return command || values.help ? EXIT.ok : EXIT.usage;
  }
  if ((values.ci || values["dry-run"] || values.repository !== undefined) && command !== "init")
    throw new CliError("--ci, --repository and --dry-run only work with init.", EXIT.usage);
  if (values.repository !== undefined && !values.ci)
    throw new CliError("--repository only works with init --ci.", EXIT.usage);
  if (values.html && command !== "prove")
    throw new CliError("--html only works with prove.", EXIT.usage);
  switch (command) {
    case "login": {
      const res = await login(arg);
      out(res, () => console.log(`Signed in. Token saved to ${res.saved}.`));
      return EXIT.ok;
    }
    case "init": {
      const dryRun = Boolean(values["dry-run"]);
      const res = await init(values.project, json, { hooks: Boolean(values.hooks), ci: Boolean(values.ci), dryRun, name: values.name, repository: values.repository });
      out(res, () => printInit(res));
      return res.ci?.mode === "waiting" || res.ci?.mode === "blocked" ? EXIT.failed : EXIT.ok;
    }
    case "doctor":
      return doctor(json);
    case "todo": {
      const project = values.project ?? await projectFromYaml();
      const res = await callTool("list_todo_stories", project ? { project } : {});
      out(res, () => {
        const stories = res.stories ?? [];
        if (!stories.length)
          console.log("Nothing in To Do.");
        stories.forEach((s) => console.log(`${s.key}  ${s.title}${s.priority && s.priority !== "none" ? `  (${s.priority})` : ""}`));
      });
      return EXIT.ok;
    }
    case "story": {
      if (!arg)
        throw new CliError("Usage: tesna story <KEY>", EXIT.usage);
      const [story, cases] = await Promise.all([
        callTool("get_story_context", { story_key: arg }),
        callTool("get_story_test_cases", { story_key: arg })
      ]);
      out({ ...story, ...cases }, () => printStory(story, cases));
      return EXIT.ok;
    }
    case "start": {
      if (!arg)
        throw new CliError("Usage: tesna start <KEY>", EXIT.usage);
      const res = await callTool("start_story", { story_key: arg });
      out(res, () => console.log(String(res.message ?? `Started ${arg}.`)));
      return EXIT.ok;
    }
    case "link": {
      const file = positionals[2];
      if (!arg || !file)
        throw new CliError("Usage: tesna link <TEST_KEY> <file> [--framework <name>]", EXIT.usage);
      if (!existsSync4(file))
        throw new CliError(`No file ${file}`, EXIT.usage);
      const framework = values.framework ?? frameworkOf((await findConfig()).config.test ?? "");
      if (!framework)
        throw new CliError("Can't tell the test framework: pass --framework, e.g. --framework Playwright", EXIT.usage);
      const path = relative2(gitRoot() ?? process.cwd(), resolve2(file)).split(sep).join("/");
      const res = await callTool("link_automation", { test_key: arg, file_path: path, framework });
      out(res, () => console.log(String(res.message ?? `Linked ${arg} to ${path}.`)));
      return EXIT.ok;
    }
    case "draft": {
      if (values.help || !arg) {
        console.log(DRAFT_HELP);
        return values.help ? EXIT.ok : EXIT.usage;
      }
      const raw = arg === "-" ? await readStdin() : await readText(arg);
      if (raw === null)
        throw new CliError(`Can't read ${arg}`, EXIT.usage);
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new CliError("The draft isn't valid JSON. See `tesna draft --help`.", EXIT.usage);
      }
      if (!payload.project)
        payload.project = await projectFromYaml();
      const res = await callTool("draft_breakdown", payload);
      out(res, () => console.log(`${res.message ?? "Drafted."}
Review: ${res.review_url}
Once it's published, find the stories with \`tesna todo\`.`));
      return EXIT.ok;
    }
    case "agree": {
      const [key, ...rest] = positionals.slice(1);
      if (key && /^\d+$/.test(key))
        throw new CliError("Usage: tesna agree [KEY] [points...]. Start with the story key, e.g. tesna agree CHE-12 1 3", EXIT.usage);
      if (key && values.spec)
        throw new CliError("--spec picks a draft to publish, so it only works without a story key.", EXIT.usage);
      const args = key ? { story_key: key, ...rest.length && { test_keys: await testKeys(key, rest) } } : { project: values.project ?? await projectFromYaml(), spec: values.spec };
      let res;
      try {
        res = await callTool("agree", args);
      } catch (e) {
        if (notSupported(e, "agree"))
          throw new CliError("This Tesna doesn't support agreeing from the chat yet.", EXIT.failed);
        throw e;
      }
      out(res, () => {
        console.log(String(res.message ?? "Agreed."));
        const stories = res.stories ?? [];
        if (!stories.length)
          return;
        console.log(`
${stories.map((s) => `${s.key}  ${s.title}`).join(`
`)}

Next: tesna start ${stories[0].key}`);
      });
      return EXIT.ok;
    }
    case "check": {
      const input = values.hook && !process.stdin.isTTY ? await Promise.race([readStdin(), new Promise((r) => setTimeout(r, 2000, ""))]) : "";
      return check(positionals.slice(1), { base: values.base, project: values.project, json, hook: Boolean(values.hook), input });
    }
    case "prove":
      return prove(positionals.slice(1), values, json);
    case "demo":
      return demo(json, Boolean(values.keep));
    default:
      throw new CliError(`Unknown command "${command}". Run \`tesna --help\`.`, EXIT.usage);
  }
}
async function prove(keys, values, json) {
  const live = progress(process.stderr, !values.verbose);
  try {
    return await proveWith(keys, values, json, live);
  } catch (e) {
    const { dir: dir2 } = await findConfig().catch(() => ({ dir: process.cwd() }));
    await publishStopped(e instanceof Error ? e.message : String(e), process.env, packagePath(dir2));
    throw e;
  } finally {
    live.stop();
  }
}
var DEMO_NEEDS = "The demo needs git and Node 20.9 or newer.";
async function demo(json, keep) {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || major === 20 && minor < 9)
    throw new CliError(`${DEMO_NEEDS} This is Node ${process.versions.node}.`, EXIT.failed);
  const live = progress(process.stderr);
  const cwd = process.cwd();
  const env = { ...process.env };
  const root = await mkdtemp3(join8(tmpdir3(), "tesna-demo-"));
  const dir2 = join8(root, "repo");
  const interrupted = () => {
    rmSync(root, { recursive: true, force: true });
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  let kept = false;
  try {
    for (const name of Object.keys(process.env))
      if (name.startsWith("GIT_"))
        delete process.env[name];
    Object.assign(process.env, { TMPDIR: root, TMP: root, TEMP: root, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: devNull });
    const repo = await createDemo(dir2);
    process.chdir(dir2);
    const plan = { project: "DEMO", sub: "", config: { test: repo.test }, local: true, cases: async () => ({ stories: [DEMO_STORY], cases: repo.cases }) };
    const { verdicts } = await proveRun(plan, { base: repo.base }, json, live);
    const good = verdicts.map((v) => v.verdict).join() === DEMO_VERDICTS;
    if (good && !json) {
      console.log(`
That was a sample change, a SAVE10 discount code, proved on your machine.
` + `proven: failed before the change, passes after it. guard: must keep passing.
` + `proves nothing: passes without the change too. That row is on purpose, and the demo exits 0.
` + "Try it on your own project: npx @tesna-dev/cli init");
    }
    if (keep) {
      (json ? console.error : console.log)(`
Kept the demo repository: ${dir2}`);
      kept = true;
    }
    if (good)
      return EXIT.ok;
    if (!json)
      throw new CliError(`The demo didn't give the three verdicts it should. ${DEMO_NEEDS}`, EXIT.failed);
    console.error(`tesna: The demo didn't give the three verdicts it should. ${DEMO_NEEDS}`);
    return EXIT.failed;
  } catch (e) {
    if (e instanceof CliError)
      throw e;
    throw new CliError(`The demo couldn't run: ${String(e instanceof Error ? e.message : e).split(`
`)[0]}
${DEMO_NEEDS}`, EXIT.failed);
  } finally {
    process.off("SIGINT", interrupted);
    live.stop();
    process.chdir(cwd);
    for (const name of Object.keys(process.env))
      if (!(name in env))
        delete process.env[name];
    Object.assign(process.env, env);
    if (!kept)
      await rm4(root, { recursive: true, force: true });
  }
}
async function preflight() {
  const res = await request("/api/v1/projects", {}, { keyless: true });
  if (res.ok)
    return;
  const detail = errorText(await res.json().catch(() => ({})));
  const sent = res.status === 401 || res.status === 403;
  throw new CliError(sent ? `Tesna refused the credentials this run sends before any test ran (it answered ${res.status}${detail ? `: ${detail}` : ""}).` : `Tesna answered ${res.status} to the first check, before any test ran${detail ? `: ${detail}` : ""}.`, EXIT.failed);
}
async function proveWith(keys, values, json, live) {
  const { config, sub } = await findConfig();
  const project = values.project ?? config.project;
  if (!project)
    throw new CliError("No project. Run `tesna init` first.", EXIT.usage);
  if (!config.test) {
    throw new CliError("tesna.yaml has no test command. Run `tesna init` to detect it, or add one with {files} for the test files and {junit} for a JUnit report, e.g.\n" + TEST_EXAMPLES, EXIT.usage);
  }
  await preflight();
  const plan = {
    project,
    sub,
    config: { ...config, test: config.test },
    cases: async (refs) => {
      const stories = keys.length ? keys.map((k) => k.toUpperCase()) : storyKeys(refs, project);
      if (!stories.length) {
        throw new CliError(`No story to prove. Pass keys (tesna prove ${project}-12), or name the story in the branch or a commit.`, EXIT.usage);
      }
      const cases = [];
      for (const story of stories) {
        const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/test-cases`, {}, { keyless: true });
        const body = await res.json().catch(() => ({}));
        if (!res.ok)
          throw new CliError(`${story}: ${failureText2(body, res.status)}`, EXIT.failed);
        for (const t of body.test_cases ?? []) {
          cases.push({ story, story_title: body.title, title: t.title, test_key: t.test_key, guard: t.guard, assumed: t.assumed });
        }
      }
      return { stories, cases };
    }
  };
  return (await proveRun(plan, values, json, live)).ok ? EXIT.ok : EXIT.failed;
}
async function proveRun(plan, values, json, live) {
  const say = json ? () => {} : live.set;
  const { project, sub, config, local } = plan;
  say("Setting up checkouts of the base commit and of yours");
  let proof;
  try {
    proof = await proveCommit({
      base: values.base,
      sub,
      template: config.test,
      tests: globToRegex(config.tests ?? DEFAULT_TESTS),
      install: config.install,
      quiet: json || !values.verbose,
      cases: plan.cases,
      rerun: !local,
      onPhase: say
    });
  } catch (e) {
    throw e instanceof CliError ? e : new CliError(e instanceof Error ? e.message : String(e), EXIT.usage);
  }
  const { stories: wanted, cases } = proof.planned;
  const verdicts = withFailures(settle(judge(cases, proof.before, proof.after), proof.reruns), proof.failures, proof.baseFailures);
  const automated = verdicts.filter((v) => v.verdict !== "not_automated");
  const reportable = automated.filter((v) => v.after && v.after !== "missing");
  const ok = passes(verdicts);
  const token = local ? undefined : (await settings()).token;
  const commit = !local && prHeadSha() || proof.head;
  const envName = values.env ?? config.env ?? "Web";
  let uploaded;
  const canUpload = Boolean((token?.startsWith("tsn_") || !local && !token && oidcAvailable()) && reportable.length);
  if (canUpload) {
    say("Sending the results to Tesna");
    const query = new URLSearchParams({ project, env: envName, sha: commit });
    const rows = reportable.map((v) => ({
      key: v.test_key,
      status: v.after === "errored" ? "failed" : isOk(v) || v.after !== "passed" ? v.after : "skipped",
      message: isOk(v) ? undefined : `tesna prove: ${labelOf(v)}${v.runs ? ` (${runCounts(v)})` : ""}`,
      proof: v.verdict,
      fallback: v.after === "passed" ? "no_baseline" : "fails"
    }));
    const send = (older) => request(`/api/v1/runs/ingest?${query}`, {
      method: "POST",
      body: JSON.stringify({ results: rows.map(({ fallback, ...row }) => older && row.proof === "flaky" ? { ...row, proof: fallback } : row) })
    }, { keyless: true });
    let res = await send(false);
    let body = await res.json().catch(() => ({}));
    if (res.status === 400 && /proof/i.test(JSON.stringify(body.error ?? "")) && rows.some((r) => r.proof === "flaky")) {
      res = await send(true);
      body = await res.json().catch(() => ({}));
    }
    if (!res.ok)
      throw new CliError(`Tesna didn't accept the results: ${failureText2(body, res.status)}`, EXIT.failed);
    uploaded = body.matched ?? 0;
  }
  const flags = [...tamperFlags(proof.testDiff, cases.map((c) => c.test_key)), ...workflowFlags(proof.workflows), ...configFlags(proof.configs)];
  const result = { commit, base: proof.mergeBase, stories: wanted, ok, uploaded, verdicts, flags: flags.length ? flags : undefined, notes: proof.notes.length ? proof.notes : undefined };
  if (values.html) {
    await mkdir5(dirname5(resolve2(values.html)), { recursive: true });
    await writeFile5(values.html, renderHtmlReport(result, { sub, env: envName }));
  }
  if (!local && canUpload && process.env.TESNA_ARTIFACT !== "false") {
    for (const story of wanted) {
      const storyVerdicts = verdicts.filter((v) => v.story === story);
      if (!storyVerdicts.length)
        continue;
      const storyResult = { ...result, stories: [story], verdicts: storyVerdicts, ok: passes(storyVerdicts) };
      try {
        const res = await request(`/api/v1/stories/${encodeURIComponent(story)}/artifacts`, {
          method: "POST",
          body: JSON.stringify({
            identifier: artifactIdentifier(sub),
            title: sub ? `Tesna prove HTML report (${sub})` : "Tesna prove HTML report",
            kind: "embedded_html",
            body: renderHtmlReport(storyResult, { sub, env: envName }),
            .../^[0-9a-f]{7,40}$/i.test(commit) ? { commit_sha: commit } : {},
            proof: overallProof(storyVerdicts),
            environment: envName
          })
        }, { keyless: true });
        if (!res.ok && res.status !== 404) {
          const err = (await res.json().catch(() => ({}))).error;
          process.stderr.write(`tesna: couldn't upload HTML artifact for ${story}: ${failureText2({ error: err }, res.status)}
`);
        }
      } catch (e) {
        process.stderr.write(`tesna: couldn't upload HTML artifact for ${story}: ${e instanceof Error ? e.message : e}
`);
      }
    }
  }
  const count = (kind) => verdicts.filter((v) => v.verdict === kind).length;
  if (!local && process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(result));
  if (!local && process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `proven=${count("proven")}
total=${verdicts.length - count("guard")}
assumed=${verdicts.filter((v) => v.assumed).length}
guards=${count("guard")}
uploaded=${uploaded ?? 0}
commit=${commit}
`);
  }
  live.stop();
  if (json)
    console.log(JSON.stringify(result, null, 2));
  else {
    console.log(renderReport(result, { color: useColor(process.stdout), width: process.stdout.columns || 80 }));
    if (uploaded !== undefined)
      console.log(`
Uploaded ${uploaded} results for ${commit.slice(0, 7)}.`);
    else if (token?.startsWith("tsp_"))
      console.log(`
Results are recorded when this runs in CI with a CI key (tsn_).`);
  }
  if (!local)
    await publish(result, { ...process.env, TESNA_ENV: envName }, sub);
  return result;
}

// src/bin.ts
run(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
  if (e instanceof CliError) {
    if (process.argv.includes("--json"))
      console.log(JSON.stringify({ error: e.message, code: e.code }));
    else
      console.error(`tesna: ${e.message}`);
    process.exit(e.code);
  }
  if (e instanceof TypeError && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS")) {
    console.error(`tesna: ${e.message}`);
    process.exit(EXIT.usage);
  }
  console.error(e);
  process.exit(EXIT.failed);
});
