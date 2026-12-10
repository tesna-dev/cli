#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dir="${TESNA_DEMO_DIR:-/tmp/tesna-demo}"
port="${TESNA_DEMO_PORT:-4545}"

rm -rf "$dir"
mkdir -p "$dir/repo" "$dir/bin"
cd "$dir/repo"

git init -q -b main
git config user.name "Demo"
git config user.email "demo@example.com"

cat > package.json <<'JSON'
{ "name": "gift-shop", "private": true, "type": "module" }
JSON

cat > tesna.yaml <<'YAML'
project: TES
test: node --test --test-reporter=junit --test-reporter-destination={junit} {files}
YAML

cat > gift.js <<'JS'
export const applyGiftCard = (total) => ({ due: total });
JS

git add -A
git commit -q -m "Checkout without gift cards"
git checkout -q -b tes-1-gift-cards

cat > gift.js <<'JS'
export const applyGiftCard = (total, card) => {
  if (card.expired) return { due: total, error: "expired" };
  const used = Math.min(total, card.balance);
  return { due: total - used, used };
};
JS

cat > gift.test.js <<'JS'
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyGiftCard } from "./gift.js";

test("tes-1.covers-part-of-the-order", () => {
  assert.equal(applyGiftCard(50, { balance: 20 }).due, 30);
});

test("tes-1.covers-the-whole-order", () => {
  assert.equal(applyGiftCard(15, { balance: 20 }).due, 0);
});

test("tes-1.rejects-an-expired-card", () => {
  assert.equal(applyGiftCard(50, { balance: 20, expired: true }).error, "expired");
});
JS

git add -A
git commit -q -m "TES-1: pay with a gift card"

cat > "$dir/server.mjs" <<'JS'
import { createServer } from "node:http";

const cases = [
  { title: "A gift card covers part of the order", test_key: "tes-1.covers-part-of-the-order" },
  { title: "A gift card covers the whole order", test_key: "tes-1.covers-the-whole-order" },
  { title: "An expired gift card is rejected", test_key: "tes-1.rejects-an-expired-card" },
];

createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(req.url?.startsWith("/api/v1/stories/") ? { title: "Pay with a gift card", test_cases: cases } : {}));
}).listen(Number(process.argv[2]), "127.0.0.1");

setTimeout(() => process.exit(0), 300_000);
JS

cat > "$dir/bin/tesna" <<SH
#!/bin/sh
exec node "$here/dist/tesna.mjs" "\$@"
SH
chmod +x "$dir/bin/tesna"

nohup node "$dir/server.mjs" "$port" > "$dir/server.log" 2>&1 &
for _ in 1 2 3 4 5 6 7 8 9 10; do
  curl -fs "http://127.0.0.1:$port/api/v1/stories/TES-1/test-cases" > /dev/null && break
  sleep 0.2
done

echo "Demo repo: $dir/repo"
echo "In a shell: export PATH=\"$dir/bin:\$PATH\" TESNA_URL=http://127.0.0.1:$port TESNA_TOKEN=tsp_demo; cd $dir/repo; tesna prove"
