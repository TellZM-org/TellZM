/** closed-project.authz.test.ts for the assistant: a tool names no closed thing, not even by another refusal (spec 086). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { projectContentOfTool } from "../../lib/project-content.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { connectAssistant, keepRows, TOOLS, type Assistant, type KeptRows } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { callsAs, failing, wrongRefusals, type CallsAs, type Name } from "./closed-project-refusals.js";

// Read once, when the file storage is loaded.
vi.hoisted(() => {
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-closed-project-${process.pid}`;
});

const ASKS = new Set(["open", "task", "page"]);
const tools = TOOLS.map(({ name }) => name).filter((name) => ASKS.has(projectContentOfTool(name)?.[0] ?? ""));

/** Cannot succeed in a test: what the owner reads. */
const REFUSALS: Record<string, string> = {
  create_task_attachment_from_url: "Could not fetch",
  create_comment_attachment_from_url: "Could not fetch",
};
/** Takes several ids and leaves out the unknown ones, so the answer is a list and no refusal. */
const LEAVES_OUT = ["get_page_fingerprints"];

let w: ExampleWorld;
let kept: KeptRows;
let calls: CallsAs;
let wrong: Map<string, string[]>;
const assistants = {} as Record<Name, Assistant>;
beforeAll(async () => {
  w = await exampleWorld();
  for (const name of ["olaf", "lena", "gina", "nils"] as const) assistants[name] = await connectAssistant(w[name], w.workspaceId, w.connections[name]);
  calls = callsAs({ assistants, w });
  kept = await keepRows();
  wrong = await wrongRefusals({ names: tools, w, kept, calls, refused: (name, { status }) => status === 400 || LEAVES_OUT.includes(name) });
}, 120_000);
afterAll(async () => {
  await kept.drop();
  for (const assistant of Object.values(assistants)) await assistant.close();
  await teardownAuthzHarness();
});
describe("closed and invented are refused in the same words, and nothing changes", () => {
  it.each(tools)("%s", (name) => {
    expect(wrong.get(name) ?? []).toEqual([]);
  });
});

describe("the examples are good: the owner gets an answer", () => {
  beforeEach(() => kept.restore());
  it.each(tools)("%s", async (name) => {
    const own = calls(name, "olaf", w.c).map((call) => (REFUSALS[name] ? { ...call, refusal: REFUSALS[name] } : call));
    expect(await failing(own, kept)).toEqual([]);
  });
});
