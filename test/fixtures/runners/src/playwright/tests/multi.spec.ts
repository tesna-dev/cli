import { test, expect } from "@playwright/test";
test.beforeEach(({}, info) => {
  if (info.project.name === "two" && info.title.startsWith("tes-1.m2")) throw new Error("hook only in project two");
});
test("tes-1.m1 body fails in both projects", async () => {
  expect(1).toBe(2);
});
test("tes-1.m2 body fails in one, hook in the other", async () => {
  expect(1).toBe(2);
});
