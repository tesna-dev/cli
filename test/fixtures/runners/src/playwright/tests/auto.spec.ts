import { test as base, expect } from "@playwright/test";
const test = base.extend<{ au: void }>({
  au: [async ({}, use) => {
    expect(1, "auto fixture").toBe(2);
    await use();
  }, { auto: true }],
});
test("tes-1.u1 auto fixture asserts", async () => {});
