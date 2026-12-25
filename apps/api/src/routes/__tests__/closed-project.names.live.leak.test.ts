/** closed-project.live.leak.test.ts for things of the workspace that name a closed project (spec 086, FR-004, SC-001). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listening, sendAll, telling, type Listening } from "./closed-project-live.js";
import { NAMING_REQUESTS, STAYING_REQUESTS } from "./closed-project-names.js";

// No email leaves a test. The queue takes emails only when there is a way to send them.
vi.mock("resend", () => ({ Resend: class { emails = { send: async () => ({ data: { id: "mail" }, error: null }) }; } }));
vi.hoisted(() => {
  process.env["RESEND_API_KEY"] ??= "re_test_closed_project";
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-closed-project-${process.pid}`;
});

let on: Listening;
beforeAll(async () => {
  on = await listening();
}, 120_000);
afterAll(() => on.close());
beforeEach(() => on.begin());

describe("the three hear nothing of a closed project", () => {
  it.each([...Object.keys(NAMING_REQUESTS), ...Object.keys(STAYING_REQUESTS)])("%s", async (route) => {
    for (const things of [on.w.b, on.w.c]) await sendAll(on.calls(route, "olaf", things, telling(on.w)));
    await on.quiet();
    expect(await on.traces()).toEqual([]);
  });
});
