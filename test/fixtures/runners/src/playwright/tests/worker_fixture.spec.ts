import { test as base, expect } from "@playwright/test";
const test = base.extend<{}, { w: void }>({
  w: [async ({}, use) => {
    throw new Error("worker fixture");
    await use();
  }, { scope: "worker" }],
});
test("tes-1.w1 worker fixture throws", async ({ w }) => {});
