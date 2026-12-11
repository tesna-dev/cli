import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tesnaWorkflow, workflow } from "../src/ci.ts";

async function inDir(files: Record<string, string>, fn: (dir: string) => Promise<void> | void) {
  const dir = await mkdtemp(join(tmpdir(), "tesna-ci-test-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(dir, name, ".."), { recursive: true });
      await writeFile(join(dir, name), text);
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the workflow installs with the lockfile's package manager and runs the action", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}" }, (dir) => {
    assert.equal(
      workflow(dir, "", "npx vitest run {files} --reporter=junit --outputFile={junit}"),
      `name: Tesna prove
on: pull_request
jobs:
  prove:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      statuses: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: tesna-dev/cli@v0
        with:
          token: \${{ secrets.TESNA_TOKEN }}
`,
    );
  });
});

test("pnpm, yarn and bun each get their own setup and frozen install", async () => {
  await inDir({ "package.json": "{}", "pnpm-lock.yaml": "" }, (dir) => {
    const yml = workflow(dir, "", "npx vitest run {files}");
    assert.match(yml, /- uses: pnpm\/action-setup@v4\n {8}with:\n {10}version: latest\n {6}- run: pnpm install --frozen-lockfile/);
  });
  await inDir({ "package.json": '{"packageManager":"pnpm@10.1.0"}', "pnpm-lock.yaml": "" }, (dir) => {
    assert.match(workflow(dir, "", ""), /- uses: pnpm\/action-setup@v4\n {6}- run: pnpm install --frozen-lockfile/);
  });
  await inDir({ "package.json": "{}", "yarn.lock": "", ".yarnrc.yml": "" }, (dir) => {
    assert.match(workflow(dir, "", ""), /- run: corepack enable\n {6}- run: yarn install --immutable/);
  });
  await inDir({ "package.json": "{}", "bun.lock": "" }, (dir) => {
    assert.match(workflow(dir, "", "bun test {files}"), /- uses: oven-sh\/setup-bun@v2\n {6}- run: bun install --frozen-lockfile/);
  });
});

test("a package in a subfolder installs at the root and proves in its folder", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}", "apps/web/package.json": "{}" }, (dir) => {
    const yml = workflow(dir, "apps/web", "npx playwright test {files} --reporter=junit");
    assert.match(yml, /- run: npm ci\n {6}- run: npx playwright install --with-deps\n {8}working-directory: apps\/web\n/);
    assert.match(yml, /token: \$\{\{ secrets\.TESNA_TOKEN \}\}\n {10}working-directory: apps\/web\n$/);
  });
  await inDir({ "apps/web/package.json": "{}", "apps/web/package-lock.json": "{}" }, (dir) => {
    assert.match(workflow(dir, "apps/web", ""), /- run: npm ci\n {8}working-directory: apps\/web\n/);
  });
});

test("e2e gets Node 24 and its browsers, and a repo without package.json gets no Node steps", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}" }, (dir) => {
    const yml = workflow(dir, "", "npx e2e run {files} --reporter junit --retries 0 --output .e2e");
    assert.match(yml, /node-version: 24\n/);
    assert.match(yml, /- run: npx e2e-web install chromium --with-deps\n/);
  });
  await inDir({ "go.mod": "module x" }, (dir) => {
    const yml = workflow(dir, "", "go test ./...");
    assert.doesNotMatch(yml, /setup-node|npm/);
    assert.match(yml, /- uses: actions\/checkout@v4\n {6}- uses: tesna-dev\/cli@v0/);
  });
});

test("finds a workflow that already uses the action, whatever its name", async () => {
  await inDir({ ".github/workflows/ci.yml": "jobs:\n  a:\n    steps:\n      - uses: tesna-dev/cli@v0\n", ".github/workflows/lint.yml": "jobs: {}\n" }, (dir) => {
    assert.equal(tesnaWorkflow(dir), ".github/workflows/ci.yml");
  });
  await inDir({ ".github/workflows/lint.yml": "# mentions tesna-dev/cli@v0 in a comment\njobs: {}\n" }, (dir) => {
    assert.equal(tesnaWorkflow(dir), undefined);
  });
  await inDir({}, (dir) => assert.equal(tesnaWorkflow(dir), undefined));
});
