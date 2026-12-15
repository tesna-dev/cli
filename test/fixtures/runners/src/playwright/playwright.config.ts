import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  timeout: 2000,
  workers: 1,
  retries: 0,
  expect: { timeout: 400 },
  reporter: [["junit"]],
  use: { browserName: "chromium" },
});
