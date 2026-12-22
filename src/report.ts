import { assumedNote, flagsTitle, type Kind, type Result, rerunSilent, runCounts, tally, type Verdict } from "./prove.ts";

type Out = { isTTY?: boolean; write(text: string): unknown };

const WORDS: Record<Kind, string> = {
  proven: "proven",
  guard: "guard: still passes",
  proves_nothing: "proves nothing",
  no_baseline: "didn't run before",
  flaky: "flaky",
  fails: "fails",
  not_run: "didn't run",
  not_automated: "not automated",
};

const ADVICE: Partial<Record<Kind, string>> = {
  proves_nothing: "make it fail first, or have a person mark it as a guard",
  fails: "fix the code, not the test case",
  no_baseline: "it must run on the base commit and fail there: the file may crash, or the app may not start",
  flaky: "make the test give the same result every time, then run prove again",
  not_run: "put the test key in the test's name, or run with --verbose",
  not_automated: "write the test, then run tesna link <TEST_KEY> <file>",
};

const SILENT_WORD = "no rerun result";

const SILENT_ADVICE = "the run wrote no report, so check the test command for a crash, a failing step before the tests or too little memory, then run prove again";

const STYLE: Record<Kind, [string, number]> = {
  proven: ["✓", 32],
  guard: ["✓", 32],
  proves_nothing: ["✗", 33],
  no_baseline: ["✗", 33],
  flaky: ["~", 33],
  fails: ["✗", 31],
  not_run: ["✗", 33],
  not_automated: ["·", 2],
};

export const useColor = (stream: Out, env = process.env) => Boolean(stream.isTTY) && !env.NO_COLOR && env.TERM !== "dumb";

export function progress(stream: Out, live = true) {
  const tty = Boolean(stream.isTTY) && live;
  let text = "";
  let since = 0;
  let timer: NodeJS.Timeout | undefined;
  const draw = () => stream.write(`\r\x1b[2K${text}${Date.now() - since >= 1000 ? ` ${Math.floor((Date.now() - since) / 1000)}s` : ""}`);
  return {
    set(next: string) {
      text = next;
      if (!tty) return stream.write(`${next}\n`);
      since = Date.now();
      draw();
      timer ??= setInterval(draw, 1000).unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (tty && text) stream.write("\r\x1b[2K");
      text = "";
    },
  };
}

const NOT_PROVEN = "   not proven";

const clip = (s: string, width: number) => (s.length > width ? `${s.slice(0, Math.max(0, width - 1))}…` : s);

export function wrap(text: string, width: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) (lines.push(line), (line = word));
    else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

export function renderReport(r: Result, { color, width }: { color: boolean; width: number }) {
  const paint = (s: string, code: number) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const t = tally(r.verdicts);
  const word = (v: Verdict) => `${rerunSilent(v) ? SILENT_WORD : WORDS[v.verdict]}${v.assumed ? " (assumed)" : ""}`;
  const wordW = Math.max(...r.verdicts.map((v) => word(v).length));
  const outcome = (v: Verdict) => (v.before && v.after ? runCounts(v) || `${v.before} → ${v.after}` : "");
  const outW = Math.max(...r.verdicts.map((v) => outcome(v).length));
  const room = (tailW: number) => width - 6 - wordW - (outW ? outW + 2 : 0) - tailW;
  const roomy = room(NOT_PROVEN.length) >= 24;
  const tail = (v: Verdict) => (roomy && v.verdict === "flaky" && outcome(v) ? NOT_PROVEN : "");
  const tailW = Math.max(...r.verdicts.map((v) => tail(v).length));
  const titleW = Math.min(Math.max(12, room(tailW)), Math.max(...r.verdicts.map((v) => v.title.length)));
  const lines = [`tesna prove: ${r.stories.join(", ")} on ${r.commit.slice(0, 7)}${r.base ? `, base ${r.base.slice(0, 7)}` : ""}`];
  for (const story of r.stories) {
    const rows = r.verdicts.filter((v) => v.story === story);
    if (!rows.length) continue;
    lines.push("", paint(clip(`${story}  ${rows[0].story_title ?? ""}`.trim(), width), 1));
    for (const v of rows) {
      const [glyph, code] = STYLE[v.verdict];
      lines.push(`  ${paint(`${glyph} ${word(v).padEnd(wordW)}`, code)}  ${clip(v.title, titleW).padEnd(titleW)}${outW ? `  ${outcome(v)}${tail(v)}` : ""}`.trimEnd());
      for (const line of (v.message ?? "").split("\n").filter(Boolean)) lines.push(paint(`      ${clip(line, width - 6)}`, 2));
      for (const line of wrap(v.advice ?? "", width - 6)) lines.push(paint(`      ${line}`, 2));
    }
  }
  if (r.flags?.length) {
    lines.push("", paint(flagsTitle(r.flags), 1));
    for (const f of r.flags) lines.push(`  ! ${f.file}`, paint(`      ${clip(f.detail, width - 6)}`, 2));
  }
  lines.push("", t.total || !t.assumed ? `${t.proven} of ${t.total} agreed tests proven${(t.problems.length && t.assumed) || t.unagreed.length ? "" : ": failed before your change, pass with it"}.` : "No agreed tests to prove yet.");
  if (t.assumed) lines.push(assumedNote(t));
  if (t.guard) lines.push(`${t.guard}.`);
  if (r.notes?.length) lines.push("", ...r.notes);
  if (t.problems.length) {
    const silent = r.verdicts.filter(rerunSilent).length;
    const advice = (p: (typeof t.problems)[number]) => (p.kind === "flaky" && silent ? [...(p.count > silent ? [`  ${p.count - silent} flaky: ${ADVICE.flaky}`] : []), `  ${silent} gave no result when run again: ${SILENT_ADVICE}`] : [`  ${p.text}: ${ADVICE[p.kind]}`]);
    lines.push("", "Next:", ...t.problems.flatMap(advice));
  }
  return lines.join("\n");
}
