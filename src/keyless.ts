import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { callTool, CliError, EXIT } from "./cli.ts";

export const BINDING_HEADER = "X-Tesna-Binding";
export const INIT_CI = "npx @tesna-dev/cli init --ci";
export const WAIT_SECONDS = 600;

const BINDING_SHAPE = /^[\w-]{20,200}$/;
const REPOSITORY_SHAPE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

export type Env = Record<string, string | undefined>;

export const oidcAvailable = (env: Env = process.env) => Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);

export async function githubToken(tesnaUrl: string, env: Env = process.env) {
  const hint = "Check that the job has `permissions: id-token: write`.";
  let res: Response;
  try {
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL as string);
    url.searchParams.set("audience", new URL(tesnaUrl).origin);
    res = await fetch(url, { headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new CliError(`Can't reach GitHub to get this job's identity token. Run the job again. ${hint}`, EXIT.unreachable);
  }
  const body = (await res.json().catch(() => ({}))) as { value?: unknown };
  if (!res.ok || typeof body.value !== "string" || !body.value) {
    throw new CliError(`GitHub didn't give this job an identity token (it answered ${res.status}). ${hint}`, EXIT.failed);
  }
  return body.value;
}

type Refusal = { error?: unknown; code?: unknown };

export function errorText(body: { error?: unknown }) {
  const e = body.error;
  const text = typeof e === "string" ? e : e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : "";
  return text.trim().replace(/[.\s]+$/, "");
}

const LOCAL_HOST = /^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/;

export function refuseInsecure(url: string) {
  const { protocol, hostname, origin } = new URL(url);
  if (protocol === "http:" && !LOCAL_HOST.test(hostname)) {
    throw new CliError(`Keyless CI won't send GitHub's identity token or a binding code over plain http to ${origin}. Set TESNA_URL to its https address.`, EXIT.usage);
  }
}

export async function fetchSameOrigin(url: string, init: RequestInit) {
  const origin = new URL(url).origin;
  let target = url;
  let current = init;
  for (let hops = 0; hops < 5; hops++) {
    const res = await fetch(target, { ...current, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    const next = new URL(location, target);
    if (next.origin !== origin) {
      throw new CliError(`Tesna answered with a redirect to another address (${next.origin}). The CLI doesn't send a GitHub identity token, a binding code or a request code to another address, so it stopped. Check that TESNA_URL is the address Tesna itself serves.`, EXIT.failed);
    }
    target = next.href;
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && current.method === "POST")) current = { ...current, method: "GET", body: undefined };
  }
  throw new CliError("Tesna redirected the request too many times. Check that TESNA_URL is the address Tesna itself serves.", EXIT.failed);
}

export function refusalError(status: number, body: Refusal, env: Env = process.env) {
  const repository = env.GITHUB_REPOSITORY || "This repository";
  const event = env.GITHUB_EVENT_NAME || "this kind of";
  const asked = env.GITHUB_REPOSITORY ? ` --repository ${env.GITHUB_REPOSITORY}` : "";
  const known: Record<string, [string, number]> = {
    invalid_token: [`Tesna didn't accept this job's GitHub identity token. Check that the job has \`permissions: id-token: write\` and that TESNA_URL is the Tesna address you ran \`tesna init --ci\` against.`, EXIT.usage],
    repository_not_trusted: [`${repository} isn't trusted by a Tesna project, or the binding code in the workflow is missing, wrong, expired (a code works for one day) or already used. Run \`${INIT_CI}\` in the repository: it asks Tesna again, you approve the link, and it updates the binding code in the workflow, which you commit. If Tesna answers that the repository is already trusted, a workspace owner or admin revokes its entry in Settings > API keys first (for example after the repository was deleted and re-created), then run it again.`, EXIT.failed],
    name_mismatch: [`${repository} isn't the name that was approved, so Tesna cancelled that approval. Run \`${INIT_CI}${asked}\` with the name GitHub shows now, approve the link, and commit the workflow it updates.`, EXIT.failed],
    repository_changed: [`${repository} changed owner since Tesna trusted it, so Tesna no longer trusts it. A workspace owner or admin revokes the old entry in Settings > API keys, then run \`${INIT_CI}\` again.`, EXIT.failed],
    event_not_allowed: [`Tesna doesn't take results from ${event} runs. Run tesna prove on pull_request, push or workflow_dispatch.`, EXIT.failed],
    commit_mismatch: [`Tesna only takes results from this run for the commit the run is for. Run tesna prove on the commit the workflow checked out, before anything moves it to another one.`, EXIT.failed],
    keyless_ci_disabled: [`This Tesna doesn't accept GitHub identity tokens. Create a CI key in Tesna (Settings > API keys) and store it as the TESNA_TOKEN secret, or ask whoever runs Tesna to turn keyless CI on.`, EXIT.failed],
    too_many_failures: [`Tesna has refused too many tokens from here lately. Wait ten minutes, then run the job again.`, EXIT.failed],
    key_set_unavailable: [`Tesna couldn't fetch GitHub's signing keys just now. Run the job again in a minute.`, EXIT.unreachable],
  };
  const entry = typeof body.code === "string" && Object.hasOwn(known, body.code) ? known[body.code] : undefined;
  if (entry) return new CliError(entry[0], entry[1]);
  const detail = errorText(body);
  if (status === 401) return new CliError(`Tesna refused this job's GitHub identity token${detail ? `: ${detail}` : ""}. Check that the job has \`permissions: id-token: write\`.`, EXIT.usage);
  return undefined;
}

export function repositoryFromRemote(remote: string) {
  const match = remote.trim().match(/^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?|[^@/\s]+@)github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/*$/i);
  const name = match ? `${match[1]}/${match[2]}` : undefined;
  return name && REPOSITORY_SHAPE.test(name) ? name : undefined;
}

export const repositoryOk = (value: string) => REPOSITORY_SHAPE.test(value.trim());

export type Pending = { url: string; repository: string; project: string; request_code: string; approval_url: string; binding_code?: string };

const gitPath = () => {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? join(resolve(out), "tesna-trust.json") : undefined;
  } catch {
    return undefined;
  }
};

export async function readPending(url: string, repository: string, project: string) {
  const path = gitPath();
  if (!path) return undefined;
  try {
    const saved = JSON.parse(await readFile(path, "utf8")) as Pending;
    const sound = saved && saved.url === url && typeof saved.request_code === "string" && typeof saved.approval_url === "string" && typeof saved.project === "string";
    return sound && saved.repository.toLowerCase() === repository.toLowerCase() && saved.project.toLowerCase() === project.toLowerCase() ? saved : undefined;
  } catch {
    return undefined;
  }
}

export async function savePending(pending: Pending) {
  const path = gitPath();
  if (!path) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(pending)}\n`, { mode: 0o600 });
}

export async function clearPending() {
  const path = gitPath();
  if (path) await rm(path, { force: true });
}

export type Collected = { state: "pending" | "declined" | "gone" | "off" } | { state: "approved"; binding: string; repository: string };

export async function collectBinding(url: string, requestCode: string): Promise<Collected> {
  let res: Response;
  try {
    res = await fetchSameOrigin(`${url}/api/v1/trusted-repositories/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request_code: requestCode }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError(`Can't reach Tesna at ${url}. Run \`${INIT_CI}\` again to pick up where this left off.`, EXIT.unreachable);
  }
  if (res.status === 202 || res.status === 429) return { state: "pending" };
  if (res.status === 403) return { state: "declined" };
  if (res.status === 410) return { state: "gone" };
  if (res.status === 404) return { state: "off" };
  if (res.status >= 500) throw new CliError(`Tesna answered ${res.status}. Run \`${INIT_CI}\` again in a minute to pick up where this left off.`, EXIT.unreachable);
  const body = (await res.json().catch(() => ({}))) as { status?: string; binding_code?: unknown; repository?: unknown };
  if (res.status !== 200 || body.status !== "approved") {
    if (body.status === "pending") return { state: "pending" };
    throw new CliError(`Tesna answered ${res.status} to the approval check, which the CLI doesn't know how to read.`, EXIT.failed);
  }
  if (typeof body.binding_code !== "string" || !BINDING_SHAPE.test(body.binding_code)) {
    throw new CliError("Tesna approved the request but sent a binding code in a shape the CLI doesn't accept, so it wrote nothing. Update the CLI and run it again.", EXIT.failed);
  }
  return { state: "approved", binding: body.binding_code, repository: typeof body.repository === "string" ? body.repository : "" };
}

export type Wait = { seconds: number; interval: number; say: (text: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number };

export async function waitForApproval(poll: () => Promise<Collected>, wait: Wait) {
  const sleep = wait.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = wait.now ?? Date.now;
  const end = now() + wait.seconds * 1000;
  let nextNote = now() + 15_000;
  for (;;) {
    const got = await poll();
    if (got.state !== "pending") return got;
    if (now() >= end) return { state: "timeout" } as const;
    if (now() >= nextNote) {
      const left = Math.max(0, Math.ceil((end - now()) / 1000));
      wait.say(`Still waiting for approval (${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left)…\n`);
      nextNote = now() + 15_000;
    }
    await sleep(Math.max(1, wait.interval) * 1000);
  }
}

export type Asked =
  | { kind: "waiting"; approvalUrl: string; requestCode: string; expiresIn: number; interval: number }
  | { kind: "trusted"; bound: boolean }
  | { kind: "not_offered"; why: string }
  | { kind: "refused"; message: string };

const NO_TOOL = "This Tesna doesn't offer keyless CI";
const NOT_ADMIN = "Only a workspace owner or admin can trust a repository, and you aren't one here";
const READ_ONLY = "Your saved sign-in can't ask Tesna to trust a repository (run `tesna login` again for that)";

export async function askTrust(project: string, repository: string): Promise<Asked> {
  let res: Record<string, unknown>;
  try {
    res = await callTool("trust_repository", { project, repository });
  } catch (e) {
    if (!(e instanceof CliError) || e.code !== EXIT.failed) throw e;
    const message = e.message.trim();
    if (message === "Unknown tool: trust_repository") return { kind: "not_offered", why: NO_TOOL };
    if (/owners and admins/.test(message)) return { kind: "not_offered", why: NOT_ADMIN };
    if (/read only/.test(message)) return { kind: "not_offered", why: READ_ONLY };
    return { kind: "refused", message: message.split("\n")[0] };
  }
  if (res.status === "waiting_for_approval" && typeof res.approval_url === "string" && typeof res.request_code === "string") {
    const poll = res.poll as { interval?: unknown } | undefined;
    return {
      kind: "waiting",
      approvalUrl: res.approval_url,
      requestCode: res.request_code,
      expiresIn: typeof res.expires_in === "number" ? res.expires_in : WAIT_SECONDS,
      interval: typeof poll?.interval === "number" ? poll.interval : 2,
    };
  }
  if (res.status === "active") return { kind: "trusted", bound: typeof res.repository_id === "number" };
  return { kind: "not_offered", why: NO_TOOL };
}

export type Keyless =
  | { mode: "keyless"; repository: string; project: string; binding?: string; unused?: boolean }
  | { mode: "key"; why: string; repository?: string }
  | { mode: "left"; repository?: string }
  | { mode: "waiting"; repository: string; project: string; approvalUrl: string; timedOut: boolean }
  | { mode: "blocked"; repository?: string; message: string };

export type Context = {
  url: string;
  project: string;
  repository: string | undefined;
  remote: boolean;
  admin: boolean | undefined;
  interactive: boolean;
  workflow?: string;
  carriesBinding?: boolean;
  say: (text: string) => void;
  open: (url: string) => void;
  wait?: Partial<Wait>;
};

export const keyReason = (why: string) => `${why}, so the workflow uses a CI key.`;

export async function keylessSetup(c: Context): Promise<Keyless> {
  const { repository, project } = c;
  const left = c.workflow ? "The workflow was not changed." : "No workflow was written.";
  const again = `${INIT_CI}${c.remote ? "" : ` --repository ${repository}`}`;
  const blocked = (message: string): Keyless => ({ mode: "blocked", repository, message });
  const unavailable = (why: string): Keyless => (c.workflow ? { mode: "left", repository } : { mode: "key", repository, why });
  if (c.admin === false) return unavailable(NOT_ADMIN);
  if (!repository) {
    return blocked(`Keyless CI needs the GitHub repository's name, and this folder's origin remote is missing or isn't a github.com address the CLI can read (a host alias such as git@work:acme/shop.git isn't). Run \`${INIT_CI} --repository owner/name\` with the name GitHub shows. On GitHub Enterprise Server keyless CI isn't offered (Tesna trusts tokens issued by github.com): use the key-based workflow in the README. ${left}`);
  }

  const saved = await readPending(c.url, repository, project);
  if (saved?.binding_code) return { mode: "keyless", repository, project: saved.project, binding: saved.binding_code };
  if (saved) {
    const got = await settle(c, saved, WAIT_SECONDS);
    if (got.state !== "gone") return outcome(c, saved, got, again, unavailable, blocked);
    await clearPending();
  }

  c.say(`Asking Tesna to trust ${repository} for project ${project} (${c.remote ? "the name of the origin remote; if GitHub calls it something else now, run again with --repository owner/name" : "from --repository"}).\n`);
  const asked = await askTrust(project, repository);
  if (asked.kind === "not_offered") return unavailable(asked.why);
  if (asked.kind === "refused") {
    const sentence = `${asked.message}${/[.!?]$/.test(asked.message) ? "" : "."}`;
    return blocked(`Tesna wouldn't take the request to trust ${repository}: ${sentence} ${left} Run \`${again}\` again when that is sorted out.`);
  }
  if (asked.kind === "trusted") {
    if (asked.bound) return { mode: "keyless", repository, project };
    if (c.workflow && c.carriesBinding) return { mode: "keyless", repository, project, unused: true };
    const revoke = `Tesna already has an approval for ${repository} that no workflow has used yet, and its one-time binding code was handed out earlier, so it can't be given again. A workspace owner or admin revokes it in Settings > API keys, then run \`${INIT_CI}\` again.`;
    return blocked(c.workflow ? revoke : `${revoke} Left alone, it stops counting a day after the code was issued, and \`${INIT_CI}\` then asks again.`);
  }
  const pending: Pending = { url: c.url, repository, project, request_code: asked.requestCode, approval_url: asked.approvalUrl };
  await savePending(pending);
  c.say(`\nApprove it in your browser, signed in as a workspace owner or admin:\n  ${asked.approvalUrl}\n`);
  if (c.interactive) c.open(asked.approvalUrl);
  const got = c.interactive ? await settle(c, pending, Math.min(asked.expiresIn, WAIT_SECONDS), asked.interval) : ({ state: "pending" } as const);
  return outcome(c, pending, got, again, unavailable, blocked);
}

async function settle(c: Context, pending: Pending, seconds: number, interval = 2) {
  const poll = () => collectBinding(c.url, pending.request_code);
  if (!c.interactive) return poll();
  c.say(`\nWaiting for approval, up to ${Math.round(seconds / 60)} minutes. Ctrl+C stops waiting: run \`${INIT_CI}\` again to pick up where this left off.\n`);
  return waitForApproval(poll, { seconds, interval, say: c.say, ...c.wait });
}

async function outcome(c: Context, pending: Pending, got: Collected | { state: "timeout" }, again: string, unavailable: (why: string) => Keyless, blocked: (message: string) => Keyless): Promise<Keyless> {
  const { repository, project } = pending;
  if (got.state === "approved") {
    await savePending({ ...pending, binding_code: got.binding });
    return { mode: "keyless", repository, project, binding: got.binding };
  }
  if (got.state === "off") {
    await clearPending();
    return unavailable(NO_TOOL);
  }
  if (got.state === "declined") {
    await clearPending();
    return blocked(`The request to trust ${repository} was declined in the browser, so ${c.workflow ? "the workflow was not changed" : "no workflow was written"}. Run \`${again}\` to ask again, and have a workspace owner or admin approve the new link.`);
  }
  if (got.state === "gone") {
    await clearPending();
    return blocked(`The request for ${repository} expired before anyone approved it. Run \`${again}\` to ask again.`);
  }
  return { mode: "waiting", repository, project, approvalUrl: pending.approval_url, timedOut: c.interactive };
}
