import { readFileSync } from "node:fs";
import { artifactIdentifier, artifactTitle, renderHtmlReport } from "./html-report.ts";
import { type Result, summaryMarkdown, tally } from "./prove.ts";

export const marker = (sub = "") => `<!-- tesna-prove${sub && ` ${sub}`} -->`;

export function statusDescription(r: Result) {
  const t = tally(r.verdicts);
  const head = t.total || !t.assumed ? `${t.proven} of ${t.total} agreed tests proven${t.total && !t.problems.length ? ": failed before, pass after" : ""}` : t.agreed ? "No agreed tests to prove yet" : "No agreed tests yet";
  const text = `${head}${[t.assumed && `${t.assumed} assumed, not agreed yet`, ...t.problems.map((p) => p.text), t.guard].filter(Boolean).map((s) => ` · ${s}`).join("")}`;
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

export const commentBody = (r: Result, sub = "") => `${marker(sub)}\n${summaryMarkdown(r)}\n<sub>Checked by [Tesna](https://tesna.dev).</sub>\n`;

async function api(env: NodeJS.ProcessEnv, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  const res = await fetch(`${(env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "")}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.TESNA_GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const message = ((await res.json().catch(() => ({}))) as { message?: string }).message;
    throw Object.assign(new Error(`${method} ${path} answered ${res.status}${message ? `: ${message}` : ""}`), { status: res.status });
  }
  return res.json().catch(() => ({}));
}

async function attempt(what: string, permission: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    const status = (e as { status?: number }).status;
    const hint = status === 403 || status === 404 ? ` Give the job \`${permission}: write\` (pull requests from forks only get a read-only token).` : "";
    process.stderr.write(`tesna: couldn't ${what}: ${e instanceof Error ? e.message : e}.${hint}\n`);
  }
}

function pullRequestNumber(env: NodeJS.ProcessEnv) {
  try {
    const n = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8")).pull_request?.number;
    return Number.isInteger(n) ? (n as number) : undefined;
  } catch {
    return undefined;
  }
}

export async function publish(r: Result, env = process.env, sub = "") {
  const repo = env.GITHUB_REPOSITORY;
  const number = pullRequestNumber(env);
  if (!env.TESNA_GITHUB_TOKEN || !repo || !number) return;
  if (env.TESNA_STATUS !== "false") {
    const run = env.GITHUB_RUN_ID && `${env.GITHUB_SERVER_URL || "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
    await attempt("set the commit status", "statuses", () =>
      api(env, "POST", `/repos/${repo}/statuses/${r.commit}`, {
        state: r.ok ? "success" : "failure",
        context: sub ? `Tesna prove (${sub})` : "Tesna prove",
        description: statusDescription(r),
        ...(run && { target_url: run }),
      }),
    );
  }
  if (env.TESNA_COMMENT !== "false") {
    await attempt("write the pull request comment", "pull-requests", async () => {
      const base = `/repos/${repo}/issues`;
      for (let page = 1; ; page++) {
        const comments = (await api(env, "GET", `${base}/${number}/comments?per_page=100&page=${page}`)) as { id: number; body?: string }[];
        const mine = comments.find((c) => c.body?.includes(marker(sub)));
        if (mine) return api(env, "PATCH", `${base}/comments/${mine.id}`, { body: commentBody(r, sub) });
        if (comments.length < 100) return api(env, "POST", `${base}/${number}/comments`, { body: commentBody(r, sub) });
      }
    });
  }
  if (env.TESNA_ARTIFACT !== "false") {
    const identifier = artifactIdentifier(sub);
    await attempt("publish the pull request artifact", "pull-requests", () =>
      api(
        env,
        "POST",
        `/repos/${repo}/pulls/${number}/artifacts/${encodeURIComponent(identifier)}`,
        {
          title: artifactTitle(r, sub),
          content_type: "text/html",
          content: renderHtmlReport(r, { sub, env: env.TESNA_ENV || "Web" }),
          commit_sha: r.commit,
        },
        { "X-GitHub-Api-Version": "2026-03-10" },
      ),
    );
  }
}
