import { assumedNote, isOk, labelOf, passes, type Result, tally, type Verdict } from "./prove.ts";

const esc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export function artifactIdentifier(sub = "") {
  const clean = sub
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean ? `tesna-prove-${clean}`.slice(0, 64).replace(/[._-]+$/, "") : "tesna-prove";
}

export function artifactTitle(r: Result, sub = "") {
  const t = tally(r.verdicts);
  const scope = r.stories.length ? r.stories.slice(0, 3).join(", ") + (r.stories.length > 3 ? ` +${r.stories.length - 3}` : "") : "Proof report";
  const prefix = sub ? `Tesna prove (${sub})` : "Tesna prove";
  const ratio = t.total ? `${t.proven}/${t.total} proven` : t.guard || "no agreed checks";
  return `${prefix} · ${scope} (${ratio})`.slice(0, 140);
}

export type OverallProof = "proven" | "guard" | "proves_nothing" | "no_baseline" | "flaky" | "fails" | "not_run";

export function overallProof(verdicts: Verdict[]): OverallProof | undefined {
  if (!verdicts.length) return "not_run";
  if (verdicts.some((v) => v.verdict === "fails")) return "fails";
  if (verdicts.some((v) => v.verdict === "flaky")) return "flaky";
  if (verdicts.some((v) => v.verdict === "proves_nothing")) return "proves_nothing";
  if (verdicts.some((v) => v.verdict === "no_baseline")) return "no_baseline";
  if (verdicts.some((v) => v.verdict === "not_run" || v.verdict === "not_automated")) return "not_run";
  if (tally(verdicts).unagreed.length) return undefined;
  if (verdicts.some((v) => v.verdict === "proven")) return "proven";
  return "guard";
}

function category(v: Verdict): "proven" | "guard" | "problem" {
  if (v.verdict === "proven") return "proven";
  if (v.verdict === "guard") return "guard";
  return "problem";
}

function outcomeChip(o: Verdict["before"] | Verdict["after"]) {
  if (!o || o === "missing") return `<span class="chip muted">not run</span>`;
  if (o === "passed") return `<span class="chip pass">passed</span>`;
  if (o === "failed" || o === "errored") return `<span class="chip fail">${esc(o)}</span>`;
  return `<span class="chip muted">${esc(o)}</span>`;
}

function verdictChip(v: Verdict) {
  if (v.verdict === "proven") return `<span class="chip pass">proven</span>`;
  if (v.verdict === "guard") return `<span class="chip pass">guard</span>`;
  if (v.verdict === "fails") return `<span class="chip fail">fails</span>`;
  if (v.verdict === "proves_nothing" || v.verdict === "no_baseline" || v.verdict === "flaky") return `<span class="chip warn">${esc(v.verdict.replaceAll("_", " "))}</span>`;
  return `<span class="chip muted">${esc(v.verdict.replaceAll("_", " "))}</span>`;
}

export function renderHtmlReport(r: Result, options: { sub?: string; env?: string } = {}) {
  const t = tally(r.verdicts);
  const overall = overallProof(r.verdicts);
  const ok = r.ok ?? passes(r.verdicts);
  const state = ok ? "Proven" : (overall?.replaceAll("_", " ") ?? "not agreed yet");
  const sub = options.sub ?? "";
  const envName = options.env ?? "Web";
  const headShort = r.commit.slice(0, 7);
  const baseShort = r.base ? r.base.slice(0, 7) : "";
  const counts = {
    all: r.verdicts.length,
    proven: r.verdicts.filter((v) => v.verdict === "proven").length,
    guard: r.verdicts.filter((v) => v.verdict === "guard").length,
    problem: r.verdicts.filter((v) => !isOk(v)).length,
  };

  const rows = r.verdicts
    .map((v) => {
      const cat = category(v);
      const msg = v.message ? `<details class="log"><summary>Failure details</summary><pre>${esc(v.message.slice(0, 4000))}</pre></details>` : "";
      const key = v.test_key ? `<span class="key">${esc(v.test_key)}</span>` : "";
      const assumed = v.assumed ? ` <span class="chip warn">assumed</span>` : "";
      return `<tr data-cat="${cat}">
        <td>
          <div class="case-title">${esc(v.title)}${assumed}</div>
          <div class="case-sub"><span class="story">${esc(v.story)}</span>${key}</div>
          ${msg}
        </td>
        <td>${outcomeChip(v.before)}</td>
        <td>${outcomeChip(v.after)}</td>
        <td>${verdictChip(v)}<div class="verdict-note">${esc(labelOf(v))}</div></td>
      </tr>`;
    })
    .join("\n");

  const flagsHtml = r.flags?.length
    ? `<section class="panel flags">
        <h2>Changed tests worth a look (${r.flags.length})</h2>
        <ul>${r.flags.map((f) => `<li><code>${esc(f.file)}</code> — <strong>${esc(f.kind)}</strong>: ${esc(f.detail)}</li>`).join("")}</ul>
      </section>`
    : "";

  const assumedHtml = t.assumed ? `<p class="notice">${esc(assumedNote(t))}</p>` : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(artifactTitle(r, sub))}</title>
<style>
:root{color-scheme:dark light;--bg:#090b0e;--panel:#12161d;--surface:#0e1218;--line:#1f2631;--ink:#edf1f7;--soft:#b8c1d1;--muted:#7d8799;--pass:#22d392;--pass-bg:rgba(34,211,146,.14);--fail:#f25c66;--fail-bg:rgba(242,92,102,.14);--warn:#f5a524;--warn-bg:rgba(245,165,36,.14)}
@media (prefers-color-scheme:light){:root{--bg:#f8f9fa;--panel:#ffffff;--surface:#f3f4f6;--line:#e5e7eb;--ink:#111827;--soft:#374151;--muted:#6b7280;--pass:#059669;--pass-bg:#ecfdf5;--fail:#dc2626;--fail-bg:#fef2f2;--warn:#b45309;--warn-bg:#fffbeb}}
*{box-sizing:border-box;margin:0}
body{font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--ink);padding:24px;line-height:1.45}
.wrap{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 20px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.h-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h1{font-size:18px;font-weight:700;letter-spacing:-.02em}
.meta{margin-top:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:8px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.kpi{padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.kpi-l{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.kpi-v{margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:22px;font-weight:700}
.filters{display:flex;flex-wrap:wrap;gap:6px}
.fbtn{position:relative;font:inherit;font-size:12px;font-weight:600;padding:6px 11px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--soft);cursor:pointer}
.fbtn input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.fbtn:has(:checked){border-color:var(--pass);color:var(--ink);background:var(--pass-bg)}
.fbtn:has(:focus-visible){outline:2px solid var(--pass);outline-offset:2px}
.wrap:has([value="proven"]:checked) tr[data-cat]:not([data-cat="proven"]),.wrap:has([value="guard"]:checked) tr[data-cat]:not([data-cat="guard"]),.wrap:has([value="problem"]:checked) tr[data-cat]:not([data-cat="problem"]){display:none}
.panel{border:1px solid var(--line);border-radius:12px;background:var(--panel);overflow:hidden}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;padding:10px 14px;background:var(--surface);border-bottom:1px solid var(--line);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
td{padding:12px 14px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:none}
.case-title{font-weight:600;color:var(--ink)}
.case-sub{margin-top:3px;display:flex;flex-wrap:wrap;gap:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--muted)}
.story{color:var(--soft);font-weight:600}
.verdict-note{margin-top:4px;font-size:11px;color:var(--muted)}
.chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:600;white-space:nowrap}
.chip.pass{background:var(--pass-bg);color:var(--pass)}
.chip.fail{background:var(--fail-bg);color:var(--fail)}
.chip.warn{background:var(--warn-bg);color:var(--warn)}
.chip.muted{background:var(--surface);color:var(--muted)}
.log{margin-top:8px}
.log summary{font-size:12px;color:var(--fail);cursor:pointer;font-weight:500}
.log pre{margin-top:6px;padding:10px 12px;border-radius:8px;background:var(--surface);border:1px solid var(--line);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--soft);overflow-x:auto;white-space:pre-wrap}
.flags{padding:14px 18px}
.flags h2{font-size:13px;font-weight:700;color:var(--warn);margin-bottom:8px}
.flags ul{padding-left:18px;font-size:12px;color:var(--soft);display:flex;flex-direction:column;gap:4px}
.notice{padding:11px 14px;border-radius:10px;border:1px solid var(--line);background:var(--warn-bg);color:var(--warn);font-size:12px}
.foot{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--muted)}
</style>
</head>
<body>
<div class="wrap">
  <header class="head">
    <div>
      <div class="h-row">
        <h1>Tesna prove${sub ? ` · ${esc(sub)}` : ""}${r.stories.length ? ` · ${esc(r.stories.join(", "))}` : ""}</h1>
        <span class="chip ${ok ? "pass" : overall === "fails" ? "fail" : "warn"}">${esc(state)}</span>
      </div>
      <div class="meta">
        <span>${baseShort ? `Base ${esc(baseShort)} → ` : ""}PR ${esc(headShort)}</span>
        <span>·</span>
        <span>${esc(envName)}</span>
        <span>·</span>
        <span>${t.total || !t.assumed ? `${t.proven} of ${t.total} agreed tests proven` : "No agreed tests to prove yet"}${t.guard ? ` · ${esc(t.guard)}` : ""}</span>
      </div>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="kpi-l">Proven</div><div class="kpi-v" style="color:var(--pass)">${counts.proven}</div></div>
    <div class="kpi"><div class="kpi-l">Guards</div><div class="kpi-v">${counts.guard}</div></div>
    <div class="kpi"><div class="kpi-l">Problems</div><div class="kpi-v" style="color:${counts.problem ? "var(--fail)" : "var(--ink)"}">${counts.problem}</div></div>
    <div class="kpi"><div class="kpi-l">Commit</div><div class="kpi-v">${esc(headShort)}</div></div>
  </section>

  ${assumedHtml}

  <div class="filters" role="radiogroup" aria-label="Filter verdicts">
    <label class="fbtn"><input type="radio" name="verdict" value="all" checked>All (${counts.all})</label>
    <label class="fbtn"><input type="radio" name="verdict" value="proven">Proven (${counts.proven})</label>
    <label class="fbtn"><input type="radio" name="verdict" value="guard">Guards (${counts.guard})</label>
    <label class="fbtn"><input type="radio" name="verdict" value="problem">Problems (${counts.problem})</label>
  </div>

  <div class="panel">
    <table>
      <thead>
        <tr><th>Test case</th><th style="width:105px">Before</th><th style="width:105px">After</th><th style="width:220px">Verdict</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>

  ${flagsHtml}

  <footer class="foot">
    <span>${esc(artifactIdentifier(sub))} · commit ${esc(r.commit)}</span>
    <span>Self-contained verification artifact · tesna.dev</span>
  </footer>
</div>
</body>
</html>`;
}
