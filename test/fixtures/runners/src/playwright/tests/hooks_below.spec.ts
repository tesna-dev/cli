import { test, expect } from "@playwright/test";
test("tes-1.h9 beforeEach test timeout declared below the test", async () => {});
test.beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 5000));
});
