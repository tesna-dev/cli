import { test, expect } from "@playwright/test";
test("tes-1.r1 passes on the second attempt", async () => {
  expect(test.info().retry).toBeGreaterThan(0);
});
test("tes-1.r2 always passes", async () => {});
test("tes-1.r3 hook fails first and body fails later", async () => {
  expect(1).toBe(2);
});
test.beforeEach(() => {
  if (test.info().title.startsWith("tes-1.r3") && test.info().retry === 0) throw new Error("first attempt hook");
});
