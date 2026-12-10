import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, type Outcome } from "../src/prove.ts";
import { tamperFlags } from "../src/tamper.ts";

const diff = (file: string, lines: string[], deleted = false) =>
  [`diff --git a/${file} b/${file}`, ...(deleted ? ["deleted file mode 100644"] : []), `--- a/${file}`, deleted ? "+++ /dev/null" : `+++ b/${file}`, "@@ -1 +1 @@", ...lines].join("\n");

test("a deleted test file is flagged", () => {
  const flags = tamperFlags(diff("e2e/gift.spec.ts", ['-test("tes-1.pay", () => {', "-  expect(total).toBe(90);", "-});"], true), ["tes-1.pay"]);
  assert.deepEqual(flags.map((f) => [f.kind, f.file]), [
    ["test_file_deleted", "e2e/gift.spec.ts"],
    ["test_removed", "e2e/gift.spec.ts"],
  ]);
});

test("removed assertions are flagged, moved or rewritten ones are not", () => {
  const removed = tamperFlags(diff("a.test.ts", ["-  expect(total).toBe(90);", "-  assert.equal(tax, 9);", "+  expect(total).toBeTruthy();"]), []);
  assert.deepEqual(removed, [{ kind: "assertions_removed", file: "a.test.ts", detail: "2 assertions removed, 1 added" }]);
  assert.deepEqual(tamperFlags(diff("a.test.ts", ["-  expect(total).toBe(90);", "+  expect(total).toBe(81);"]), []), []);
  assert.deepEqual(tamperFlags(diff("a.test.ts", ["+  expect(total).toBe(90);", "+  expect(tax).toBe(9);"]), []), []);
});

test("new skip and only markers are flagged with the line that adds them", () => {
  const flags = tamperFlags(
    diff("a.test.ts", ['-test("tes-1.pay", () => {', '+test.skip("tes-1.pay", () => {', '+describe.only("gift cards", () => {', "+@pytest.mark.skip"]),
    ["tes-1.pay"],
  );
  assert.deepEqual(flags.map((f) => f.kind), ["skip_added", "only_added"]);
  assert.match(flags[0].detail, /^skips a test: test\.skip\("tes-1\.pay"/);
  assert.deepEqual(tamperFlags(diff("a.test.ts", ['-test.skip("x", () => {', '+test.skip("y", () => {']), []), []);
});

test("a keyed test that moves to another file is not reported as removed", () => {
  const moved = [diff("old.test.ts", ['-test("tes-1.pay", () => {'], true), diff("new.test.ts", ['+test("tes-1.pay", () => {'])].join("\n");
  assert.deepEqual(tamperFlags(moved, ["tes-1.pay"]).map((f) => f.kind), ["test_file_deleted"]);
  const gone = diff("a.test.ts", ['-test("tes-1.pay", () => {', '+test("tes-1.pay-twice", () => {']);
  assert.deepEqual(tamperFlags(gone, ["tes-1.pay", null]).map((f) => f.detail), ["the test for tes-1.pay was removed"]);
});

test("a guard that still passes is accepted, every other test must fail first", () => {
  const cases = [
    { story: "TES-1", title: "Keeps the price", test_key: "tes-1.keeps-the-price", guard: true },
    { story: "TES-1", title: "Applies the discount", test_key: "tes-1.applies-the-discount" },
    { story: "TES-1", title: "Rounds down", test_key: "tes-1.rounds-down", guard: true },
    { story: "TES-1", title: "Shows the code", test_key: "tes-1.shows-the-code", guard: true },
  ];
  const before = new Map<string, Outcome>([
    ["tes-1.keeps-the-price", "passed"],
    ["tes-1.applies-the-discount", "passed"],
    ["tes-1.rounds-down", "failed"],
  ]);
  const after = new Map<string, Outcome>([
    ["tes-1.keeps-the-price", "passed"],
    ["tes-1.applies-the-discount", "passed"],
    ["tes-1.rounds-down", "passed"],
    ["tes-1.shows-the-code", "failed"],
  ]);
  assert.deepEqual(judge(cases, before, after).map((v) => v.verdict), ["guard", "proves_nothing", "proven", "fails"]);
});

test("renaming a test, or calling fit(), is not flagged; conditional skips are", () => {
  const rename = diff("a.test.ts", ['-it("should show the balance", () => {', '+it("tes-1.shows-the-balance shows the balance", () => {']);
  assert.deepEqual(tamperFlags(rename, ["tes-1.shows-the-balance"]), []);
  assert.deepEqual(tamperFlags(diff("model.test.py", ["+    model.fit(X, y)", "+    exit(1)"]), []), []);
  assert.deepEqual(tamperFlags(diff("a.test.ts", ['+it.skipIf(isCI)("tes-1.pay", () => {', "+  fit('x', () => {})"]), []).map((f) => f.kind), ["skip_added", "only_added"]);
  assert.deepEqual(tamperFlags(diff("test_pay.py", ["-    assert total == 90", "+    pass"]), []).map((f) => f.kind), ["assertions_removed"]);
});
