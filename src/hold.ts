import { mkdir, open, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const TRIES = 3;

const KEEP_MS = 7 * 24 * 3600 * 1000;
const TAIL = 1 << 20;
const SESSION = /^[\w.-]{1,128}$/;
const STOP_ORDER = /\b(?:no|without|skip)\s+(?:any\s+)?tests?\b|\b(?:do\s*n[o']?t|never)\s+(?:write|add|create)\s+(?:any\s+)?tests?\b|\bstop\s+(?:here|now|working)\b|\bjust\s+stop\b|\bthat'?s\s+enough\b/i;

type Holds = Record<string, { best: number; tries: number }>;

const dir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tesna", "holds");
const fileOf = (session: string) => join(dir(), `${session}.json`);

export const sessionOf = (value: unknown) => (typeof value === "string" && SESSION.test(value) ? value : undefined);

async function load(session: string): Promise<Holds> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(session), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function save(session: string, holds: Holds) {
  await mkdir(dir(), { recursive: true });
  await writeFile(fileOf(session), JSON.stringify(holds));
  for (const name of await readdir(dir()).catch(() => [])) {
    const path = join(dir(), name);
    const info = await stat(path).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > KEEP_MS) await unlink(path).catch(() => {});
  }
}

export async function take(session: string, stories: string, unmet: number): Promise<number | null> {
  const holds = await load(session);
  const mine = holds[stories];
  if (!mine || !(mine.tries >= 1) || unmet < mine.best) holds[stories] = { best: unmet, tries: 1 };
  else if (mine.tries >= TRIES) return null;
  else mine.tries += 1;
  await save(session, holds);
  return holds[stories].tries;
}

export async function clear(session: string, stories: string) {
  const holds = await load(session);
  if (!(stories in holds)) return;
  delete holds[stories];
  if (Object.keys(holds).length) await save(session, holds);
  else await unlink(fileOf(session)).catch(() => {});
}

export async function personSaidStop(transcript: unknown) {
  if (typeof transcript !== "string") return false;
  try {
    const handle = await open(transcript, "r");
    let text: string;
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, TAIL);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      text = buffer.toString("utf8");
    } finally {
      await handle.close();
    }
    for (const line of text.split("\n").reverse()) {
      let entry: { type?: string; isMeta?: boolean; message?: { content?: unknown } };
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== "user" || entry.isMeta) continue;
      const content = entry.message?.content;
      const said = typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).join("\n") : "";
      if (!said.trim() || /^\s*(?:Stop hook feedback|<system-reminder)/.test(said)) continue;
      return STOP_ORDER.test(said);
    }
  } catch {}
  return false;
}
