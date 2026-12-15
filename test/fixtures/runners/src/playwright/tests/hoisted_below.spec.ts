import { test as base, expect } from "@playwright/test";
const test = base.extend<{ g: void }>({ g: hoistedG });
test("tes-1.d3 hoisted fixture function below the test", async ({ g }) => {});
async function hoistedG({}: {}, use: () => Promise<void>) {
  expect(1, "hoisted g").toBe(2);
  await use();
}
