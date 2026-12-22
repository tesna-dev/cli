import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJUnit } from "../../../src/prove.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const MUTATIONS: { breaks: string; file: string; from: string; to: string; by?: string }[] = [
  { breaks: "an app that did not answer counts as a failed check", file: "src/prove.ts", from: "UNREACHABLE.test(error.text)", to: "false" },
  { breaks: "an app that did not answer, written as a failure, counts as a failed check", file: "src/prove.ts", from: " || REFUSED.test(failure.text)", to: "" },
  { breaks: "WebKit's refused connection on Linux and Windows, written as a failure, counts as a failed check", file: "src/prove.ts", from: "page\\.goto: Could(?: not|n't) connect/", to: "page\\.goto: Could not connect to (?:the )?server/" },
  { breaks: "WebKit's refused connection on Windows, written as an error, counts as a failed check", file: "src/prove.ts", from: "Could(?: not|n't) connect to (?:the )?server/i", to: "Could not connect to (?:the )?server/i" },
  { breaks: "an assertion that mentions a refused connection counts as an app that did not answer", file: "src/prove.ts", from: "REFUSED.test(failure.text)", to: "UNREACHABLE.test(failure.text)" },
  { breaks: "a step that ran out of time in e2e counts as a failed check", file: "src/prove.ts", from: "STEP_TIMEOUT|", to: "" },
  { breaks: "a step e2e's model could not judge counts as a failed check", file: "src/prove.ts", from: "rules.noVerdict?.test(entry!.type)", to: "false" },
  { breaks: "an error before the change counts as proof", file: "src/prove.ts", from: 'b === "failed" ? "proven"', to: 'b === "failed" || b === "errored" ? "proven"' },
  { breaks: "the last target decides, not the worst (find)", file: "src/prove.ts", from: "found = worse(found, outcome);", to: "found = outcome;" },
  { breaks: "the last target decides, not the worst (parseJUnit)", file: "src/prove.ts", from: "results.set(key, worse(results.get(key), outcome));", to: "results.set(key, outcome);" },
  { breaks: "a guard is judged before its failure", file: "src/prove.ts", from: 'b === "failed" ? "proven" : c.guard ? "guard" : ', to: 'c.guard ? "guard" : b === "failed" ? "proven" : ' },
  { breaks: "the guard branch is dropped", file: "src/prove.ts", from: 'c.guard ? "guard" : ', to: "" },
  { breaks: "an error with the change is not a failure", file: "src/prove.ts", from: 'if (a === "failed" || a === "errored")', to: 'if (a === "failed")' },
  { breaks: "a skipped test with the change counts as run", file: "src/prove.ts", from: 'if (a === "missing" || a === "skipped")', to: 'if (a === "missing")' },
  { breaks: "one unit runner in the command makes every error a no-run", file: "src/prove.ts", from: "found.every((r) => r.errorIsNoRun)", to: "found.some((r) => r.errorIsNoRun)" },
  { breaks: "withFailures rewrites a verdict", file: "src/prove.ts", from: "if (erroredBefore) return { ...v, ...(advice", to: 'if (erroredBefore) return { ...v, verdict: "proven", ...(advice' },
  { breaks: "isOk accepts any verdict but fails", file: "src/prove.ts", from: 'v.verdict === "proven" || v.verdict === "guard"', to: 'v.verdict !== "fails"' },
  { breaks: "the upload sends the head outcome as the status", file: "src/cli.ts", from: 'isOk(v) || v.after !== "passed" ? v.after : "skipped"', to: "v.after" },
  { breaks: "the upload sends the head outcome as the proof", file: "src/cli.ts", from: "proof: v.verdict as string,", to: "proof: v.after," },
  { breaks: "prove exits 0 when any test case is OK", file: "src/prove.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "verdicts.some(isOk)" },
  { breaks: "prove leaves test cases without a test out of the exit code", file: "src/prove.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: 'verdicts.some((v) => v.verdict !== "not_automated") && verdicts.every((v) => isOk(v) || v.verdict === "not_automated")' },
  { breaks: "assumed test cases count as agreed", file: "src/prove.ts", from: "const agreed = verdicts.filter((v) => !v.assumed);", to: "const agreed = verdicts;" },
  { breaks: "the agreed total includes assumed test cases", file: "src/prove.ts", from: 'total: agreed.length - n(agreed, "guard"),', to: 'total: verdicts.length - n(agreed, "guard"),' },
  { breaks: "no summary counts the assumed test cases", file: "src/prove.ts", from: "assumed: assumed.length,", to: "assumed: 0," },
  { breaks: "the agree command leaves out the story", file: "src/prove.ts", from: ".map((s) => `tesna agree ${s}`)", to: ".map(() => `tesna agree`)" },
  { breaks: "the comment says 0 of 0 when every test case is assumed", file: "src/prove.ts", from: "const headline = t.total || !t.assumed ?", to: "const headline = true ?" },
  { breaks: "the comment table does not mark assumed rows", file: "src/prove.ts", from: '${v.assumed ? " (assumed, not agreed yet)" : ""}', to: "" },
  { breaks: "an assumed test case is judged as not automated", file: "src/prove.ts", from: 'if (!c.test_key) return { ...c, verdict: "not_automated" };', to: 'if (!c.test_key || c.assumed) return { ...c, verdict: "not_automated" };' },
  { breaks: "the terminal says 0 of 0 when every test case is assumed", file: "src/report.ts", from: 't.total || !t.assumed ? `', to: 'true ? `' },
  { breaks: "the terminal does not say how many are assumed", file: "src/report.ts", from: "if (t.assumed) lines.push(assumedNote(t));", to: "" },
  { breaks: "the terminal does not mark assumed rows", file: "src/report.ts", from: '${v.assumed ? " (assumed)" : ""}', to: "" },
  { breaks: "the commit status does not say how many are assumed", file: "src/github.ts", from: "t.assumed && `${t.assumed} assumed, not agreed yet`", to: "false" },
  { breaks: "the commit status says 0 of 0 when every test case is assumed", file: "src/github.ts", from: "const head = t.total || !t.assumed ?", to: "const head = true ?" },
  { breaks: "problems are counted over the agreed test cases only", file: "src/prove.ts", from: 'problems: PROBLEMS.filter((k) => n(verdicts, k)).map((kind) => ({ kind, count: n(verdicts, kind), text: text(kind, n(verdicts, kind)) })),', to: 'problems: PROBLEMS.filter((k) => n(agreed, k)).map((kind) => ({ kind, count: n(agreed, kind), text: text(kind, n(agreed, kind)) })),' },
  { breaks: "the comment's headline leaves out what is red", file: "src/prove.ts", from: '${t.problems.map((p) => ` · ${p.text}`).join("")}', to: "" },
  { breaks: "the comment says no test case is agreed when only guards are", file: "src/prove.ts", from: 't.agreed ? "No agreed test cases to prove yet" : "No agreed test cases yet"', to: '"No agreed test cases yet"' },
  { breaks: "the comment puts every agree command in one code span", file: "src/prove.ts", from: "list(t.agree.map((c) => `${quote}${c}${quote}`))", to: "`${quote}${list(t.agree)}${quote}`" },
  { breaks: "the status says failed before, pass after on a run that is red", file: "src/github.ts", from: "t.total && passes(r.verdicts) ?", to: "t.total ?" },
  { breaks: "the status says no test is agreed when only guards are", file: "src/github.ts", from: 't.agreed ? "No agreed tests to prove yet" : "No agreed tests yet"', to: '"No agreed tests yet"' },
  { breaks: "the terminal says failed before your change, pass with it on a run that is red", file: "src/report.ts", from: '${(t.problems.length && t.assumed) || t.unagreed.length ? "" : ": failed before your change, pass with it"}', to: ": failed before your change, pass with it" },
  { breaks: "the terminal gives no Next advice when an assumed test case is red", file: "src/report.ts", from: "if (t.problems.length) {", to: "if (t.problems.length && !t.assumed) {" },
  { breaks: "assumed never reaches the verdict", file: "src/cli.ts", from: "guard: t.guard, assumed: t.assumed", to: "guard: t.guard" },
  { breaks: "the upload leaves out assumed test cases", file: "src/cli.ts", from: 'const reportable = automated.filter((v) => v.after && v.after !== "missing");', to: 'const reportable = automated.filter((v) => v.after && v.after !== "missing" && !v.assumed);' },
  { breaks: "prove exits 0 when only an assumed test case fails", file: "src/prove.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "verdicts.length > 0 && verdicts.filter((v) => !v.assumed).every(isOk)" },
  { breaks: "prove exits 0 when a story rests on assumed test cases alone", file: "src/prove.ts", from: " && !tally(verdicts).unagreed.length", to: "" },
  { breaks: "an agreed guard is enough for a story with assumed test cases", file: "src/prove.ts", from: 'v.story === s && v.verdict !== "guard"', to: "v.story === s" },
  { breaks: "an agreed test case of one story counts for another story's assumed ones", file: "src/prove.ts", from: 'v.story === s && v.verdict !== "guard"', to: 'v.verdict !== "guard"' },
  { breaks: "no report names the story that rests on assumed test cases alone", file: "src/prove.ts", from: "list(t.unagreed)", to: '"A story"' },
  { breaks: "the status does not say to agree a story that rests on assumed test cases alone", file: "src/github.ts", from: "!t.problems.length && t.unagreed.length && ", to: "false && " },
  { breaks: "the terminal says failed before your change, pass with it when a story rests on assumed test cases alone", file: "src/report.ts", from: "(t.problems.length && t.assumed) || t.unagreed.length", to: "t.problems.length && t.assumed" },
  { breaks: "the HTML report, and the verdict uploaded with it, say proven when a story rests on assumed test cases alone", file: "src/html-report.ts", from: "  if (tally(verdicts).unagreed.length) return undefined;\n", to: "", by: "test/html-report.test.ts" },
  { breaks: "the HTML report uploaded for one story says how the whole run went", file: "src/cli.ts", from: ", ok: passes(storyVerdicts) }", to: " }", by: "test/cli.test.ts" },
  { breaks: "a run that stops early in a package sets the status of the whole repository", file: "src/cli.ts", from: "String(e), process.env, packagePath(dir));", to: "String(e), process.env);", by: "test/cli.test.ts" },
  { breaks: "a package without a tesna.yaml reports under the repository's name", file: "src/cli.ts", from: "String(e), process.env, packagePath(dir));", to: "String(e), process.env, (await findConfig()).sub);", by: "test/cli.test.ts" },
  { breaks: "the public status of a stopped run shows an address that is not TESNA_URL", file: "src/github.ts", from: '.replace(/\\w+:\\/\\/\\S*[^\\s.,;:)\'"`]/g, "[address]")', to: "", by: "test/github.test.ts" },
  { breaks: "the public status of a stopped run shows a TESNA_URL that is not written as an address", file: "src/github.ts", from: 'own ? reason.replaceAll(own, "[address]") : reason', to: "reason", by: "test/github.test.ts" },
  { breaks: "the public status of a git failure shows the command", file: "src/github.ts", from: 'line.startsWith("Command failed: ")', to: "false", by: "test/github.test.ts" },
  { breaks: "a pull request run that stops before it has verdicts sets no status", file: "src/cli.ts", from: "await publishStopped(e instanceof Error ? e.message : String(e), process.env, packagePath(dir));", to: "", by: "test/cli.test.ts" },
  { breaks: "a rerun that differs before the change does not make a case flaky", file: "src/prove.ts", from: "if (steady(runs.before) && steady(runs.after))", to: "if (steady(runs.after))" },
  { breaks: "a rerun that differs with the change does not make a case flaky", file: "src/prove.ts", from: "if (steady(runs.before) && steady(runs.after))", to: "if (steady(runs.before))" },
  { breaks: "a flaky case reads as proven", file: "src/prove.ts", from: 'return { ...v, verdict: "flaky", before', to: 'return { ...v, verdict: "proven", before' },
  { breaks: "a flaky case keeps the first head outcome, so it can read passed", file: "src/prove.ts", from: "after: worst(runs.after), runs, message", to: "after: v.after, runs, message" },
  { breaks: "a rerun that did not report counts as steady", file: "src/prove.ts", from: '?? ("missing" as const))];', to: '?? first!)];' },
  { breaks: "no test case is rerun", file: "src/prove.ts", from: "const candidates = opts.rerun ? judge(", to: "const candidates = false ? judge(" },
  { breaks: "the rerun count is zero", file: "src/prove.ts", from: "export const RERUNS = 2;", to: "export const RERUNS = 0;" },
  { breaks: "every verdict is a rerun candidate, guards included", file: "src/prove.ts", from: '.filter((v) => v.verdict === "proven") : [];', to: '.filter((v) => v.verdict !== "not_automated") : [];', by: "test/airtight.test.ts" },
  { breaks: "flaky is not counted as a problem", file: "src/prove.ts", from: 'const PROBLEMS = ["proves_nothing", "flaky", ', to: 'const PROBLEMS = ["proves_nothing", ' },
  { breaks: "a flaky case is treated as OK", file: "src/prove.ts", from: 'v.verdict === "proven" || v.verdict === "guard"', to: 'v.verdict === "proven" || v.verdict === "guard" || v.verdict === "flaky"' },
  { breaks: "the fallback proof for a flaky case with a passing head is fails", file: "src/cli.ts", from: 'fallback: v.after === "passed" ? "no_baseline" : "fails"', to: 'fallback: "fails"' },
  { breaks: "the fallback proof for a flaky case with a failing head is no_baseline", file: "src/cli.ts", from: 'fallback: v.after === "passed" ? "no_baseline" : "fails"', to: 'fallback: "no_baseline"' },
  { breaks: "the fallback proof for a flaky case is proven", file: "src/cli.ts", from: 'fallback: v.after === "passed" ? "no_baseline" : "fails"', to: 'fallback: "proven"' },
  { breaks: "the upload is never resent when the server does not know flaky", file: "src/cli.ts", from: 'if (res.status === 400 && /proof/i.test(', to: 'if (false && /proof/i.test(' },
  { breaks: "the upload is resent for any 400", file: "src/cli.ts", from: 'if (res.status === 400 && /proof/i.test(JSON.stringify(body.error ?? ""))', to: 'if (res.status === 400', by: "test/airtight.test.ts" },
  { breaks: "pytest errors count as failures again", file: "src/prove.ts", from: '{ word: "pytest", name: "pytest", errorIsNoRun: true }', to: '{ word: "pytest", name: "pytest" }' },
  { breaks: "an error that no runner reads counts as a failed check again", file: "src/prove.ts", from: "return read ?? fallback;", to: 'return read ?? "failed";' },
  { breaks: "a failure with no facts and no reader reads as a crash", file: "src/prove.ts", from: "return read ?? fallback;", to: 'return read ?? "errored";' },
  { breaks: "the facts of a test are ignored", file: "src/prove.ts", from: "if (seen) {", to: "if (false) {" },
  { breaks: "any fact reads as a failed check", file: "src/prove.ts", from: 'if (seen.every(([ran, raised, loaded]) => ran && raised && loaded)) return "failed";', to: 'return "failed";' },
  { breaks: "a body that passed and a hook that failed after it reads as a failed check", file: "src/prove.ts", from: "seen.every(([ran, raised, loaded]) => ran && raised && loaded)", to: "seen.every(([ran, , loaded]) => ran && loaded)" },
  { breaks: "an error before the body is a failed check when something outside the hooks also raised", file: "src/prove.ts", from: "seen.every(([ran, raised, loaded]) => ran && raised && loaded)", to: "seen.every(([, raised, loaded]) => raised && loaded)" },
  { breaks: "one attempt that failed in the body is enough for a failed check", file: "src/prove.ts", from: "seen.every(([ran, raised, loaded]) => ran && raised && loaded)", to: "seen.some(([ran, raised, loaded]) => ran && raised && loaded)" },
  { breaks: "the project is not part of the key a test is looked up by", file: "src/prove.ts", from: 'rules.facts.get([host, attr(m[1], "classname"), reported].join(SEP))', to: 'rules.facts.get(["", attr(m[1], "classname"), reported].join(SEP))' },
  { breaks: "a test named with the project in front is not found in the facts", file: "src/prove.ts", from: "(host && reported.startsWith(`[${host}] `) ?", to: "(false ?", by: "test/runners.test.ts" },
  { breaks: "a Playwright failure with no facts counts as a failed check", file: "src/prove.ts", from: 'PLAYWRIGHT_HEADER.test(inner.trim().split("\\n")[0]) ?', to: "false ?" },
  { breaks: "a pytest failure that starts in a hook counts as a failed check", file: "src/prove.ts", from: 'return starts === name.replace(/\\[[\\s\\S]*$/, "") ? "failed" : "errored";', to: 'return "failed";' },
  { breaks: "a pytest failure that starts in the test counts as a crash", file: "src/prove.ts", from: 'return starts === name.replace(/\\[[\\s\\S]*$/, "") ? "failed" : "errored";', to: 'return "errored";' },
  { breaks: "a parametrised pytest test is compared with its id", file: "src/prove.ts", from: 'name.replace(/\\[[\\s\\S]*$/, "")', to: "name" },
  { breaks: "a pytest failure with no traceback entry to read counts as a failed check", file: "src/prove.ts", from: "if (starts === undefined) return { advice: ADVICE.pytest };", to: 'if (starts === undefined) return "failed";' },
  { breaks: "a pytest import that cannot resolve inside the test counts as a failed check", file: "src/prove.ts", from: "if (IMPORT.test(message.trim()) || SYNTAX.test(message)) return \"errored\";", to: "" },
  { breaks: "a pytest SyntaxError counts as a failed check", file: "src/prove.ts", from: "IMPORT.test(message.trim()) || SYNTAX.test(message)", to: "IMPORT.test(message.trim())", by: "test/runners.test.ts" },
  { breaks: "a run again that sets its own Playwright retries keeps them", file: "src/prove.ts", from: '.replace(/\\s--retries(?:=\\S+|\\s+[^\\s-]\\S*)/g, "")', to: "", by: "test/rerun.test.ts" },
  { breaks: "a run again does not reach Playwright named with a version", file: "src/prove.ts", from: "playwright(?:@[\\w.^~<>=*-]+)? test", to: "playwright test", by: "test/rerun.test.ts" },
  { breaks: "the traceback style is not forced for pytest", file: "src/prove.ts", from: '        PYTEST_ADDOPTS: [process.env.PYTEST_ADDOPTS, "--tb=short"].filter(Boolean).join(" "),\n', to: "", by: "test/proven-end-to-end.test.ts" },
  { breaks: "the pytest options already in the environment are dropped", file: "src/prove.ts", from: "[process.env.PYTEST_ADDOPTS, \"--tb=short\"]", to: '["--tb=short"]', by: "test/proven-end-to-end.test.ts" },
  { breaks: "a --tb in the pytest command keeps its style", file: "src/prove.ts", from: 'template.replace(PYTEST_TB, "--tb=short")', to: "template", by: "test/runners.test.ts" },
  { breaks: "Playwright does not get the reporter", file: "src/prove.ts", from: '        PW_TEST_REPORTER: join(scratch, "reporter.cjs"),\n', to: "", by: "test/proven-end-to-end.test.ts" },
  { breaks: "the facts file is never read", file: "src/prove.ts", from: 'const facts = factsFile ? await readFile(factsFile, "utf8").then(parseFacts, () => undefined) : undefined;', to: "const facts = undefined;", by: "test/proven-end-to-end.test.ts" },
  { breaks: "the reporter's folder is left behind", file: "src/prove.ts", from: "if (scratch) await rm(scratch, { recursive: true, force: true });", to: "", by: "test/prove.test.ts" },
  { breaks: "when test files changed the runs again do not use all of them", file: "src/prove.ts", from: "if (changed.length) return { files: changed,", to: "if (false) return { files: changed,", by: "test/rerun.test.ts" },
  { breaks: "a # inside a command hides a Tesna workflow", file: "src/prove.ts", from: 'text.replace(/^\\s*#.*$/gm, "")', to: 'text.replace(/(^|\\s)#.*$/gm, "$1")', by: "test/rerun.test.ts" },
  { breaks: "the reporter does not tell an unfinished hook step from a finished one", file: "src/playwright-reporter.ts", from: " && within(units).every((s) => s.duration >= 0)", to: "", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter ignores errors inside the hooks before the body", file: "src/playwright-reporter.ts", from: "&& !within([before]).some((s) => s.error)", to: "", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter counts an error in a hook as an error from the body", file: "src/playwright-reporter.ts", from: "!owned.some((o) => same(o, e))", to: "true", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter counts only errors the steps do not show as the body's", file: "src/playwright-reporter.ts", from: "const owned = within(units)", to: "const owned = within(result.steps)", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter compares errors by message only", file: "src/playwright-reporter.ts", from: "a.message === b.message && a.stack === b.stack", to: "true", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter treats a test with no Before Hooks step as one that ran", file: "src/playwright-reporter.ts", from: "const ran = !!before && ", to: "const ran = !before || ", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter keeps only the last attempt of a test", file: "src/playwright-reporter.ts", from: "(this.seen[key] ??= []).push([ran, raised, up]);", to: "this.seen[key] = [[ran, raised, up]];", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter ignores an error thrown outside any test code while the test ran", file: "src/playwright-reporter.ts", from: "!stray && ", to: "", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter trusts a worker it never saw start", file: "src/playwright-reporter.ts", from: "push([ran, raised, up])", to: "push([ran, raised, true])", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter takes a note from another process for the test's", file: "src/playwright-reporter.ts", from: "lines.slice(at + 1).filter((l) => l[1] === lines[at][1])", to: "lines.slice(at + 1)", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter does not end an attempt at the next test's start", file: "src/playwright-reporter.ts", from: "const end = mine.findIndex((l) => l[0] === \"b\");", to: "const end = -1;", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter uses the first test start for every attempt", file: "src/playwright-reporter.ts", from: "begins[nth - 1]", to: "begins[0]", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter takes a test start from any run, not its own", file: "src/playwright-reporter.ts", from: "Number(l[2]) === PID", to: "true", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter takes a test start for another test's", file: "src/playwright-reporter.ts", from: "l.slice(3).join(\" \") === id", to: "true", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter reads the notes file from the environment at the end of the test", file: "src/playwright-reporter.ts", from: "noted(this.notes)", to: "noted(process.env.TESNA_PLAYWRIGHT_UNHANDLED)", by: "test/playwright-reporter.test.ts" },
  { breaks: "the reporter reads where to write from the environment at the end of the run", file: "src/playwright-reporter.ts", from: "if (this.facts) writeFileSync(this.facts,", to: "if (process.env.TESNA_PLAYWRIGHT_FACTS) writeFileSync(process.env.TESNA_PLAYWRIGHT_FACTS,", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload does not note an uncaught exception", file: "src/preload.cjs", from: "  on.call(process, \"uncaughtExceptionMonitor\", seen);\n", to: "", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload does not note an unhandled rejection", file: "src/preload.cjs", from: "listener !== seen && !has(listeners.call(process, event), seen)) on.call(process, event, seen);", to: "listener !== seen && false) on.call(process, event, seen);", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload keeps its rejection listener after the others are gone, so a rejection nobody handles is swallowed", file: "src/preload.cjs", from: "if (rest.length === 1 && rest[0] === seen) removeListener.call(process, event, seen);", to: "", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload listens for rejections before anyone else does, so a rejection nobody handles is swallowed", file: "src/preload.cjs", from: "  on.call(process, \"newListener\", (event, listener) => {", to: "  on.call(process, \"unhandledRejection\", seen);\n  on.call(process, \"newListener\", (event, listener) => {", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload adds a second rejection listener of its own for every listener added", file: "src/preload.cjs", from: "listener !== seen && !has(listeners.call(process, event), seen)", to: "listener !== seen", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload checks for its listener with a built-in a test can replace", file: "src/preload.cjs", from: "!has(listeners.call(process, event), seen)", to: "!process.listeners(event).includes(seen)", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload acts in a process with no IPC channel", file: "src/preload.cjs", from: "if (typeof process.send === \"function\") {", to: "if (true) {", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload never notes that a test began", file: "src/preload.cjs", from: "write(\"b \" + pid + \" \" + ppid + \" \" + call.params.testId + \"\\n\");", to: "0;", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload notes a test's start without the process that started it", file: "src/preload.cjs", from: "write(\"b \" + pid + \" \" + ppid + \" \"", to: "write(\"b \" + pid + \" \" + 0 + \" \"", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload swallows what the worker sends to the runner", file: "src/preload.cjs", from: "return send.apply(this, arguments);", to: "return true;", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload reads where to write from the environment at the time of the note", file: "src/preload.cjs", from: "const fd = openSync(file, \"a\");", to: "const fd = openSync(process.env.TESNA_PLAYWRIGHT_UNHANDLED, \"a\");", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload reads the process id at the time of the note", file: "src/preload.cjs", from: "write(\"n \" + pid + \"\\n\")", to: "write(\"n \" + process.pid + \"\\n\")", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload looks up the file write at the time of the note", file: "src/preload.cjs", from: "const fd = openSync(file, \"a\");", to: "const fd = require(\"node:fs\").openSync(file, \"a\");", by: "test/playwright-reporter.test.ts" },
  { breaks: "the preload ends a process when an uncaught exception cannot be written to its notes", file: "src/preload.cjs", from: "    } catch {}\n  };\n  const has", to: "    } catch (e) {\n      throw e;\n    }\n  };\n  const has", by: "test/playwright-reporter.test.ts" },
  { breaks: "a worker that never saw a test start is told the wrong thing", file: "src/prove.ts", from: "rules.scriptMissing ? ADVICE.scriptMissing : seen.some(([, , loaded]) => !loaded) ? ADVICE.preload : ADVICE.playwright;", to: "ADVICE.playwright;", by: "test/proven-end-to-end.test.ts" },
  { breaks: "a missing script file is blamed on NODE_OPTIONS", file: "src/prove.ts", from: "rules.scriptMissing ? ADVICE.scriptMissing : ", to: "", by: "test/runners.test.ts" },
  { breaks: "a script file that is missing is not known to the run", file: "src/prove.ts", from: "rulesFor(template, facts, !existsSync(preload))", to: "rulesFor(template, facts)", by: "test/prove.test.ts" },
  { breaks: "a double quote in the script's path ends the value of NODE_OPTIONS early", file: "src/prove.ts", from: "preload.replace(/[\\\\\"]/g, \"\\\\$&\")", to: "preload.replace(/[\\\\]/g, \"\\\\$&\")", by: "test/prove.test.ts" },
  { breaks: "a script that is missing is still put into NODE_OPTIONS", file: "src/prove.ts", from: "existsSync(preload) ? [current,", to: "true ? [current,", by: "test/prove.test.ts" },
  { breaks: "Tesna's script is not put into the run's NODE_OPTIONS", file: "src/prove.ts", from: "env.NODE_OPTIONS = withPreload(process.env.NODE_OPTIONS, preload);", to: "", by: "test/prove.test.ts" },
  { breaks: "the user's own NODE_OPTIONS is dropped when Tesna adds its script", file: "src/prove.ts", from: "[current, `--require", to: "[`--require", by: "test/prove.test.ts" },
  { breaks: "the Stop hook's run is changed like a prove run", file: "src/check.ts", from: ', join(dir, "junit.xml"), { classify: false });', to: ', join(dir, "junit.xml"));', by: "test/check.test.ts" },
  { breaks: "a run for the Stop hook still gets the reporter", file: "src/prove.ts", from: "const scratch = classify ?", to: "const scratch = true ?", by: "test/prove.test.ts" },
  { breaks: "a fact with only two values is accepted", file: "src/prove.ts", from: "a.length === 3 && a.every((x) => typeof x === \"boolean\")", to: "a.length >= 2 && a.every((x) => typeof x === \"boolean\")", by: "test/runners.test.ts" },
  { breaks: "the advice about Playwright is shown for a report that only looks like Playwright's", file: "src/prove.ts", from: "rules.facts || rules.playwright ?", to: "true ?", by: "test/runners.test.ts" },
  { breaks: "the advice about Playwright is never shown for a command that names it", file: "src/prove.ts", from: "playwright: found.some((r) => r.name === \"Playwright\"),", to: "playwright: false,", by: "test/runners.test.ts" },
  { breaks: "the advice about Playwright is never shown when the reporter wrote a file", file: "src/prove.ts", from: "rules.facts || rules.playwright ?", to: "rules.playwright ?", by: "test/runners.test.ts" },
  { breaks: "a pytest xfail(strict) that passed is told to add --tb=short", file: "src/prove.ts", from: "  if (XPASS.test(message.trim())) return { advice: ADVICE.xpass };\n", to: "", by: "test/runners.test.ts" },
  { breaks: "Tesna does not give the preload to the test run", file: "src/prove.ts", from: "        TESNA_PLAYWRIGHT_UNHANDLED: join(scratch, \"unhandled.log\"),\n", to: "", by: "test/proven-end-to-end.test.ts" },
  { breaks: "a pytest report with its suite renamed is not read as pytest's", file: "src/prove.ts", from: "pytest: wrapped || attr", to: "pytest: attr", by: "test/runners.test.ts" },
  { breaks: "the report of an earlier run stays in place for the next run", file: "src/prove.ts", from: "  await rm(junit, { force: true });\n", to: "" },
  { breaks: "a run again keeps the Playwright retries", file: "src/prove.ts", from: "again ? rerunCommand(template) : template", to: "template", by: "test/rerun.test.ts" },
  { breaks: "a test command without {files} is rerun", file: "src/prove.ts", from: 'if (!template.includes("{files}"))', to: "if (false)", by: "test/rerun.test.ts" },
  { breaks: "a case that was not rerun is settled on reruns it never had", file: "src/prove.ts", from: " || reruns.skip?.includes(v.test_key)", to: "", by: "test/rerun.test.ts" },
  { breaks: "the line that says why a case was not run again is dropped", file: "src/prove.ts", from: "if (plan.note) notes.push(plan.note);", to: "", by: "test/rerun.test.ts" },
  { breaks: "the failed run with the change is numbered from the wrong run", file: "src/prove.ts", from: "failed + 2} of", to: "failed + 1} of", by: "test/rerun.test.ts" },
  { breaks: "a run that differs and one that reported nothing read the same", file: "src/prove.ts", from: "return steady(v.runs.before) && steady(v.runs.after) && [", to: "return [", by: "test/rerun.test.ts" },
  { breaks: "a silent run again keeps the words for a test that gave different results", file: "src/report.ts", from: "rerunSilent(v) ? SILENT_WORD : WORDS[v.verdict]", to: "WORDS[v.verdict]", by: "test/rerun.test.ts" },
  { breaks: "a comment that mentions tesna prove makes a file a Tesna workflow", file: "src/prove.ts", from: ".test(withoutComments(text));", to: ".test(text);", by: "test/rerun.test.ts" },
  { breaks: "a change to the test command in tesna.yaml is not flagged", file: "src/prove.ts", from: 'const CONFIG_KEYS = ["test", "tests", "install"] as const;', to: 'const CONFIG_KEYS = ["tests", "install"] as const;', by: "test/rerun.test.ts" },
  { breaks: "a change to the tests glob in tesna.yaml is not flagged", file: "src/prove.ts", from: 'const CONFIG_KEYS = ["test", "tests", "install"] as const;', to: 'const CONFIG_KEYS = ["test", "install"] as const;', by: "test/rerun.test.ts" },
  { breaks: "a change to the install command in tesna.yaml is not flagged", file: "src/prove.ts", from: 'const CONFIG_KEYS = ["test", "tests", "install"] as const;', to: 'const CONFIG_KEYS = ["test", "tests"] as const;', by: "test/rerun.test.ts" },
  { breaks: "a change to another key in tesna.yaml is flagged", file: "src/prove.ts", from: 'const CONFIG_KEYS = ["test", "tests", "install"] as const;', to: 'const CONFIG_KEYS = ["test", "tests", "install", "env", "project"] as const;', by: "test/rerun.test.ts" },
  { breaks: "the flags for tesna.yaml are not reported", file: "src/cli.ts", from: ", ...configFlags(proof.configs)]", to: "]", by: "test/rerun.test.ts" },
  { breaks: "a changed Tesna workflow is not flagged", file: "src/prove.ts", from: "if (paths.length && texts.some(runsTesna))", to: "if (false)", by: "test/airtight.test.ts" },
];

function counterexamples() {
  const dir = mkdtempSync(join(tmpdir(), "verify-prove-verdicts-"));
  const report = join(dir, "junit.xml");
  try {
    execFileSync("node", ["--test", "--test-reporter=junit", `--test-reporter-destination=${report}`, "test/prove-verdicts.test.ts"], { cwd: root, stdio: "ignore" });
  } catch {}
  try {
    const failures = new Map<string, string>();
    const results = parseJUnit(readFileSync(report, "utf8"), failures);
    const counts = new Map([...results].filter(([name]) => !name.startsWith("test.")).map(([name, outcome]) => [name, outcome === "passed" ? 0 : Number(failures.get(name)?.match(/^(\d+) counterexample/)?.[1])]));
    return counts.size ? counts : undefined;
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const slicing = (process.env.MUTATE_SLICE ?? "0/1").match(/^(\d+)\/(\d+)$/);
const [slice, slices] = slicing ? [Number(slicing[1]), Number(slicing[2])] : [NaN, NaN];
if (!(Number.isInteger(slice) && Number.isInteger(slices) && slices > 0 && slice >= 0 && slice < slices) || !MUTATIONS.some((_, i) => i % slices === slice)) {
  console.log(`MUTATE_SLICE=${process.env.MUTATE_SLICE} is not a slice: use k/n with whole numbers, 0 <= k < n (k counts from 0, so 6 slices are 0/6 to 5/6), and a slice that holds at least one break (there are ${MUTATIONS.length}).`);
  process.exit(1);
}

const baseline = counterexamples();
if (!baseline) {
  console.log("The check did not run to a verdict before any break was applied. Run node --test test/prove-verdicts.test.ts and fix that first.");
  process.exit(1);
}
console.log(`Baseline: ${[...baseline].filter(([, n]) => n > 0).map(([name, n]) => `${n} on "${name}"`).join(", ") || "every property holds"}\n`);
let missed = 0;
const only = process.env.MUTATE_ONLY ? new RegExp(process.env.MUTATE_ONLY, "i") : undefined;
for (const m of MUTATIONS.filter((m, i) => i % slices === slice && (!only || only.test(m.breaks)))) {
  const path = join(root, m.file);
  const original = readFileSync(path, "utf8");
  if (original.split(m.from).length !== 2) {
    console.log(`STALE  ${m.breaks}: ${m.file} no longer holds ${JSON.stringify(m.from)} exactly once`);
    missed++;
    continue;
  }
  writeFileSync(path, original.replace(m.from, m.to));
  if (m.by) {
    let failed = false;
    try {
      execFileSync("node", ["--test", m.by], { cwd: root, stdio: "ignore" });
    } catch {
      failed = true;
    } finally {
      writeFileSync(path, original);
    }
    if (!failed) missed++;
    console.log(`${failed ? "CAUGHT" : "MISSED"} ${m.breaks}${failed ? `\n       by: ${m.by}` : ""}`);
    continue;
  }
  let after: Map<string, number> | undefined;
  try {
    after = counterexamples();
  } finally {
    writeFileSync(path, original);
  }
  if (!after) {
    console.log(`CRASHED ${m.breaks}: the check did not run to a verdict, so nothing shows it catching this`);
    missed++;
    continue;
  }
  const caught = [...baseline].filter(([name, n]) => (after.get(name) ?? 0) > n).map(([name]) => name);
  const uncounted = [...after].filter(([, n]) => Number.isNaN(n)).map(([name]) => name);
  if (!caught.length) missed++;
  console.log(`${caught.length ? "CAUGHT" : uncounted.length ? "CRASHED" : "MISSED"} ${m.breaks}${!caught.length && uncounted.length ? `: ${uncounted.length} propert${uncounted.length === 1 ? "y" : "ies"} failed without a counterexample count, so nothing shows the check catching this` : ""}${caught.length ? `\n       by: ${caught.map((n) => n.replace(/ \(\d+ combinations\)$/, "")).join("\n           ")}` : ""}`);
}
process.exit(missed ? 1 : 0);
