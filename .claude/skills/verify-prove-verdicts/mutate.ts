import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJUnit } from "../../../src/prove.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const MUTATIONS: { breaks: string; file: string; from: string; to: string; by?: string }[] = [
  { breaks: "an error counts as a failed check again", file: "src/prove.ts", from: ": rules.error", to: ': "failed"' },
  { breaks: "an app that did not answer counts as a failed check", file: "src/prove.ts", from: "UNREACHABLE.test(error.text)", to: "false" },
  { breaks: "an app that did not answer, written as a failure, counts as a failed check", file: "src/prove.ts", from: " || REFUSED.test(failure.text)", to: "" },
  { breaks: "WebKit's refused connection on Linux and Windows, written as a failure, counts as a failed check", file: "src/prove.ts", from: "page\\.goto: Could(?: not|n't) connect/", to: "page\\.goto: Could not connect to (?:the )?server/" },
  { breaks: "WebKit's refused connection on Windows, written as an error, counts as a failed check", file: "src/prove.ts", from: "Could(?: not|n't) connect to (?:the )?server/i", to: "Could not connect to (?:the )?server/i" },
  { breaks: "an assertion that mentions a refused connection counts as an app that did not answer", file: "src/prove.ts", from: "REFUSED.test(failure.text)", to: "UNREACHABLE.test(failure.text)" },
  { breaks: "a step that ran out of time in e2e counts as a failed check", file: "src/prove.ts", from: "STEP_TIMEOUT|", to: "" },
  { breaks: "a step e2e's model could not judge counts as a failed check", file: "src/prove.ts", from: 'rules.noVerdict?.test(attr(failure.attrs, "type"))', to: "false" },
  { breaks: "an error before the change counts as proof", file: "src/prove.ts", from: 'b === "failed" ? "proven"', to: 'b === "failed" || b === "errored" ? "proven"' },
  { breaks: "the last target decides, not the worst (find)", file: "src/prove.ts", from: "found = worse(found, outcome);", to: "found = outcome;" },
  { breaks: "the last target decides, not the worst (parseJUnit)", file: "src/prove.ts", from: "results.set(key, worse(results.get(key), outcome));", to: "results.set(key, outcome);" },
  { breaks: "a guard is judged before its failure", file: "src/prove.ts", from: 'b === "failed" ? "proven" : c.guard ? "guard" : ', to: 'c.guard ? "guard" : b === "failed" ? "proven" : ' },
  { breaks: "the guard branch is dropped", file: "src/prove.ts", from: 'c.guard ? "guard" : ', to: "" },
  { breaks: "an error with the change is not a failure", file: "src/prove.ts", from: 'if (a === "failed" || a === "errored")', to: 'if (a === "failed")' },
  { breaks: "a skipped test with the change counts as run", file: "src/prove.ts", from: 'if (a === "missing" || a === "skipped")', to: 'if (a === "missing")' },
  { breaks: "one unit runner in the command makes every error a no-run", file: "src/prove.ts", from: "found.every((r) => r.errorIsNoRun)", to: "found.some((r) => r.errorIsNoRun)" },
  { breaks: "withFailures rewrites a verdict", file: "src/prove.ts", from: "if (erroredBefore) return { ...v, message", to: 'if (erroredBefore) return { ...v, verdict: "proven", message' },
  { breaks: "isOk accepts any verdict but fails", file: "src/prove.ts", from: 'v.verdict === "proven" || v.verdict === "guard"', to: 'v.verdict !== "fails"' },
  { breaks: "the upload sends the head outcome as the status", file: "src/cli.ts", from: 'isOk(v) || v.after !== "passed" ? v.after : "skipped"', to: "v.after" },
  { breaks: "the upload sends the head outcome as the proof", file: "src/cli.ts", from: "proof: v.verdict as string,", to: "proof: v.after," },
  { breaks: "prove exits 0 when any test case is OK", file: "src/cli.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "verdicts.some(isOk)" },
  { breaks: "prove leaves test cases without a test out of the exit code", file: "src/cli.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "automated.length > 0 && automated.every(isOk)" },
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
  { breaks: "the comment puts every agree command in one code span", file: "src/prove.ts", from: "t.agree.map((c) => `${quote}${c}${quote}`).join(\" or \")", to: "`${quote}${t.agree.join(\" or \")}${quote}`" },
  { breaks: "the status says failed before, pass after on a run that is red", file: "src/github.ts", from: "t.total && !t.problems.length ?", to: "t.total ?" },
  { breaks: "the status says no test is agreed when only guards are", file: "src/github.ts", from: 't.agreed ? "No agreed tests to prove yet" : "No agreed tests yet"', to: '"No agreed tests yet"' },
  { breaks: "the terminal says failed before your change, pass with it on a run that is red", file: "src/report.ts", from: '${t.problems.length && t.assumed ? "" : ": failed before your change, pass with it"}', to: ": failed before your change, pass with it" },
  { breaks: "the terminal gives no Next advice when an assumed test case is red", file: "src/report.ts", from: 'if (t.problems.length) lines.push("", "Next:"', to: 'if (t.problems.length && !t.assumed) lines.push("", "Next:"' },
  { breaks: "assumed never reaches the verdict", file: "src/cli.ts", from: "guard: t.guard, assumed: t.assumed", to: "guard: t.guard" },
  { breaks: "the upload leaves out assumed test cases", file: "src/cli.ts", from: 'const reportable = automated.filter((v) => v.after && v.after !== "missing");', to: 'const reportable = automated.filter((v) => v.after && v.after !== "missing" && !v.assumed);' },
  { breaks: "prove exits 0 when only an assumed test case fails", file: "src/cli.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "verdicts.length > 0 && verdicts.filter((v) => !v.assumed).every(isOk)" },
  { breaks: "a rerun that differs before the change does not make a case flaky", file: "src/prove.ts", from: "if (steady(runs.before) && steady(runs.after))", to: "if (steady(runs.after))" },
  { breaks: "a rerun that differs with the change does not make a case flaky", file: "src/prove.ts", from: "if (steady(runs.before) && steady(runs.after))", to: "if (steady(runs.before))" },
  { breaks: "a flaky case reads as proven", file: "src/prove.ts", from: 'return { ...v, verdict: "flaky", before', to: 'return { ...v, verdict: "proven", before' },
  { breaks: "a flaky case keeps the first head outcome, so it can read passed", file: "src/prove.ts", from: "after: worst(runs.after), runs };", to: "after: v.after, runs };" },
  { breaks: "a rerun that did not report counts as steady", file: "src/prove.ts", from: '?? ("missing" as const))];', to: '?? first!)];' },
  { breaks: "no test case is rerun", file: "src/prove.ts", from: "const candidates = opts.rerun ? judge(", to: "const candidates = false ? judge(" },
  { breaks: "the rerun count is zero", file: "src/prove.ts", from: "export const RERUNS = 2;", to: "export const RERUNS = 0;" },
  { breaks: "every verdict is a rerun candidate, guards included", file: "src/prove.ts", from: '.filter((v) => v.verdict === "proven") : [];', to: '.filter((v) => v.verdict !== "not_automated") : [];', by: "test/airtight.test.ts" },
  { breaks: "flaky is not counted as a problem", file: "src/prove.ts", from: 'const PROBLEMS = ["proves_nothing", "flaky", ', to: 'const PROBLEMS = ["proves_nothing", ' },
  { breaks: "a flaky case is treated as OK", file: "src/prove.ts", from: 'v.verdict === "proven" || v.verdict === "guard"', to: 'v.verdict === "proven" || v.verdict === "guard" || v.verdict === "flaky"' },
  { breaks: "the fallback proof for a flaky case with a passing head is fails", file: "src/cli.ts", from: 'fallback: v.after === "passed" ? "no_baseline" : "fails"', to: 'fallback: "fails"' },
  { breaks: "the fallback proof for a flaky case with a failing head is no_baseline", file: "src/cli.ts", from: 'fallback: v.after === "passed" ? "no_baseline" : "fails"', to: 'fallback: "no_baseline"' },
  { breaks: "the fallback proof for a flaky case is proven", file: "src/cli.ts", from: 'fallback: v.after === "passed" ? "no_baseline" : "fails"', to: 'fallback: "proven"' },
  { breaks: "the upload is never resent when the server does not know flaky", file: "src/cli.ts", from: 'if (res.status === 400 && /proof/i.test(body.error ?? "")', to: 'if (false && /proof/i.test(body.error ?? "")' },
  { breaks: "the upload is resent for any 400", file: "src/cli.ts", from: 'if (res.status === 400 && /proof/i.test(body.error ?? "")', to: 'if (res.status === 400', by: "test/airtight.test.ts" },
  { breaks: "Playwright errors count as failures again", file: "src/prove.ts", from: 'errorIsNoRun: true, crashed: playwrightCrash', to: 'crashed: playwrightCrash' },
  { breaks: "pytest errors count as failures again", file: "src/prove.ts", from: 'name: "pytest", errorIsNoRun: true,', to: 'name: "pytest",' },
  { breaks: "a Playwright 1.58 crash counts as a failure", file: "src/prove.ts", from: 'if (type !== "FAILURE") return false;', to: "return false;" },
  { breaks: "a Playwright 1.58 expect failure counts as a crash", file: "src/prove.ts", from: "return !MATCHER.test(", to: "return MATCHER.test(" },
  { breaks: "a pytest exception inside a test counts as a failure", file: "src/prove.ts", from: 'type === "" && EXCEPTION.test(', to: "false && EXCEPTION.test(" },
  { breaks: "a pytest AssertionError counts as a crash", file: "src/prove.ts", from: "/^(?!AssertionError\\b|Failed\\b)", to: "/^(?!Failed\\b)" },
  { breaks: "a pytest pytest.fail counts as a crash", file: "src/prove.ts", from: "/^(?!AssertionError\\b|Failed\\b)", to: "/^(?!AssertionError\\b)" },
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

const baseline = counterexamples();
if (!baseline) {
  console.log("The check did not run to a verdict before any break was applied. Run node --test test/prove-verdicts.test.ts and fix that first.");
  process.exit(1);
}
console.log(`Baseline: ${[...baseline].filter(([, n]) => n > 0).map(([name, n]) => `${n} on "${name}"`).join(", ") || "every property holds"}\n`);
let missed = 0;
for (const m of MUTATIONS) {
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
