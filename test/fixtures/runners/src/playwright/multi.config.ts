import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  timeout: 2000,
  workers: 1,
  reporter: [["junit", { includeProjectInTestName: process.env.INCLUDE_PROJECT === "1" }]],
  projects: [
    { name: "one", use: { browserName: "chromium" } },
    { name: "two", use: { browserName: "chromium" } },
  ],
});
