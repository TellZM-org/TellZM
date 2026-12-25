/** closed-project.live.leak.test.ts for what an assistant of Olaf does (spec 086, FR-004, SC-001). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { projectContentOfTool } from "../../lib/project-content.js";
import { TOOLS } from "./closed-project-app.js";
import { listening, sendAll, telling, type Listening } from "./closed-project-live.js";
import { NAMING_TOOLS, STAYING_TOOLS } from "./closed-project-names.js";

// No email leaves a test. The queue takes emails only when there is a way to send them.
vi.mock("resend", () => ({ Resend: class { emails = { send: async () => ({ data: { id: "mail" }, error: null }) }; } }));
vi.hoisted(() => {
  process.env["RESEND_API_KEY"] ??= "re_test_closed_project";
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-closed-project-${process.pid}`;
});

const ASKS = new Set(["open", "task", "page"]);
const inside = TOOLS.filter(({ name, requiredScope }) => requiredScope?.endsWith(".write") && ASKS.has(projectContentOfTool(name)?.[0] ?? "")).map(({ name }) => name);
/** Fetch a file from an address, which no test can reach: they fail before anything is written. */
const NO_FILE = ["create_task_attachment_from_url", "create_comment_attachment_from_url"];
/** Opens the project to one of the three: that is what it is for. */
const OPENS = ["add_project_member"];

let on: Listening;
beforeAll(async () => {
  on = await listening();
}, 120_000);
afterAll(() => on.close());
beforeEach(() => on.begin());

describe("the three hear nothing of a closed project", () => {
  it.each(inside.filter((name) => !OPENS.includes(name) && !NO_FILE.includes(name)))("%s", async (name) => {
    for (const things of [on.w.b, on.w.c]) expect(await sendAll(on.calls(name, "olaf", things, telling(on.w)))).toEqual([]);
    await on.quiet();
    expect(await on.anything()).toEqual([]);
  });
  it.each([...Object.keys(NAMING_TOOLS), ...Object.keys(STAYING_TOOLS)])("%s, of things that name it", async (name) => {
    for (const things of [on.w.b, on.w.c]) await sendAll(on.calls(name, "olaf", things, telling(on.w)));
    await on.quiet();
    expect(await on.traces()).toEqual([]);
  });
});
