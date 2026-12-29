import { AsyncLocalStorage } from "node:async_hooks";

// The alarm of spec 088 (contracts/task-rights.md, net 3). Whoever decides about a right says so here. Outside tests
// nobody listens and this costs nothing. In tests, src/__tests__/right-alarm.ts compares what a request asked with what
// it wrote: a task changed for a person without a right for tasks having been asked fails the test.

/** What was asked while one request or assistant call ran. */
export type AskedRights = { label: string; asked: Set<string> };

const running = new AsyncLocalStorage<AskedRights>();
let listening = false;

export function noteRightAsked(right: string): void {
  if (listening) running.getStore()?.asked.add(right);
}

/** For the test setup only. */
export const rightAlarm = {
  listen(): void {
    listening = true;
  },
  current: (): AskedRights | undefined => running.getStore(),
  run<T>(label: string, work: () => T): T {
    return listening ? running.run({ label, asked: new Set() }, work) : work();
  },
  /** For a hook that has to go on in the same context. */
  enter(label: string): void {
    if (listening) running.enterWith({ label, asked: new Set() });
  },
};
