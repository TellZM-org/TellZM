/** closed-project.live.leak.test.ts for work of several steps, with the proof that the three would hear it (spec 086, FR-004, SC-001). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { ask, type Request } from "./closed-project-app.js";
import { inventedThings, type ExampleWorld, type Things } from "./closed-project-example-world.js";
import { LISTENERS, listening, mentioning, type Listener, type Listening } from "./closed-project-live.js";
import { tracesOf } from "./closed-project-traces.js";

// No email leaves a test. The queue takes emails only when there is a way to send them.
vi.mock("resend", () => ({ Resend: class { emails = { send: async () => ({ data: { id: "mail" }, error: null }) }; } }));
vi.hoisted(() => {
  process.env["RESEND_API_KEY"] ??= "re_test_closed_project";
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-closed-project-${process.pid}`;
});

let on: Listening;
let w: ExampleWorld;
beforeAll(async () => {
  on = await listening();
  ({ w } = on);
}, 120_000);
afterAll(() => on.close());
beforeEach(() => on.begin());

type Story = {
  /** Ids that the work opens to the three, who may read them from then on. */
  opened?: (w: ExampleWorld) => string;
  work: (w: ExampleWorld, t: Things) => Request[];
};
const post = (url: string, body: object = {}): Request => ({ method: "POST", url, body });

/** What one request alone does not show. */
const STORIES: Record<string, Story> = {
  "a task of the open project goes into the closed one": {
    work: (w, t) => [post(`/tasks/${w.a.secondId}/move`, { projectId: t.projectId, sectionId: t.sectionId, sortOrder: 1 })],
  },
  "a task of the closed project goes into the open one": {
    // With its rule. A link to a task that stays behind is shown as closed, so its own id may be read.
    opened: (w) => [w.b, w.c].flatMap((t) => [t.secondId, t.ruleId, t.linkId]).join(),
    work: (w, t) => [
      post(`/tasks/${t.secondId}/move`, { projectId: w.a.projectId, sectionId: w.a.sectionId, sortOrder: 1 }),
      { method: "PATCH", url: `/tasks/${t.secondId}`, body: { title: "Now open", description: null } },
    ],
  },
  "a page of the open project goes below a page of the closed one": {
    work: (w, t) => [post(`/pages/${w.a.thirdPageId}/move`, { parentPageId: t.pageId, projectId: t.projectId })],
  },
  "a task is written, given to somebody, discussed, finished, deleted and brought back": {
    work: (w, t) => [
      { method: "PATCH", url: `/tasks/${t.taskId}`, body: { assigneeId: w.tarek.id, description: mentioning(w, "ZZCLOSED new") } },
      post(`/tasks/${t.taskId}/comments`, { body: mentioning(w, "ZZCLOSED new") }),
      { method: "PATCH", url: `/tasks/${t.taskId}`, body: { status: "done" } },
      { method: "DELETE", url: `/tasks/${t.taskId}` },
      post(`/deleted-items/${t.taskId}/restore`, { entityType: "Task" }),
    ],
  },
  "the project is renamed, deleted and brought back": {
    work: (_w, t) => [
      { method: "PATCH", url: `/projects/${t.projectId}`, body: { name: "ZZCLOSED new", description: "ZZCLOSED new" } },
      { method: "DELETE", url: `/projects/${t.projectId}` },
      post(`/deleted-items/${t.projectId}/restore`, { entityType: "Project" }),
    ],
  },
  "a run of a process makes a project like the closed one": {
    work: (_w, t) => [post(`/form-process-templates/${t.runTemplateId}/trigger`, { values: { wish: "Paint" } }), post(`/form-process-instances/${t.processRunId}/cancel`)],
  },
  "a form is filled in from the closed project, and a rule makes a task there": {
    work: (w, t) => [post(`/forms/${w.formId}/submit`, { values: { wish: "Paint" }, source: { type: "project", entityId: t.projectId, entityName: "ZZCLOSED place" } })],
  },
};

const sent = async (request: Request): Promise<string[]> => {
  const { status, body } = await ask(on.app, w.olaf, request);
  return status < 300 ? [] : [`${request.method} ${request.url}: ${status} ${body}`];
};

describe("longer work", () => {
  it.each(Object.entries(STORIES))("%s", async (_name, { work, opened }) => {
    for (const things of [w.b, w.c]) {
      if (things === w.c) await on.beginAgain();
      for (const request of work(w, things)) expect(await sent(request)).toEqual([]);
      await on.quiet();
      expect(await on.traces(opened?.(w))).toEqual([]);
    }
  });

  it("Lena hears of her task in the closed project, and the others do not", async () => {
    expect(await sent(post(`/tasks/${w.assignedId}/comments`, { body: mentioning(w, "Fine") }))).toEqual([]);
    expect(await sent({ method: "PATCH", url: `/tasks/${w.assignedId}`, body: { priority: "HIGH" } })).toEqual([]);
    await on.quiet();
    expect(await on.traces()).toEqual([]);
    expect(new Set((await on.heardBy("lena")).map(({ how }) => how))).toEqual(new Set(["event", "notification", "email", "webhook"]));
    for (const name of ["gina", "nils"] as const) expect(await on.heardBy(name)).toEqual([]);
  });
});

describe("the three would hear it", () => {
  const work = (t: Things): Request[] => [
    post(`/tasks/${t.taskId}/comments`, { body: mentioning(w, "ZZCLOSED new") }),
    { method: "PATCH", url: `/tasks/${t.taskId}`, body: { priority: "HIGH" } },
    { method: "PATCH", url: `/pages/${t.pageId}`, body: { title: "Another" } },
    { method: "PATCH", url: `/whiteboards/${t.boardId}`, body: { title: "Another" } },
    post(`/projects/${t.projectId}/sections`, { name: "Another" }),
  ];
  const EVENTS = ["task:updated", "notification:new", "page:updated", "whiteboard:updated", "section:created"];

  it.each([["lena", "a"], ["gina", "a"], ["tarek", "c"]] as const)("%s hears of the work in a project that is open to them, in every way", async (name, project) => {
    for (const request of work(w[project])) expect(await sent(request)).toEqual([]);
    await on.quiet();
    const heard = await on.heardBy(name);
    expect(new Set(heard.map(({ how }) => how))).toEqual(new Set(["event", "notification", "email", "webhook"]));
    expect(heard.filter(({ how }) => how === "event").map(({ what }) => what)).toEqual(expect.arrayContaining(EVENTS));
  });
});

describe("a room of something closed", () => {
  it.each([
    ["page:join", (t: Things) => ({ pageId: t.pageId })],
    ["whiteboard:join", (t: Things) => ({ whiteboardId: t.boardId })],
    ["whiteboard:join", (t: Things) => ({ whiteboardId: t.diagramId })],
  ] as const)("%s answers as for an invented id", async (event, about) => {
    const none = inventedThings(w.c);
    const join = (name: Listener | "tarek", things: Things): Promise<unknown> => on.tabs.get(name)!.ask(event, about(things));
    for (const things of [w.b, w.c]) {
      for (const name of LISTENERS) expect(await join(name, things), name).toEqual(await join(name, none));
      expect(await join("tarek", things)).not.toEqual(await join("tarek", none));
    }
    expect(await join("lena", w.a)).not.toEqual(await join("lena", none));
  });
});

it("the list of a person hides what they were told about a project that has closed since", async () => {
  const about = ({ projectId, taskId }: Things, word: string) => ({
    workspaceId: w.workspaceId, projectId, taskId, type: "comment_mention", title: `${word} title`, body: `${word} body`, data: { projectId, taskId, url: `/projects/${projectId}`, title: word },
  });
  const rows = [about(w.a, "ZZOPEN"), about(w.b, "ZZCLOSED"), about(w.c, "ZZCLOSED")];
  await prisma.notification.createMany({ data: LISTENERS.flatMap((name) => rows.map((row) => ({ ...row, userId: w[name].id }))) });
  for (const name of LISTENERS) {
    const { body } = await ask(on.app, w[name], { method: "GET", url: "/notifications" });
    expect(tracesOf(w, name, body), name).toEqual([]);
    expect(body.includes("ZZOPEN title"), name).toBe(name !== "nils");
  }
});
