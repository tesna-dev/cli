import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ciSetup } from "./prove.ts";

export const WORKFLOW = ".github/workflows/tesna.yml";

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

function manager(dir: string) {
  const has = (file: string) => existsSync(join(dir, file));
  if (has("bun.lock") || has("bun.lockb")) return { setup: ["      - uses: oven-sh/setup-bun@v2"], install: "bun install --frozen-lockfile" };
  if (has("pnpm-lock.yaml")) {
    const pinned = /"packageManager"\s*:/.test(read(join(dir, "package.json")));
    return { setup: ["      - uses: pnpm/action-setup@v4", ...(pinned ? [] : ["        with:", "          version: latest"])], install: "pnpm install --frozen-lockfile" };
  }
  if (has("yarn.lock")) return { setup: ["      - run: corepack enable"], install: has(".yarnrc.yml") ? "yarn install --immutable" : "yarn install --frozen-lockfile" };
  if (has("package-lock.json")) return { setup: [], install: "npm ci" };
  if (has("package.json")) return { setup: [], install: "npm install" };
  return undefined;
}

export function tesnaWorkflow(root: string) {
  const dir = join(root, ".github", "workflows");
  try {
    const file = readdirSync(dir).find((name) => /\.ya?ml$/.test(name) && /\buses:\s*tesna-dev\/cli@/.test(read(join(dir, name))));
    return file ? `.github/workflows/${file}` : undefined;
  } catch {
    return undefined;
  }
}

export function workflow(root: string, sub: string, test: string) {
  const at = ["", sub].find((d) => manager(join(root, d)));
  const pm = at === undefined ? undefined : manager(join(root, at));
  const { node, steps } = ciSetup(test);
  const yaml = (value: string) => (/^[\w./-]+$/.test(value) ? value : JSON.stringify(value));
  const inDir = (d: string, indent = "        ") => (d ? [`${indent}working-directory: ${yaml(d)}`] : []);
  return [
    "name: Tesna prove",
    "on: pull_request",
    "jobs:",
    "  prove:",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: read",
    "      statuses: write",
    "      pull-requests: write",
    "    steps:",
    "      - uses: actions/checkout@v4",
    ...(pm ? ["      - uses: actions/setup-node@v4", "        with:", `          node-version: ${node}`, ...pm.setup, `      - run: ${pm.install}`, ...inDir(at!)] : []),
    ...steps.flatMap((step) => [`      - run: ${step}`, ...inDir(sub)]),
    "      - uses: tesna-dev/cli@v0",
    "        with:",
    "          token: ${{ secrets.TESNA_TOKEN }}",
    ...inDir(sub, "          "),
    "",
  ].join("\n");
}
