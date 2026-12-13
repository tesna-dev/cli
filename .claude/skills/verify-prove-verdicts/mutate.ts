import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJUnit } from "../../../src/prove.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const MUTATIONS = [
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
  { breaks: "the upload sends the head outcome as the proof", file: "src/cli.ts", from: "proof: v.verdict,", to: "proof: v.after," },
  { breaks: "prove exits 0 when any test case is OK", file: "src/cli.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "verdicts.some(isOk)" },
  { breaks: "prove leaves test cases without a test out of the exit code", file: "src/cli.ts", from: "verdicts.length > 0 && verdicts.every(isOk)", to: "automated.length > 0 && automated.every(isOk)" },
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
