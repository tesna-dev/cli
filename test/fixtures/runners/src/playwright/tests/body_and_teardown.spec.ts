import { test as base, expect } from "@playwright/test";
const test = base.extend<{ t: void }>({
  t: async ({}, use) => {
    await use();
    throw new Error("fixture teardown after failing body");
  },
});
test("tes-1.x1 body fails and fixture teardown fails", async ({ t }) => {
  expect(1).toBe(2);
});
test("tes-1.x2 body times out and fixture teardown fails", async ({ t }) => {
  await new Promise((r) => setTimeout(r, 6000));
});
test("tes-1.x3 body passes and fixture teardown fails", async ({ t }) => {});
