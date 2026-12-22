import assert from "node:assert/strict";
import { test } from "node:test";
import { artifactIdentifier, artifactTitle, overallProof, renderHtmlReport } from "../src/html-report.ts";
import type { Result, Verdict } from "../src/prove.ts";

const verdict = (v: Verdict["verdict"], overrides: Partial<Verdict> = {}): Verdict => ({
  story: "CHE-1",
  title: "Shows remaining balance",
  test_key: "che-1.shows-balance",
  verdict: v,
  before: v === "proven" ? "failed" : "passed",
  after: v === "fails" ? "failed" : "passed",
  ...overrides,
});

test("artifactIdentifier generates deterministic, monorepo-safe identifiers", () => {
  assert.equal(artifactIdentifier(), "tesna-prove");
  assert.equal(artifactIdentifier("packages/web"), "tesna-prove-packages-web");
  assert.equal(artifactIdentifier("apps/Checkout API!"), "tesna-prove-apps-checkout-api");
  assert.equal(artifactIdentifier("packages/web_"), "tesna-prove-packages-web");
  assert.equal(artifactIdentifier(`${"a".repeat(51)}/web`), `tesna-prove-${"a".repeat(51)}`);
});

test("overallProof resolves worst-state precedence", () => {
  assert.equal(overallProof([verdict("proven"), verdict("guard")]), "proven");
  assert.equal(overallProof([verdict("guard")]), "guard");
  assert.equal(overallProof([verdict("proven"), verdict("fails")]), "fails");
  assert.equal(overallProof([verdict("proven"), verdict("flaky")]), "flaky");
  assert.equal(overallProof([verdict("proven"), verdict("proves_nothing")]), "proves_nothing");
  assert.equal(overallProof([]), "not_run");
  const assumed = { assumed: true };
  assert.equal(overallProof([verdict("proven", assumed)]), undefined);
  assert.equal(overallProof([verdict("proven", assumed), verdict("guard")]), undefined);
  assert.equal(overallProof([verdict("proven", assumed), verdict("fails", assumed)]), "fails");
  assert.equal(overallProof([verdict("proven", assumed), verdict("proven")]), "proven");
});

test("renderHtmlReport outputs self-contained CSP-safe HTML with escaping and interactive filters", () => {
  const r: Result = {
    ok: false,
    commit: "c83b763a1b2c",
    base: "ae7e55400001",
    stories: ["CHE-1"],
    verdicts: [
      verdict("proven", { title: "Shows <script>alert(1)</script> balance" }),
      verdict("guard", { title: "Guard keeps heading", test_key: "che-1.guard", guard: true }),
      verdict("fails", { title: "Failing case", test_key: "che-1.fails", message: "Expected <b>25</b> got null" }),
    ],
    flags: [{ kind: "test weakened", file: "tests/<evil>.spec.ts", detail: "Removed assertion" }],
  };
  const html = renderHtmlReport(r, { env: "Web" });

  assert.ok(html.startsWith("<!doctype html>"));
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Expected &lt;b&gt;25&lt;\/b&gt; got null/);
  assert.match(html, /tests\/&lt;evil&gt;\.spec\.ts/);
  assert.match(html, /<input type="radio" name="verdict" value="all" checked>All \(3\)/);
  assert.match(html, /<input type="radio" name="verdict" value="proven">Proven \(1\)/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /Base ae7e554 → PR c83b763/);
  // Must remain strictly self-contained (no external asset URLs for CSP default-src 'none')
  assert.doesNotMatch(html, /https?:\/\//);
});

test("a report whose test cases are only assumed never says proven at the top", () => {
  const report = (verdicts: Verdict[]) => renderHtmlReport({ commit: "c83b763a1b2c", stories: ["CHE-1"], verdicts }).match(/<header[\s\S]*<\/header>/)![0];
  const assumed = report([verdict("proven", { assumed: true })]);
  assert.match(assumed, /<span class="chip warn">not agreed yet<\/span>/);
  assert.match(assumed, /<span>No agreed tests to prove yet<\/span>/);
  assert.match(report([verdict("proven", { assumed: true }), verdict("fails", { assumed: true })]), /<span class="chip fail">fails<\/span>/);
  assert.match(report([verdict("proven"), verdict("proven", { assumed: true })]), /<span class="chip pass">Proven<\/span>/);
});

test("artifactTitle summarizes stories and ratio within 140 chars", () => {
  const title = artifactTitle({
    commit: "c83b763",
    stories: ["CHE-1", "CHE-2"],
    verdicts: [verdict("proven"), verdict("guard")],
  });
  assert.equal(title, "Tesna prove · CHE-1, CHE-2 (1/1 proven)");
});
