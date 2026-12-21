import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// `findBy…` and `waitFor` give up after 1 s by themselves, which fails on a busy machine.
configure({ asyncUtilTimeout: 10_000 });

// prosemirror-view moves the cursor with it. Every browser has it, jsdom does not.
if (typeof Selection !== "undefined") Selection.prototype.modify ??= () => {};
