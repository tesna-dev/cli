import { test, expect } from "@playwright/test";
test.afterAll(() => {
  throw new Error("file level afterAll");
});
test("tes-1.w4 first with file-level afterAll", async () => {});
test("tes-1.w5 last with file-level afterAll", async () => {});
