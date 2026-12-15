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

const KEY = /^(["']?)([\w.-]+)\1\s*:(?=\s|$)/;
const USES = /^(\s*(?:- +)?)uses:\s*(?:"tesna-dev\/cli@[^"\s]*"|'tesna-dev\/cli@[^'\s]*'|tesna-dev\/cli@[^\s#"']*)\s*(?:#.*)?$/;
const TESNA_USES = /^\s*(?:- +)?uses:\s*["']?tesna-dev\/cli@/;
const BLOCK_HEADER = /^(\s*(?:- +)*)(?:["']?[\w.-]+["']?\s*:\s+)?[|>][+-]?\d?[+-]?\s*(?:#.*)?$/;
const BINDING_ENTRY = /^(\s*)((?:"binding"|'binding'|binding)\s*:)(\s*)(.*)$/;
const QUOTED = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/;
const indentOf = (line: string) => line.search(/\S/);
const pad = (n: number) => " ".repeat(n);
const noCr = (line: string) => line.replace(/\r$/, "");

function liveLines(lines: string[]) {
  let limit = -1;
  return lines.map((line) => {
    const blank = line.trim() === "";
    const inside = limit >= 0 && (blank || indentOf(line) > limit);
    if (!inside) limit = -1;
    const live = !inside && !blank && !line.trim().startsWith("#");
    const header = live ? BLOCK_HEADER.exec(line) : null;
    if (header) limit = header[1].length;
    return live;
  });
}

type Step = { uses: number; col: number; indent: number; withAt?: number; bindings: number[] };

function tesnaSteps(lines: string[]): Step[] | undefined {
  const live = liveLines(lines);
  const steps: Step[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!live[i] || !TESNA_USES.test(lines[i])) continue;
    const head = USES.exec(lines[i]);
    if (!head) return undefined;
    const col = head[1].length;
    let start = /- +$/.test(head[1]) ? i : -1;
    for (let j = i - 1; j >= 0 && start < 0; j--) {
      if (!live[j]) continue;
      const dash = /^(\s*- +)/.exec(lines[j]);
      if (dash && dash[1].length === col) start = j;
      else if (indentOf(lines[j]) < col) return undefined;
    }
    if (start < 0) return undefined;
    let end = lines.length;
    for (let k = i + 1; k < lines.length; k++) {
      if (live[k] && indentOf(lines[k]) < col) {
        end = k;
        break;
      }
    }
    const entries: { at: number; key: string; rest: string }[] = [];
    for (let l = start; l < end; l++) {
      if (!live[l] || (l !== start && indentOf(lines[l]) > col)) continue;
      const content = lines[l].slice(col);
      const key = KEY.exec(content);
      if (!key) return undefined;
      entries.push({ at: l, key: key[2], rest: content.slice(key[0].length).trim() });
    }
    if (entries.filter((e) => e.key === "uses").length !== 1) return undefined;
    const next = live.findIndex((on, k) => k > i && on);
    if (next >= 0 && next < end && indentOf(lines[next]) > col) return undefined;
    const step: Step = { uses: i, col, indent: col + 2, bindings: [] };
    const withs = entries.filter((e) => e.key === "with");
    if (withs.length > 1) return undefined;
    if (withs.length) {
      const [w] = withs;
      if (w.rest !== "" && !w.rest.startsWith("#")) return undefined;
      step.withAt = w.at;
      let child = -1;
      let last = "";
      for (let l = w.at + 1; l < end; l++) {
        if (!live[l]) continue;
        const at = indentOf(lines[l]);
        if (at <= col) break;
        if (child < 0) {
          child = at;
          step.indent = at;
        }
        if (at < child) return undefined;
        if (at > child) {
          if (last === "binding") return undefined;
          continue;
        }
        const key = KEY.exec(lines[l].slice(child));
        if (!key) return undefined;
        last = key[2];
        if (last === "binding") step.bindings.push(l);
      }
    }
    steps.push(step);
  }
  return steps;
}

function rewrite(line: string, value: string) {
  const m = BINDING_ENTRY.exec(line);
  if (!m) return undefined;
  const [, lead, key, gap, rest] = m;
  const quoted = QUOTED.exec(rest);
  let current: string;
  let tail: string;
  if (quoted) {
    current = quoted[0];
    tail = rest.slice(current.length);
  } else if (rest === "" || rest.startsWith("#")) {
    current = "";
    tail = rest;
  } else if (/^[|>[{&*!%@`"']/.test(rest)) {
    return undefined;
  } else {
    const plain = /^(.*?)(\s+#.*)?$/.exec(rest) as RegExpExecArray;
    current = plain[1];
    tail = plain[2] ?? "";
    if (/:(\s|$)/.test(current)) return undefined;
  }
  if (!/^\s*(?:#.*)?$/.test(tail) || /\$\{\{|^["']?\$/.test(current)) return undefined;
  return current === "" ? `${lead}${key}${gap || " "}${value}${tail ? ` ${tail}` : ""}` : `${lead}${key}${gap}${value}${tail}`;
}

const commentOf = (line: string) => /\s#.*$/.exec(line)?.[0] ?? "";

function sound(before: string[], after: string[], value: string) {
  const was = tesnaSteps(before.map(noCr));
  const now = tesnaSteps(after.map(noCr));
  if (!was || !now || was.length !== now.length) return false;
  const holds = now.every((s) => {
    if (s.bindings.length !== 1) return false;
    const m = BINDING_ENTRY.exec(noCr(after[s.bindings[0]]));
    return Boolean(m) && (m as RegExpExecArray)[4].startsWith(value) && /^\s*(?:#.*)?$/.test((m as RegExpExecArray)[4].slice(value.length));
  });
  if (!holds) return false;
  let i = 0;
  for (const line of after) {
    const old = before[i];
    if (line === old) i++;
    else if (old !== undefined && BINDING_ENTRY.test(noCr(old)) && BINDING_ENTRY.test(noCr(line)) && (BINDING_ENTRY.exec(noCr(old)) as RegExpExecArray)[2] === (BINDING_ENTRY.exec(noCr(line)) as RegExpExecArray)[2] && commentOf(old) === commentOf(line)) i++;
    else if (!/^\s*(?:with:|binding: ".*")\r?$/.test(line)) return false;
  }
  return i === before.length;
}

export function carriesBinding(text: string) {
  const lines = text.split("\n").map(noCr);
  return (tesnaSteps(lines) ?? []).some((s) => s.bindings.some((at) => /^\s*["']?binding["']?\s*:\s*[^\s#]/.test(lines[at])));
}

export function withBinding(text: string, binding: string) {
  const value = JSON.stringify(binding);
  const raw = text.split("\n");
  const lines = raw.map(noCr);
  const steps = tesnaSteps(lines);
  if (!steps?.length) return undefined;
  const out = [...raw];
  const eol = text.includes("\r\n") ? "\r" : "";
  for (const s of [...steps].reverse()) {
    if (s.bindings.length > 1) return undefined;
    if (s.bindings.length) {
      const at = s.bindings[0];
      const line = rewrite(lines[at], value);
      if (line === undefined) return undefined;
      out[at] = line + (raw[at].endsWith("\r") ? "\r" : "");
      continue;
    }
    const anchor = s.withAt ?? s.uses;
    const added = s.withAt === undefined ? [`${pad(s.col)}with:`, `${pad(s.col + 2)}binding: ${value}`] : [`${pad(s.indent)}binding: ${value}`];
    const end = raw[anchor].endsWith("\r") ? "\r" : eol;
    if (anchor === raw.length - 1 && end) return undefined;
    out.splice(anchor + 1, 0, ...added.map((line) => line + end));
  }
  return sound(raw, out, value) ? out.join("\n") : undefined;
}
