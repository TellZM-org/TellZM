/**
 * What closed-project.names.authz.test.ts proves for requests and closed-project.tools.names.authz.test.ts for assistant
 * tools (spec 086, FR-008): one that is no part of a project, but names one, or a task, section or page of it, answers
 * for a closed one as for an id that nobody ever gave, and changes nothing.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { buildWholeApp, connectAssistant, keepRows, type Assistant, type KeptRows } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { callsAs, failing, startAgain, wrongRefusals, type CallsAs, type Name } from "./closed-project-refusals.js";

/** What a project consists of. */
const CONTENT = [
  "Project", "ProjectMember", "Section", "Task", "TaskLink", "ChecklistItem", "Comment", "Attachment", "CustomField", "CustomFieldValue",
  "Page", "PageBlock", "PageComment", "PublishedPage", "Whiteboard", "ProcessTemplate",
];

export function proveNaming(input: {
  /** All that change something and are marked "filtered" in project-content.ts. */
  filtered: readonly string[];
  /** All that only read and are marked "filtered": those with a thing of a project in their example are compared too. */
  reading: readonly string[];
  /** Those with an example that names a thing of a project. */
  naming: readonly string[];
  /** Those with an example for a thing of the workspace that stays in its list with the closed part left out. */
  staying: readonly string[];
  /** The others, with the reason why they need no example. */
  others: readonly (readonly [pattern: RegExp, reason: string])[];
}): void {
  const { filtered, naming, staying } = input;
  const examples = [...naming, ...staying];

  let app: FastifyInstance;
  let w: ExampleWorld;
  let kept: KeptRows;
  let calls: CallsAs;
  let wrong: Map<string, string[]>;
  let asking: string[];
  let wrongReading: Map<string, string[]>;
  const assistants = {} as Record<Name, Assistant>;
  beforeAll(async () => {
    ({ app } = await buildWholeApp());
    w = await exampleWorld();
    // With the rights of an admin she is stopped by the project alone.
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: w.workspaceId, userId: w.lena.id } }, data: { role: "ADMIN" } });
    await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { name: "Admin", isBuiltIn: true } });
    for (const name of ["olaf", "lena", "gina", "nils"] as const) assistants[name] = await connectAssistant(w[name], w.workspaceId, w.connections[name]);
    calls = callsAs({ app, assistants, w });
    kept = await keepRows();
    wrong = await wrongRefusals({ names: naming, w, kept, calls });
    // Only the calls that name a thing of a project: an example may ask for things of the workspace too.
    const callsNaming: CallsAs = (name, person, things) => {
      const inside = [things.projectId, things.sectionId, things.taskId, things.secondId, things.pageId, things.boardId];
      return calls(name, person, things).filter(({ sent }) => inside.some((id) => sent.includes(id)));
    };
    asking = input.reading.filter((name) => callsNaming(name, "lena", w.c).length > 0);
    wrongReading = await wrongRefusals({ names: asking, w, kept, calls: callsNaming });
  }, 120_000);
  afterAll(async () => {
    await kept.drop();
    for (const assistant of Object.values(assistants)) await assistant.close();
    await app.close();
    await teardownAuthzHarness();
  });

  it("has an example or a reason for every changing request and tool", () => {
    const without = filtered.filter((name) => !examples.includes(name));
    expect(without.filter((name) => !input.others.some(([pattern]) => pattern.test(name)))).toEqual([]);
    expect(input.others.filter(([pattern]) => !without.some((name) => pattern.test(name)))).toEqual([]);
    expect(examples.filter((name) => !filtered.includes(name))).toEqual([]);
  });

  describe("a closed thing in what is sent answers like an invented one", () => {
    it.each(naming)("%s", (name) => {
      expect(wrong.get(name) ?? []).toEqual([]);
    });

    it("every request and tool that only reads", () => {
      expect(asking).not.toEqual([]);
      expect([...wrongReading].flatMap(([name, problems]) => problems.map((problem) => `${name}: ${problem}`))).toEqual([]);
    });
  });

  describe("what stays in a list with its closed part left out does not reach that part", () => {
    beforeEach(() => kept.restore());
    it.each(staying)("%s", async (name) => {
      for (const [i, [person, things]] of ([["lena", w.c], ["nils", w.a], ["gina", w.b]] as const).entries()) {
        if (i > 0) await startAgain(kept);
        for (const { sent, send } of calls(name, person, things)) {
          const { text } = await send();
          expect(text, `${person}, ${sent}`).not.toMatch(/ZZCLOSED|INTERNAL_ERROR/);
          const ids = Object.values(things).filter((id) => typeof id === "string");
          const rows = await kept.changedRows(CONTENT);
          expect(rows.filter((row) => ids.some((id) => row.includes(id))), `${person}, changed rows`).toEqual([]);
        }
      }
    });
  });

  describe("the examples are good", () => {
    beforeEach(() => kept.restore());
    it.each(examples)("%s: the owner may, and Lena in her own project", async (name) => {
      expect(await failing(calls(name, "olaf", w.c).filter(({ mixed }) => !mixed), kept)).toEqual([]);
      await startAgain(kept);
      expect(await failing(calls(name, "lena", w.a), kept)).toEqual([]);
    });
  });
}
