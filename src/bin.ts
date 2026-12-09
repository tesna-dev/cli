#!/usr/bin/env node
import { CliError, EXIT, run } from "./cli.ts";

run(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    if (e instanceof CliError) {
      if (process.argv.includes("--json")) console.log(JSON.stringify({ error: e.message, code: e.code }));
      else console.error(`tesna: ${e.message}`);
      process.exit(e.code);
    }
    if (e instanceof TypeError && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS")) {
      console.error(`tesna: ${e.message}`);
      process.exit(EXIT.usage);
    }
    console.error(e);
    process.exit(EXIT.failed);
  },
);
