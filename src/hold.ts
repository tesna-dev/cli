import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const TRIES = 3;

const KEEP_MS = 7 * 24 * 3600 * 1000;
const SESSION = /^[\w.-]{1,128}$/;

type Holds = Record<string, { best: number; tries: number }>;

const dir = () => {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  if (!isAbsolute(base)) throw new Error("no absolute folder for the hold count");
  return join(base, "tesna", "holds");
};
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
  if (mine && mine.tries >= TRIES) return null;
  if (!mine || !(mine.tries >= 1) || unmet < mine.best) holds[stories] = { best: unmet, tries: 1 };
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
