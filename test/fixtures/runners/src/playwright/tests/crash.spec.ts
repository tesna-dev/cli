import { test, expect } from "@playwright/test";
test.describe("k1", () => {
  test.beforeEach(() => {
    process.exit(3);
  });
  test("tes-1.k1 beforeEach exits the worker", async () => {});
});
test("tes-1.k2 body exits the worker", async () => {
  process.exit(3);
});
