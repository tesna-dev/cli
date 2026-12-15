import { test, expect } from "@playwright/test";
test("tes-1.d2 body passes and afterEach below fails", async () => {});
test.afterEach(() => {
  throw new Error("d2 after below");
});
