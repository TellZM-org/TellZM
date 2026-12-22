import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, vi } from "vitest";

// `findBy…` and `waitFor` give up after 1 s by themselves, which fails on a busy machine.
configure({ asyncUtilTimeout: 10_000 });

// prosemirror-view moves the cursor with it. Every browser has it, jsdom does not.
if (typeof Selection !== "undefined") Selection.prototype.modify ??= () => {};

// React 19 finishes some work after the last test of a file. Without this it runs when jsdom is already gone, and fails.
afterAll(async () => {
  vi.useRealTimers();
  cleanup();
  for (let turn = 0; turn < 3; turn++) await new Promise((done) => setTimeout(done, 0));
});
