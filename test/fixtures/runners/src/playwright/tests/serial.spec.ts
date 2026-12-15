import { test, expect } from "@playwright/test";
test.describe.configure({ mode: "serial" });
test("tes-1.s1 serial first fails in body", async () => {
  expect(1).toBe(2);
});
test("tes-1.s2 serial second does not run", async () => {});
