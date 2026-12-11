import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tesnaWorkflow, workflow, workflowPath } from "../src/ci.ts";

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

const PW = JSON.stringify({ devDependencies: { "@playwright/test": "1.65.1" } });
const E2E = JSON.stringify({ devDependencies: { e2e: "0.26.1", "@e2e-dev/web": "0.17.2" } });

test("a package in a subfolder installs where the lockfile is and proves in its folder", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}", "apps/web/package.json": PW }, (dir) => {
    const yml = workflow(dir, "apps/web", "npx playwright test {files} --reporter=junit");
    assert.match(yml, /- run: npm ci\n {6}- run: npx --no-install playwright install --with-deps\n {8}working-directory: apps\/web\n/);
    assert.match(yml, /token: \$\{\{ secrets\.TESNA_TOKEN \}\}\n {10}working-directory: apps\/web\n$/);
  });
  await inDir({ "apps/web/package.json": "{}", "apps/web/package-lock.json": "{}" }, (dir) => {
    assert.match(workflow(dir, "apps/web", ""), /- run: npm ci\n {8}working-directory: apps\/web\n/);
  });
  await inDir({ "package.json": "{}", "apps/web/package.json": "{}", "apps/web/pnpm-lock.yaml": "" }, (dir) => {
    const yml = workflow(dir, "apps/web", "");
    assert.match(yml, /- run: pnpm install --frozen-lockfile\n {8}working-directory: apps\/web\n/);
    assert.doesNotMatch(yml, /- run: npm install/);
  });
  await inDir({ "apps/web/package.json": '{"packageManager":"pnpm@10.1.0"}', "apps/web/pnpm-lock.yaml": "" }, (dir) => {
    assert.match(workflow(dir, "apps/web", ""), /- uses: pnpm\/action-setup@v4\n {8}with:\n {10}package_json_file: apps\/web\/package\.json\n/);
  });
});

test("a root and a package that each have a lockfile are both installed", async () => {
  await inDir({ "package.json": "{}", "package-lock.json": "{}", "apps/web/package.json": PW, "apps/web/pnpm-lock.yaml": "" }, (dir) => {
    const yml = workflow(dir, "apps/web", "npx playwright test {files} --reporter=junit");
    assert.match(yml, /- uses: pnpm\/action-setup@v4\n {8}with:\n {10}version: latest\n {6}- run: npm ci\n {6}- run: pnpm install --frozen-lockfile\n {8}working-directory: apps\/web\n {6}- run: npx --no-install playwright/);
  });
});

test("without a lockfile the install does not write one, so the tree stays clean for prove", async () => {
  await inDir({ "package.json": "{}" }, (dir) => {
    assert.match(workflow(dir, "", ""), /- run: npm install --no-package-lock\n/);
  });
});

test("without any lockfile the package that has tesna.yaml is installed, unless the root is a workspace", async () => {
  await inDir({ "package.json": "{}", "apps/web/package.json": "{}" }, (dir) => {
    assert.match(workflow(dir, "apps/web", ""), /node-version: 22\n {6}- run: npm install --no-package-lock\n {8}working-directory: apps\/web\n {6}- uses: tesna-dev/);
  });
  await inDir({ "package.json": '{"workspaces":["apps/*"]}', "apps/web/package.json": "{}" }, (dir) => {
    assert.match(workflow(dir, "apps/web", ""), /node-version: 22\n {6}- run: npm install --no-package-lock\n {6}- uses: tesna-dev/);
  });
});

test("e2e gets Node 24, and its browsers only when its web engine is a dependency", async () => {
  const test = "npx e2e run {files} --reporter junit --retries 0 --output .e2e";
  await inDir({ "package.json": E2E, "package-lock.json": "{}" }, (dir) => {
    const yml = workflow(dir, "", test);
    assert.match(yml, /node-version: 24\n/);
    assert.match(yml, /- run: npx --no-install e2e-web install chromium --with-deps\n/);
  });
  await inDir({ "package.json": JSON.stringify({ devDependencies: { e2e: "0.26.1" } }), "package-lock.json": "{}" }, (dir) => {
    assert.doesNotMatch(workflow(dir, "", test), /e2e-web/);
  });
  await inDir({ "go.mod": "module x" }, (dir) => {
    const yml = workflow(dir, "", "go test ./...");
    assert.doesNotMatch(yml, /setup-node|npm/);
    assert.match(yml, /- uses: actions\/checkout@v4\n {6}- uses: tesna-dev\/cli@v0/);
  });
});

const STEP = (dir?: string) => `      - uses: tesna-dev/cli@v0\n        with:\n          token: x\n${dir ? `          working-directory: ${dir}\n` : ""}`;

test("finds a workflow that already proves this folder, whatever its name", async () => {
  await inDir({ ".github/workflows/ci.yml": `jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n${STEP()}`, ".github/workflows/lint.yml": "jobs: {}\n" }, (dir) => {
    assert.equal(tesnaWorkflow(dir), ".github/workflows/ci.yml");
    assert.equal(tesnaWorkflow(dir, "apps/api"), undefined);
  });
  await inDir({ ".github/workflows/web.yml": `jobs:\n  a:\n    steps:\n${STEP("./apps/web/")}` }, (dir) => {
    assert.equal(tesnaWorkflow(dir, "apps/web"), ".github/workflows/web.yml");
    assert.equal(tesnaWorkflow(dir, "apps/api"), undefined);
    assert.equal(tesnaWorkflow(dir), undefined);
  });
  await inDir({ ".github/workflows/q.yml": 'jobs:\n  a:\n    steps:\n      - uses: "tesna-dev/cli@v0"\n', ".github/workflows/run.yml": "jobs:\n  a:\n    steps:\n      - run: npx @tesna-dev/cli prove\n" }, (dir) => {
    assert.ok(tesnaWorkflow(dir));
  });
  await inDir({ ".github/workflows/lint.yml": "jobs:\n  a:\n    steps:\n      # - uses: tesna-dev/cli@v0\n      - run: echo hi\n" }, (dir) => {
    assert.equal(tesnaWorkflow(dir), undefined);
  });
  await inDir({}, (dir) => assert.equal(tesnaWorkflow(dir), undefined));
});

test("a run step proves the folder its job or its own cd puts it in", async () => {
  const job = "jobs:\n  prove:\n    defaults:\n      run:\n        working-directory: apps/web\n    steps:\n      - uses: actions/checkout@v4\n      - run: npx @tesna-dev/cli prove\n";
  await inDir({ ".github/workflows/ci.yml": job }, (dir) => {
    assert.equal(tesnaWorkflow(dir, "apps/web"), ".github/workflows/ci.yml");
    assert.equal(tesnaWorkflow(dir), undefined);
  });
  await inDir({ ".github/workflows/ci.yml": "jobs:\n  prove:\n    steps:\n      - run: cd apps/api && npx @tesna-dev/cli prove\n" }, (dir) => {
    assert.equal(tesnaWorkflow(dir, "apps/api"), ".github/workflows/ci.yml");
    assert.equal(tesnaWorkflow(dir), undefined);
  });
  const other = "jobs:\n  web:\n    defaults:\n      run:\n        working-directory: apps/web\n    steps:\n      - run: npm test\n  prove:\n    steps:\n      - run: npx @tesna-dev/cli prove\n";
  await inDir({ ".github/workflows/ci.yml": other }, (dir) => {
    assert.equal(tesnaWorkflow(dir), ".github/workflows/ci.yml");
    assert.equal(tesnaWorkflow(dir, "apps/web"), undefined);
  });
  const all = "defaults:\n  run:\n    working-directory: apps/web\njobs:\n  prove:\n    steps:\n      - run: npx @tesna-dev/cli prove\n";
  await inDir({ ".github/workflows/ci.yml": all }, (dir) => {
    assert.equal(tesnaWorkflow(dir, "apps/web"), ".github/workflows/ci.yml");
    assert.equal(tesnaWorkflow(dir), undefined);
  });
  const two = `jobs:\n  prove:\n    steps:\n${STEP()}  deploy:\n    defaults:\n      run:\n        working-directory: apps/web\n    steps:\n      - run: make deploy\n`;
  await inDir({ ".github/workflows/ci.yml": two }, (dir) => {
    assert.equal(tesnaWorkflow(dir), ".github/workflows/ci.yml");
    assert.equal(tesnaWorkflow(dir, "apps/web"), undefined);
  });
});

test("a workflow file that is already there is never replaced", async () => {
  await inDir({}, (dir) => assert.equal(workflowPath(dir, ""), ".github/workflows/tesna.yml"));
  await inDir({ ".github/workflows/tesna.yml": "jobs: {}\n" }, (dir) => {
    assert.equal(workflowPath(dir, ""), undefined);
    assert.equal(workflowPath(dir, "apps/api"), ".github/workflows/tesna-apps-api.yml");
  });
});
