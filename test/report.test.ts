import assert from "node:assert/strict";
import { test } from "node:test";
import type { Result, Verdict } from "../src/prove.ts";
import { progress, renderReport, useColor } from "../src/report.ts";

const v = (title: string, verdict: Verdict["verdict"], before?: Verdict["before"], after?: Verdict["after"], extra: Partial<Verdict> = {}): Verdict => ({
  story: "TES-12",
  story_title: "Pay with a gift card",
  title,
  test_key: "k",
  verdict,
  before,
  after,
  ...extra,
});

const proven: Result = {
  commit: "49a09f4aaa",
  base: "1620686bbb",
  stories: ["TES-12"],
  verdicts: [v("Covers part of the order", "proven", "failed", "passed"), v("Covers the whole order", "proven", "failed", "passed")],
};

const mixed: Result = {
  commit: "49a09f4aaa",
  base: "1620686bbb",
  stories: ["TES-12", "TES-14"],
  flags: [{ kind: "assertion removed", file: "e2e/pay.spec.ts", detail: "2 expect() calls were deleted from an existing test" }],
  verdicts: [
    v("Covers part of the order", "proven", "failed", "passed"),
    v("Totals keep two decimals", "guard", "passed", "passed"),
    v("Covers the whole order", "proves_nothing", "passed", "passed"),
    v("An expired card is rejected with a message that names the date it expired", "fails", "failed", "failed", { message: "expected 'expired'\n  at gift.js:5" }),
    v("Receipt shows the card", "not_automated", undefined, undefined, { story: "TES-14", story_title: "Gift cards on receipts" }),
  ],
};

test("everything proven reads as one short summary", () => {
  assert.equal(
    renderReport(proven, { color: false, width: 80 }),
    [
      "tesna prove: TES-12 on 49a09f4, base 1620686",
      "",
      "TES-12  Pay with a gift card",
      "  ✓ proven  Covers part of the order  failed → passed",
      "  ✓ proven  Covers the whole order    failed → passed",
      "",
      "2 of 2 agreed tests proven: failed before your change, pass with it.",
    ].join("\n"),
  );
});

test("a mixed run groups by story, shows the failure and says what to do next, within 80 columns", () => {
  const out = renderReport(mixed, { color: false, width: 80 });
  assert.equal(
    out,
    [
      "tesna prove: TES-12, TES-14 on 49a09f4, base 1620686",
      "",
      "TES-12  Pay with a gift card",
      "  ✓ proven               Covers part of the order                failed → passed",
      "  ✓ guard: still passes  Totals keep two decimals                passed → passed",
      "  ✗ proves nothing       Covers the whole order                  passed → passed",
      "  ✗ fails                An expired card is rejected with a me…  failed → failed",
      "      expected 'expired'",
      "        at gift.js:5",
      "",
      "TES-14  Gift cards on receipts",
      "  · not automated        Receipt shows the card",
      "",
      "Changed tests worth a look",
      "  ! e2e/pay.spec.ts",
      "      2 expect() calls were deleted from an existing test",
      "",
      "1 of 4 agreed tests proven: failed before your change, pass with it.",
      "1 guard still passes.",
      "",
      "Next:",
      "  1 proves nothing: make it fail first, or have a person mark it as a guard",
      "  1 fails: fix the code, not the test case",
      "  1 not automated: write the test, then run tesna link <TEST_KEY> <file>",
    ].join("\n"),
  );
  assert.ok(out.split("\n").every((line) => line.length <= 80), out);
});

test("assumed test cases are marked and left out of the agreed count, and the summary says nobody has agreed them", () => {
  const assumed = (verdict: Verdict["verdict"], title: string, before: Verdict["before"], after: Verdict["after"]) => v(title, verdict, before, after, { assumed: true });
  assert.equal(
    renderReport({ ...proven, verdicts: [...proven.verdicts, assumed("proven", "Covers an empty order", "failed", "passed")] }, { color: false, width: 80 }),
    [
      "tesna prove: TES-12 on 49a09f4, base 1620686",
      "",
      "TES-12  Pay with a gift card",
      "  ✓ proven            Covers part of the order  failed → passed",
      "  ✓ proven            Covers the whole order    failed → passed",
      "  ✓ proven (assumed)  Covers an empty order     failed → passed",
      "",
      "2 of 2 agreed tests proven: failed before your change, pass with it.",
      "1 test case is assumed: nobody has agreed it yet. Once a person says it is right: tesna agree TES-12",
    ].join("\n"),
  );
  assert.equal(
    renderReport({ ...proven, stories: ["TES-12", "TES-14"], verdicts: [assumed("proven", "Covers an empty order", "failed", "passed"), assumed("not_automated", "Receipt shows the card", undefined, undefined)].map((x, i) => (i ? { ...x, story: "TES-14" } : x)) }, { color: false, width: 80 }),
    [
      "tesna prove: TES-12, TES-14 on 49a09f4, base 1620686",
      "",
      "TES-12  Pay with a gift card",
      "  ✓ proven (assumed)         Covers an empty order   failed → passed",
      "",
      "TES-14  Pay with a gift card",
      "  · not automated (assumed)  Receipt shows the card",
      "",
      "No agreed tests to prove yet.",
      "2 test cases are assumed: nobody has agreed them yet. TES-12 and TES-14 have no agreed test case to prove, so prove does not pass. Once a person says they are right: tesna agree TES-12 and tesna agree TES-14, then run prove again",
      "",
      "Next:",
      "  1 not automated: write the test, then run tesna link <TEST_KEY> <file>",
    ].join("\n"),
  );
});

test("a failing assumed test case is named in the summary with its advice, and the summary does not say the agreed ones are all that matters", () => {
  const assumed = (verdict: Verdict["verdict"], title: string, before: Verdict["before"], after: Verdict["after"]) => v(title, verdict, before, after, { assumed: true });
  assert.equal(
    renderReport({ ...proven, verdicts: [...proven.verdicts, assumed("fails", "Covers an empty order", "failed", "failed")] }, { color: false, width: 100 }),
    [
      "tesna prove: TES-12 on 49a09f4, base 1620686",
      "",
      "TES-12  Pay with a gift card",
      "  ✓ proven           Covers part of the order  failed → passed",
      "  ✓ proven           Covers the whole order    failed → passed",
      "  ✗ fails (assumed)  Covers an empty order     failed → failed",
      "",
      "2 of 2 agreed tests proven.",
      "1 test case is assumed: nobody has agreed it yet. Once a person says it is right: tesna agree TES-12",
      "",
      "Next:",
      "  1 fails: fix the code, not the test case",
    ].join("\n"),
  );
  const out = renderReport({ ...proven, verdicts: [...proven.verdicts, assumed("proven", "Covers an empty order", "failed", "passed")] }, { color: false, width: 100 });
  assert.match(out, /2 of 2 agreed tests proven: failed before your change, pass with it\./);
  assert.doesNotMatch(out, /Next:/);
  const guard = renderReport({ ...proven, verdicts: [v("Keeps the total", "guard", "passed", "passed"), assumed("proven", "Covers an empty order", "failed", "passed")] }, { color: false, width: 100 });
  assert.match(guard, /\nNo agreed tests to prove yet\.\n1 test case is assumed: .* TES-12 has no agreed test case to prove, so prove does not pass\. .*, then run prove again\n1 guard still passes\.$/);
});

test("a story that rests on assumed test cases alone is named, even when another story is proven", () => {
  const other = { ...v("Receipt shows the card", "proven", "failed", "passed", { assumed: true }), story: "TES-14" };
  const out = renderReport({ ...proven, stories: ["TES-12", "TES-14"], verdicts: [...proven.verdicts, other] }, { color: false, width: 100 });
  assert.match(out, /\n2 of 2 agreed tests proven\.\n1 test case is assumed: nobody has agreed it yet\. TES-14 has no agreed test case to prove, so prove does not pass\. Once a person says it is right: tesna agree TES-14, then run prove again$/);
  const three = renderReport({ ...proven, stories: ["TES-1", "TES-2", "TES-3"], verdicts: ["TES-1", "TES-2", "TES-3"].map((story) => ({ ...other, story })) }, { color: false, width: 100 });
  assert.match(three, /\. TES-1, TES-2, and TES-3 have no agreed test case to prove, so prove does not pass\. Once a person says they are right: tesna agree TES-1, tesna agree TES-2, and tesna agree TES-3, then run prove again$/);
});

test("colour comes only with a terminal and never with NO_COLOR", () => {
  assert.equal(useColor({ isTTY: true, write() {} }, {}), true);
  assert.equal(useColor({ isTTY: false, write() {} }, {}), false);
  assert.equal(useColor({ isTTY: true, write() {} }, { NO_COLOR: "1" }), false);
  assert.equal(useColor({ isTTY: true, write() {} }, { TERM: "dumb" }), false);
  const coloured = renderReport(mixed, { color: true, width: 80 });
  assert.match(coloured, /\x1b\[32m✓ proven/);
  assert.match(coloured, /\x1b\[31m✗ fails/);
  assert.equal(coloured.replace(/\x1b\[\d+m/g, ""), renderReport(mixed, { color: false, width: 80 }));
});

test("without a terminal the phases are plain lines", () => {
  let out = "";
  const p = progress({ isTTY: false, write: (s) => (out += s) });
  p.set("Without your change");
  p.set("With your change");
  p.stop();
  assert.equal(out, "Without your change\nWith your change\n");
});

test("on a terminal the status line is rewritten in place and cleared at the end", () => {
  let out = "";
  const p = progress({ isTTY: true, write: (s) => (out += s) });
  p.set("Without your change");
  p.set("With your change");
  p.stop();
  assert.equal(out, "\r\x1b[2KWithout your change\r\x1b[2KWith your change\r\x1b[2K");
  out = "";
  const verbose = progress({ isTTY: true, write: (s) => (out += s) }, false);
  verbose.set("With your change");
  verbose.stop();
  assert.equal(out, "With your change\n");
});
