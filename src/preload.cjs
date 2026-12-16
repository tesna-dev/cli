if (typeof process.send === "function") {
  const { appendFileSync } = require("node:fs");

  const file = process.env.TESNA_PLAYWRIGHT_UNHANDLED;
  const note = (more) => {
    const w = process.env.TEST_WORKER_INDEX;
    if (!file || w === undefined) return;
    try {
      appendFileSync(file, JSON.stringify({ w: Number(w), t: Date.now(), ...more }) + "\n");
    } catch {}
  };

  const seen = () => note({});
  process.on("uncaughtExceptionMonitor", seen);
  process.on("newListener", (event, listener) => {
    if (event === "unhandledRejection" && listener !== seen && !process.listeners(event).includes(seen)) process.on(event, seen);
  });
  process.on("removeListener", (event) => {
    if (event !== "unhandledRejection") return;
    const rest = process.listeners(event);
    if (rest.length === 1 && rest[0] === seen) process.removeListener(event, seen);
  });

  let ticks = 0;
  const timer = setInterval(() => {
    if (process.env.TEST_WORKER_INDEX !== undefined) {
      note({ up: true });
      clearInterval(timer);
    } else if (++ticks > 6000) clearInterval(timer);
  }, 10);
  timer.unref();
}
