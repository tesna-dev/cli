"use strict";
if (typeof process.send === "function") {
  const { openSync, writeSync, closeSync } = require("node:fs");
  const { pid, ppid, send, on, listeners, removeListener } = process;
  const file = process.env.TESNA_PLAYWRIGHT_UNHANDLED;

  const write = (line) => {
    if (!file) return;
    try {
      const fd = openSync(file, "a");
      try {
        writeSync(fd, line);
      } finally {
        closeSync(fd);
      }
    } catch {}
  };
  const has = (list, one) => {
    for (let i = 0; i < list.length; i++) if (list[i] === one) return true;
    return false;
  };

  const seen = () => write("n " + pid + "\n");
  on.call(process, "uncaughtExceptionMonitor", seen);
  on.call(process, "newListener", (event, listener) => {
    if (event === "unhandledRejection" && listener !== seen && !has(listeners.call(process, event), seen)) on.call(process, event, seen);
  });
  on.call(process, "removeListener", (event) => {
    if (event !== "unhandledRejection") return;
    const rest = listeners.call(process, event);
    if (rest.length === 1 && rest[0] === seen) removeListener.call(process, event, seen);
  });

  try {
    process.send = function (message, handle, options, callback) {
      try {
        const call = message && message.method === "__dispatch__" && message.params;
        if (call && call.method === "testBegin" && call.params) write("b " + pid + " " + ppid + " " + call.params.testId + "\n");
      } catch {}
      return send.apply(this, arguments);
    };
  } catch {}
}
