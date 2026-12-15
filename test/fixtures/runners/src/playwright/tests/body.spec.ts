import { test, expect } from "@playwright/test";
import assert from "node:assert";
import { expect as chai } from "chai";

expect.extend({
  toBeFoo() {
    return { pass: false, message: () => "not foo" };
  },
});

test("tes-1.b1 click timeout", async ({ page }) => {
  await page.setContent("<p>x</p>");
  await page.click("#nope", { timeout: 300 });
});
test("tes-1.b2 fill timeout", async ({ page }) => {
  await page.setContent("<p>x</p>");
  await page.fill("#nope", "x", { timeout: 300 });
});
test("tes-1.b3 textContent timeout", async ({ page }) => {
  await page.setContent("<p>x</p>");
  await page.textContent("#nope", { timeout: 300 });
});
test("tes-1.b4 test timeout", async () => {
  await new Promise((r) => setTimeout(r, 6000));
});
test("tes-1.b5 node assert", async () => {
  assert.strictEqual(1, 2);
});
test("tes-1.b6 chai", async () => {
  chai(1).to.equal(2);
});
test("tes-1.b7 custom matcher", async () => {
  (expect(1) as any).toBeFoo();
});
test("tes-1.b8 expect locator timeout", async ({ page }) => {
  await page.setContent("<p>x</p>");
  await expect(page.locator("#nope")).toBeVisible({ timeout: 300 });
});
test("tes-1.b9 plain throw", async () => {
  throw new Error("boom");
});
test("tes-1.b10 type error", async () => {
  (undefined as any).x;
});
test("tes-1.b11 expect toBe", async () => {
  expect(1).toBe(2);
});
test("tes-1.b12 passes", async () => {});
test("tes-1.b13 expect with a custom message", async () => {
  expect(1, "one is not two").toBe(2);
});
test("tes-1.b14 expect split over two lines", async ({ page }) => {
  await page.setContent("<p>x</p>");
  await expect(
    page.locator("#nope"),
  ).toBeVisible({ timeout: 300 });
});
test("tes-1.b15 custom message and split over two lines", async ({ page }) => {
  await page.setContent("<p>x</p>");
  await expect(
    page.locator("#nope"),
    "the button is there",
  ).toBeVisible({ timeout: 300 });
});
test("tes-1.b16 multi-line toEqual", async () => {
  expect({ a: 1, b: [1, 2, 3] }).toEqual({
    a: 1,
    b: [1, 2, 4],
  });
});
test("tes-1.b17 expect over textContent split", async ({ page }) => {
  await page.setContent("<p>x</p>");
  expect(
    await page.textContent("p"),
  ).toBe("y");
});
test("tes-1.b18 step with failing expect", async () => {
  await test.step("check the total", async () => {
    expect(1).toBe(2);
  });
});
test("tes-1.b19 step with throw", async () => {
  await test.step("do the thing", async () => {
    throw new Error("in step");
  });
});
test("tes-1.b20 soft expect", async () => {
  expect.soft(1).toBe(2);
});
test("tes-1.b21 two soft expects", async () => {
  expect.soft(1).toBe(2);
  expect.soft(3).toBe(4);
});
test("tes-1.b22 expect poll", async () => {
  await expect.poll(async () => 1, { timeout: 300 }).toBe(2);
});
test("tes-1.b23 launch timeout in the body", async () => {
  const { chromium } = await import("@playwright/test");
  await chromium.launch({ timeout: 1, executablePath: "/nonexistent/chrome" });
});
test("tes-1.b24 test.setTimeout then hang", async () => {
  test.setTimeout(500);
  await new Promise((r) => setTimeout(r, 3000));
});
test("tes-1.b25 test.fixme-less failing then hook-less pass", async () => {
  expect(true).toBe(true);
});
