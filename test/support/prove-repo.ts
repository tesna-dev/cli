import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "../../src/cli.ts";

export type Files = Record<string, string>;
export type Upload = { results: { key: string; status: string; message?: string; proof?: string }[] };
export type Case = { title: string; test_key: string | null; guard?: boolean };

export type Repo = {
  dir: string;
  uploads: Upload[];
  log: () => Promise<string[]>;
  prove: (args?: string[], columns?: number) => Promise<{ code: number; stdout: string; stderr: string }>;
  commit: (files: Files, message: string) => Promise<void>;
};

async function put(dir: string, files: Files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
    if (path.endsWith(".sh") || path.startsWith("bin/")) await chmod(join(dir, path), 0o755);
  }
}

export async function withRepo(opts: { base: Files; head: Files; cases: Case[]; path?: boolean }, fn: (repo: Repo) => Promise<void>) {
  const uploads: Upload[] = [];
  const server = createServer((req, res) => {
    let sent = "";
    req.on("data", (c) => (sent += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "POST" && req.url?.endsWith("/artifacts")) {
        return res.end(JSON.stringify({ artifact_id: "art-1", replaced: false }));
      }
      if (req.method === "POST") {
        uploads.push(JSON.parse(sent));
        return res.end(JSON.stringify({ matched: uploads.at(-1)!.results.length }));
      }
      res.end(JSON.stringify({ title: "Discount codes", test_cases: opts.cases }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const root = await mkdtemp(join(tmpdir(), "tesna-rerun-"));
  const dir = join(root, "repo");
  const cwd = process.cwd();
  const env = { ...process.env };
  Object.assign(process.env, {
    TESNA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    TESNA_TOKEN: "tsn_test",
    XDG_CONFIG_HOME: join(root, ".config"),
    TESNA_LOG: join(root, "runs.log"),
    PATH: opts.path ? `${join(dir, "bin")}:${process.env.PATH}` : process.env.PATH,
  });
  for (const key of Object.keys(process.env)) if (key.startsWith("GITHUB_") || key === "NODE_TEST_CONTEXT") delete process.env[key];
  try {
    await mkdir(dir);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "ignore" });
    const commit = async (files: Files, message: string) => {
      await put(dir, files);
      git("add", "-A");
      git("commit", "-q", "-m", message);
    };
    git("init", "-q", "-b", "main");
    await commit(opts.base, "start");
    git("checkout", "-q", "-b", "tes-1-discounts");
    await commit(opts.head, "TES-1");
    process.chdir(dir);
    const prove = async (args: string[] = [], columns = 120) => {
      const log = console.log;
      const write = process.stderr.write;
      let stdout = "";
      let stderr = "";
      const had = Object.getOwnPropertyDescriptor(process.stdout, "columns");
      Object.defineProperty(process.stdout, "columns", { value: columns, configurable: true });
      console.log = (...a: unknown[]) => void (stdout += `${a.join(" ")}\n`);
      process.stderr.write = ((s: string) => ((stderr += s), true)) as typeof process.stderr.write;
      try {
        const code = await run(["prove", ...args]).catch((e: { code?: number; message?: string }) => {
          stderr += `${e.message}\n`;
          return e.code ?? -1;
        });
        return { code, stdout, stderr };
      } finally {
        console.log = log;
        process.stderr.write = write;
        if (had) Object.defineProperty(process.stdout, "columns", had);
        else delete (process.stdout as { columns?: number }).columns;
      }
    };
    await fn({ dir, uploads, prove, commit, log: async () => (await readFile(process.env.TESNA_LOG!, "utf8").catch(() => "")).split("\n").filter(Boolean) });
  } finally {
    process.chdir(cwd);
    process.env = env;
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

export const xml = (cases: Record<string, "passed" | "failed" | "errored" | "skipped">, extra = "") =>
  `<testsuites><testsuite name="s">${Object.entries(cases)
    .map(([name, outcome]) => `<testcase classname="x.test.js" name="${name}">${{ passed: "", failed: `<failure message="expected 10, got 0" type="AssertionError">expected 10, got 0</failure>`, errored: `<error message="boom"/>`, skipped: "<skipped/>" }[outcome]}</testcase>`)
    .join("")}${extra}</testsuite></testsuites>\n`;
