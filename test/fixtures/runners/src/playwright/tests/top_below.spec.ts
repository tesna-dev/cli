import { test } from "@playwright/test";
test("tes-1.d1 beforeEach below the test, top level", async () => {});
test.beforeEach(() => {
  throw new Error("d1 hook below");
});
