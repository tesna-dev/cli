import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Generated } from "./types.ts";
import type { RawTest, Reading, Shape, Truth } from "./replay.ts";

export const put = (dir: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};

const cut = (text: string, max: number) => text.slice(0, max).replace(/&[#\w]*$/, "");

const trim = (testcase: string) =>
  testcase
    .replace(/\stime="[^"]*"/, "")
    .replace(/<system-(?:out|err)>[\s\S]*?<\/system-(?:out|err)>/g, "")
    .replace(/<(failure|error)\b((?:[^>"]|"[^"]*")*?)(\/>|>([\s\S]*?)<\/\1>)/g, (_, tag: string, attrs: string, _all: string, inner?: string) => {
      const kept = attrs.replace(/(\smessage=")([^"]*)"/, (_m, a: string, v: string) => `${a}${cut(v, 600)}"`);
      if (inner === undefined) return `<${tag}${kept}/>`;
      const cdata = inner.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
      return `<${tag}${kept}>${cdata ? `<![CDATA[${cut(cdata[1], 1500)}]]>` : cut(inner, 1500)}</${tag}>`;
    });

export const textOf = (xml: string, key: string) => {
  const suites = [...xml.matchAll(/<testsuite\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/testsuite>/g)];
  const parts = suites.flatMap((s) => {
    const cases = [...s[2].matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].filter((c) => c[1].includes(key.replace(/&/g, "&amp;")) || c[1].includes(key));
    if (!cases.length) return [];
    const attr = (name: string) => s[1].match(new RegExp(`\\s${name}="[^"]*"`))?.[0] ?? "";
    return [`<testsuite${attr("name")}${attr("hostname")}>${cases.map((c) => trim(c[0])).join("")}</testsuite>`];
  });
  return `<testsuites>${parts.join("")}</testsuites>`;
};

export const normalize = (shape: string, id: string, dirs: string[]) => {
  let text = shape.replaceAll(id, "cXXX").replaceAll(`C${id.slice(1)}`, "CXXX");
  for (const d of dirs) text = text.replaceAll(d, "/work");
  return text.replace(/(?<![a-z0-9])c\d{3}(?!\d)/g, "cXXX");
};

export function intern(raw: RawTest[]) {
  const seen = new Map<string, string>();
  const name = (prefix: string, value: unknown) => {
    if (typeof value !== "string" || value === "") return value;
    const k = `${prefix}${value}`;
    if (!seen.has(k)) seen.set(k, `${prefix}${seen.size + 1}`);
    return seen.get(k)!;
  };
  const error = (e: any) => e && { ...e, message: /^(?:\x1b\[\d+m)*Test timeout of \d+ms exceeded\.(?:\x1b\[\d+m)*$/.test(e.message) ? e.message : name("m", e.message), stack: name("s", e.stack), value: name("v", e.value), snippet: name("n", e.snippet), location: e.location && { file: "f", line: 1, column: 1 } };
  const step = (s: any): any => ({ ...s, error: error(s.error), location: s.location && { file: "f", line: 1, column: 1 }, duration: s.duration >= 0 ? 0 : s.duration, steps: s.steps.map(step) });
  return raw.map((r) => ({ ...r, location: r.location && { file: "f", line: 1, column: 1 }, errors: r.errors.map(error), steps: r.steps.map(step) }));
}


export function addShape(shapes: Map<string, Shape>, s: { runner: string; version: string; config: string; command: string; c: Generated; dirs: string[]; truth: Truth; xml: string; raw?: RawTest[]; reading: Reading }) {
  const body = normalize(JSON.stringify({ key: s.c.key, xml: s.xml, raw: s.raw && intern(s.raw) }), s.c.id, s.dirs);
  const id = `${s.config} ${body} ${JSON.stringify(s.truth)}`;
  const existing = shapes.get(id);
  if (existing) {
    existing.count++;
    existing.ids.push(s.c.id);
    if (existing.ids.length <= 12) existing.note += ` | ${s.c.description}`;
    return;
  }
  shapes.set(id, { runner: s.runner, version: s.version, config: s.config, command: s.command, truth: s.truth, ...JSON.parse(body), ids: [s.c.id], count: 1, note: `${s.config} ${s.c.description}`, was: s.reading });
}
