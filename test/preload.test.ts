import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cells, differences } from "./support/preload-matrix.ts";

const PRELOAD = fileURLToPath(new URL("../src/preload.cjs", import.meta.url));

const RETHROWING = `const { appendFileSync } = require("node:fs");
const note = (more) => {
  const w = process.env.TEST_WORKER_INDEX;
  if (!process.env.TESNA_PLAYWRIGHT_UNHANDLED || w === undefined) return;
  appendFileSync(process.env.TESNA_PLAYWRIGHT_UNHANDLED, JSON.stringify({ w: Number(w), t: Date.now(), ...more }) + "\\n");
};
process.on("uncaughtExceptionMonitor", () => note({}));
process.on("unhandledRejection", (reason) => {
  note({});
  if (process.listenerCount("unhandledRejection") === 1) throw reason;
});
`;

test("with the script loaded, a Node process behaves exactly as without it: same exit code, same stderr, same handler calls with the same origin", async () => {
  const { total, different } = await differences(PRELOAD);
  assert.equal(total, cells().length);
  assert.ok(total >= 360, `${total} cells`);
  assert.deepEqual(different.map((d) => [d.c, d.without, d.withIt]), []);
});

test("the matrix has teeth: a script that rethrows an unhandled rejection when it is the only listener changes exit codes and origins", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tesna-rethrow-"));
  try {
    writeFileSync(join(dir, "rethrow.cjs"), RETHROWING);
    const { different } = await differences(join(dir, "rethrow.cjs"));
    assert.ok(different.some((d) => d.c.mode === "warn" && d.c.handlers === "none" && d.without.status === 0), "an exit 0 that became 1");
    const origin = (o: unknown, name: string) => JSON.stringify(o).includes(`uncaughtException\\",[\\"Error\\",\\"boom\\"],\\"${name}`);
    assert.ok(different.some((d) => d.c.handlers === "exception" && origin(d.without, "unhandledRejection") && origin(d.withIt, "uncaughtException")), "an origin that changed");
    assert.ok(different.length >= 40, `${different.length} differ`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
