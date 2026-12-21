/**
 * Test harness only (spec 079 T084, fourth round). Preloaded into a real API process (`node --require <this file>
 * --import tsx src/index.ts`), it makes every background worker take SLOW_WORKER_CLOSE_MS longer to close, so a
 * graceful stop spends that long between closing the socket connections and closing the server. On a local stack
 * that part takes some 15 ms; on UAT it took about a second, which is when a tab reconnected to the process that
 * was stopping. Used by `socket-restart.test.ts` and by the browser check of a restart
 * (`apps/web/e2e/pages-coediting.spec.ts`). Does nothing when the variable is not set.
 */
const hold = Number(process.env.SLOW_WORKER_CLOSE_MS || 0);
if (hold > 0) {
  // The copy the API process itself loads (its working directory is its own apps/api).
  const { Worker } = require(require.resolve("bullmq", { paths: [process.cwd()] }));
  const close = Worker.prototype.close;
  Worker.prototype.close = async function (...args) {
    await new Promise((resolve) => setTimeout(resolve, hold));
    return close.apply(this, args);
  };
}
