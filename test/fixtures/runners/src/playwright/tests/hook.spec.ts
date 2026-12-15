import { test, expect } from "@playwright/test";
test.beforeEach(() => {
  throw new Error("hook crash");
});
test("tes-1.g hook crash", async () => {});
