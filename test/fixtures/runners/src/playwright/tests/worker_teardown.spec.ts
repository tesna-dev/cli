import { test as base, expect } from "@playwright/test";
const test = base.extend<{}, { wt: void }>({
  wt: [async ({}, use) => {
    await use();
    throw new Error("worker fixture teardown");
  }, { scope: "worker", auto: true }],
});
test("tes-1.w2 body passes and worker fixture teardown throws", async () => {});
test("tes-1.w3 second test in the same file", async () => {});
