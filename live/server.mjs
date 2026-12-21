import { createServer } from "node:http";

const cases = [
  { title: "SAVE10 takes 10% off the price", test_key: "demo-1.save10" },
  { title: "A price with no code stays the same", test_key: "demo-1.no-code", guard: true },
  { title: "A price is never negative", test_key: "demo-1.never-negative" },
];

createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(req.method === "GET" ? { title: "Discount codes", test_cases: cases } : { matched: 3 }));
}).listen(4545, "127.0.0.1");
