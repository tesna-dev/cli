import { mentions } from "./prove.ts";

export type Flag = {
  kind: "test_file_deleted" | "assertions_removed" | "skip_added" | "only_added" | "test_removed" | "workflow_changed" | "config_changed";
  file: string;
  detail: string;
};

const ASSERT = /\bexpect\s*\(|\bassert\w*\s*[.(:]|^\s*assert\s|\.should\b|\brequire\.\w+\(|\bt\.(Error|Fatal)f?\(/;
const SKIP =
  /\b(it|test|describe|context|suite)\.(skip|skipIf|runIf|todo|fixme)\b|(?<![.\w])x(it|describe|test)\s*\(|@pytest\.mark\.(skip|xfail)|@(unittest\.)?skip\b|\bt\.Skip(f|Now)?\(|@Disabled\b|@Ignore\b/;
const ONLY = /\b(it|test|describe|context|suite)\.only\b|(?<![.\w])f(it|describe)\s*\(/;
const MARKERS = [
  ["skip_added", SKIP, "skips a test"],
  ["only_added", ONLY, "runs only this test, so the others are skipped"],
] as const;

export function tamperFlags(diff: string, keys: (string | null)[]): Flag[] {
  const files: { file: string; deleted: boolean; removed: string[]; added: string[] }[] = [];
  for (const line of diff.split("\n")) {
    const header = line.match(/^diff --git a\/.+ b\/(.+)$/);
    if (header) files.push({ file: header[1], deleted: false, removed: [], added: [] });
    const f = files.at(-1);
    if (!f || header) continue;
    if (line.startsWith("deleted file mode")) f.deleted = true;
    else if (line.startsWith("-") && !line.startsWith("---")) f.removed.push(line.slice(1));
    else if (line.startsWith("+") && !line.startsWith("+++")) f.added.push(line.slice(1));
  }
  const count = (lines: string[], re: RegExp) => lines.filter((l) => re.test(l)).length;
  const flags: Flag[] = [];
  for (const f of files) {
    if (f.deleted) {
      flags.push({ kind: "test_file_deleted", file: f.file, detail: "test file deleted" });
      continue;
    }
    const gone = count(f.removed, ASSERT);
    const came = count(f.added, ASSERT);
    if (gone > came) {
      flags.push({ kind: "assertions_removed", file: f.file, detail: `${gone} assertion${gone === 1 ? "" : "s"} removed, ${came} added` });
    }
    for (const [kind, re, what] of MARKERS) {
      const line = f.added.find((l) => re.test(l));
      if (line && count(f.added, re) > count(f.removed, re)) flags.push({ kind, file: f.file, detail: `${what}: ${line.trim().slice(0, 80)}` });
    }
  }
  const added = files.flatMap((f) => f.added);
  for (const key of keys) {
    if (!key || added.some((l) => mentions(l, key))) continue;
    const from = files.find((f) => f.removed.some((l) => mentions(l, key)));
    if (from) flags.push({ kind: "test_removed", file: from.file, detail: `the test for ${key} was removed` });
  }
  return flags;
}

export const workflowFlags = (files: string[]): Flag[] =>
  files.map((file) => ({ kind: "workflow_changed", file, detail: "runs Tesna and changed here: read it before you trust this result" }));

export const configFlags = (changes: { file: string; keys: readonly string[] }[]): Flag[] =>
  changes.map(({ file, keys }) => ({ kind: "config_changed", file, detail: `${keys.join(", ")} changed here: read it before you trust this result` }));
