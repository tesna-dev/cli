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

function dependencies(dir: string) {
  try {
    const pkg = JSON.parse(read(join(dir, "package.json")));
    return { ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>;
  } catch {
    return {};
  }
}

function manager(root: string, dir: string) {
  const has = (file: string) => existsSync(join(root, dir, file));
  if (has("bun.lock") || has("bun.lockb")) return { lock: true, setup: ["      - uses: oven-sh/setup-bun@v2"], install: "bun install --frozen-lockfile" };
  if (has("pnpm-lock.yaml")) {
    const pinned = /"packageManager"\s*:/.test(read(join(root, dir, "package.json")));
    const options = pinned ? (dir ? [`          package_json_file: ${yaml(`${dir}/package.json`)}`] : []) : ["          version: latest"];
    return { lock: true, setup: ["      - uses: pnpm/action-setup@v4", ...(options.length ? ["        with:", ...options] : [])], install: "pnpm install --frozen-lockfile" };
  }
  if (has("yarn.lock")) return { lock: true, setup: ["      - run: corepack enable"], install: has(".yarnrc.yml") ? "yarn install --immutable" : "yarn install --frozen-lockfile" };
  if (has("package-lock.json")) return { lock: true, setup: [], install: "npm ci" };
  if (has("package.json")) return { lock: false, setup: [], install: "npm install --no-package-lock" };
  return undefined;
}

const yaml = (value: string) => (/^[\w./-]+$/.test(value) ? value : JSON.stringify(value));
const folder = (value: string) => value.trim().replace(/^\.\//, "").replace(/\/+$/, "").replace(/^\.$/, "");

const DEFAULT_DIR = /^\s*defaults:\s*\n\s*run:\s*\n(?:\s*shell:.*\n)?\s*working-directory:\s*["']?([^"'\n#]+)/m;

function provedFolders(text: string) {
  const lines = text.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  const top = lines.slice(0, Math.max(start, 0)).join("\n");
  const body = start < 0 ? lines : lines.slice(start + 1);
  const jobIndent = body.length ? body[0].search(/\S/) : 0;
  const jobs: string[][] = [];
  for (const line of body) {
    const at = line.search(/\S/);
    if (start >= 0 && at < jobIndent) break;
    if (at === jobIndent || !jobs.length) jobs.push([line]);
    else jobs[jobs.length - 1].push(line);
  }
  const workflowDefault = top.match(DEFAULT_DIR)?.[1];
  return jobs.flatMap((job) => {
    const defaults = job.join("\n").match(DEFAULT_DIR)?.[1] ?? workflowDefault;
    const steps: string[] = [];
    let indent = -1;
    for (const line of job) {
      const at = line.search(/\S/);
      if (/^\s*- /.test(line)) {
        steps.push(line);
        indent = at;
      } else if (indent >= 0 && at > indent) steps[steps.length - 1] += `\n${line}`;
      else indent = -1;
    }
    return steps.flatMap((step) => {
      const action = /uses:\s*["']?tesna-dev\/cli@/.test(step);
      if (!action && !/@tesna-dev\/cli\S*\s+prove\b/.test(step)) return [];
      const own = step.match(/working-directory:\s*["']?([^"'\n#]+)/)?.[1];
      if (own !== undefined) return [folder(own)];
      if (action) return [""];
      return [folder(step.match(/\bcd\s+["']?([^\s"'&;]+)/)?.[1] ?? defaults ?? "")];
    });
  });
}

export function tesnaWorkflow(root: string, sub = "") {
  const dir = join(root, ".github", "workflows");
  try {
    const file = readdirSync(dir).find((name) => /\.ya?ml$/.test(name) && provedFolders(read(join(dir, name))).includes(folder(sub)));
    return file ? `.github/workflows/${file}` : undefined;
  } catch {
    return undefined;
  }
}

export function workflowPath(root: string, sub: string) {
  const names = [WORKFLOW, ...(sub ? [`.github/workflows/tesna-${sub.replace(/[^\w.-]+/g, "-")}.yml`] : [])];
  return names.find((name) => !existsSync(join(root, name)));
}

export function workflow(root: string, sub: string, test: string, keyless?: { binding?: string }) {
  const dirs = [...new Set(["", sub])];
  const locked = dirs.filter((d) => manager(root, d)?.lock);
  const workspaces = /"workspaces"\s*:/.test(read(join(root, "package.json"))) || existsSync(join(root, "pnpm-workspace.yaml"));
  const bare = dirs.filter((d) => manager(root, d));
  const unlocked = workspaces || !bare.includes(sub) ? bare.slice(0, 1) : [sub];
  const installs = (locked.length ? locked : unlocked).map((d) => ({ dir: d, pm: manager(root, d)! }));
  const { node, steps } = ciSetup(test, { ...dependencies(root), ...dependencies(join(root, sub)) });
  const inDir = (d: string, indent = "        ") => (d ? [`${indent}working-directory: ${yaml(d)}`] : []);
  const setup = [...new Set(installs.map((i) => i.pm.setup.join("\n")).filter(Boolean))].flatMap((block) => block.split("\n"));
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
    ...(keyless ? ["      id-token: write"] : []),
    "    steps:",
    "      - uses: actions/checkout@v4",
    ...(installs.length ? ["      - uses: actions/setup-node@v4", "        with:", `          node-version: ${node}`, ...setup] : []),
    ...installs.flatMap((i) => [`      - run: ${i.pm.install}`, ...inDir(i.dir)]),
    ...steps.flatMap((step) => [`      - run: ${step}`, ...inDir(sub)]),
    "      - uses: tesna-dev/cli@v0",
    ...(keyless ? [] : ["        with:", "          token: ${{ secrets.TESNA_TOKEN }}"]),
    ...(keyless && (keyless.binding || sub) ? ["        with:"] : []),
    ...(keyless?.binding ? [`          binding: ${JSON.stringify(keyless.binding)}`] : []),
    ...inDir(sub, "          "),
    "",
  ].join("\n");
}

export function ciMode(text: string) {
  const code = text.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  return {
    idToken: /^\s*id-token:\s*write\b/m.test(code),
    binding: /^\s*binding:\s*\S/m.test(code) || /TESNA_BINDING|X-Tesna-Binding/i.test(code),
    key: /^\s*token:\s*\S/m.test(code) || /TESNA_TOKEN/.test(code),
  };
}

const BINDING_LINE = /^(\s*binding:\s*)("[^"]*"|'[^']*'|[^\s#]+)(.*)$/;
const isComment = (line: string) => line.trim().startsWith("#");

export function withBinding(text: string, binding: string) {
  const value = JSON.stringify(binding);
  const lines = text.split("\n");
  let found = false;
  let computed = false;
  const replaced = lines.map((line) => {
    const match = isComment(line) ? null : line.match(BINDING_LINE);
    if (!match) return line;
    found = true;
    computed ||= /^["']?\$/.test(match[2]);
    return `${match[1]}${value}${match[3]}`;
  });
  if (found) return computed ? undefined : replaced.join("\n");
  const steps = lines.flatMap((line, i) => (!isComment(line) && /^\s*(?:- )?uses:\s*["']?tesna-dev\/cli@/.test(line) ? [i] : []));
  if (!steps.length) return undefined;
  for (const i of steps.reverse()) {
    const key = lines[i].search(/uses:/);
    const pad = " ".repeat(key);
    let at = -1;
    for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) >= key); j++) {
      if (lines[j].search(/\S/) === key && /^with:\s*$/.test(lines[j].trim())) {
        at = j;
        break;
      }
    }
    if (at >= 0) lines.splice(at + 1, 0, `${pad}  binding: ${value}`);
    else lines.splice(i + 1, 0, `${pad}with:`, `${pad}  binding: ${value}`);
  }
  return lines.join("\n");
}
