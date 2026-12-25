/** Spec 086, FR-004, SC-001: what the work in a closed project sends out by itself reaches nobody who cannot open it. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_MANIFEST } from "../../lib/access-manifest.js";
import { projectContentOfRoute } from "../../lib/project-content.js";
import { listening, sendAll, telling, type Listening } from "./closed-project-live.js";

// No email leaves a test. The queue takes emails only when there is a way to send them.
vi.mock("resend", () => ({ Resend: class { emails = { send: async () => ({ data: { id: "mail" }, error: null }) }; } }));
vi.hoisted(() => {
  process.env["RESEND_API_KEY"] ??= "re_test_closed_project";
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-closed-project-${process.pid}`;
});

const ASKS = new Set(["open", "task", "page"]);
const inside = Object.keys(ACCESS_MANIFEST).filter((route) => !route.startsWith("GET ") && ASKS.has(projectContentOfRoute(route)?.[0] ?? ""));

/** These open something to one of the three: that is what they are for. */
const OPENS = ["POST /projects/:projectId/members"];
/** Only for an installation without live pages. */
const WITHOUT_LIVE_PAGES = ["PUT /pages/:pageId/document"];

let on: Listening;
beforeAll(async () => {
  on = await listening();
}, 120_000);
afterAll(() => on.close());
beforeEach(() => on.begin());

describe("the three hear nothing of a closed project", () => {
  it.each(inside.filter((route) => !OPENS.includes(route) && !WITHOUT_LIVE_PAGES.includes(route)))("%s", async (route) => {
    for (const things of [on.w.b, on.w.c]) expect(await sendAll(on.calls(route, "olaf", things, telling(on.w)))).toEqual([]);
    await on.quiet();
    expect(await on.anything()).toEqual([]);
  });
});
