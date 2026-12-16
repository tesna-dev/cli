const { appendFileSync } = require("node:fs");

const note = (more) => {
  const w = process.env.TEST_WORKER_INDEX;
  if (w === undefined || !process.env.TESNA_ORACLE_EVENTS) return;
  appendFileSync(process.env.TESNA_ORACLE_EVENTS, JSON.stringify({ w: Number(w), t: Date.now(), ...more }) + "\n");
};
process.on("uncaughtExceptionMonitor", () => note({}));
process.on("unhandledRejection", (reason) => {
  note({});
  if (process.listenerCount("unhandledRejection") === 1) throw reason;
});
const timer = setInterval(() => {
  if (process.env.TEST_WORKER_INDEX === undefined) return;
  note({ up: true });
  clearInterval(timer);
}, 10);
timer.unref();
