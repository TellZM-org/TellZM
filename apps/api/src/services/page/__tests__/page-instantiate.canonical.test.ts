/**
 * Spec 079, T045: a template's stored blocks are read in the one block format
 * when a page is made from it (T047). The stored template version is never
 * rewritten; the page gets canonical rows with the same text and count;
 * `{{name}}` is replaced inside a paragraph and inside a list item; a condition
 * still hides the block at its index; `bind_embeds` still binds the embed at
 * its position.
 *
 * Seeding: the suite-wide beforeEach in src/__tests__/setup.ts truncates the
 * database before every test, so the world is seeded per test.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { blockPlainText, isCanonical, normalizeBlock } from "@axon/page-doc";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { instantiateTemplate, previewTemplate } from "../page-instantiate.service.js";
import { publishVersion } from "../page-template-version.service.js";

function assertData<T>(r: { error: string; message: string } | { data: T }): T {
  if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
  return r.data;
}

type StoredTemplateBlock = { type: string; content: unknown; props?: Record<string, unknown> };

async function seedTemplate(
  workspaceId: string,
  authorId: string,
  version: { blocks: StoredTemplateBlock[]; conditions?: unknown[]; actions?: unknown[] },
): Promise<{ templateId: string; versionId: string }> {
  const template = await prisma.pageTemplate.create({
    data: { workspaceId, name: "Template", authorId, status: "published", currentVersion: 1, tags: [] },
  });
  const row = await prisma.pageTemplateVersion.create({
    data: {
      templateId: template.id,
      version: 1,
      blocks: version.blocks as unknown as Prisma.InputJsonValue,
      variables: [{ name: "name", type: "text" }] as unknown as Prisma.InputJsonValue,
      actions: (version.actions ?? []) as unknown as Prisma.InputJsonValue,
      conditions: (version.conditions ?? []) as unknown as Prisma.InputJsonValue,
    },
  });
  return { templateId: template.id, versionId: row.id };
}

async function pageRows(pageId: string) {
  return prisma.pageBlock.findMany({ where: { pageId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
}

/** The legacy blocks with `{{name}}` written into their stored text, read by the package: what a person must see. */
function expectedTexts(blocks: StoredTemplateBlock[], name: string): string[] {
  const filled = JSON.parse(JSON.stringify(blocks).split("{{name}}").join(name)) as StoredTemplateBlock[];
  return filled.map((b) => blockPlainText({ id: "x", type: b.type, content: b.content, props: b.props ?? {} }));
}

// Legacy shapes only: strings, `{text}`, `{text, checked}`, `{rows}`, a demo-seed type name, an island.
const LEGACY_BLOCKS: StoredTemplateBlock[] = [
  { type: "heading", content: "Plan for {{name}}", props: { level: 1 } },
  { type: "paragraph", content: "Hello **{{name}}**, welcome." },
  { type: "bulletList", content: "Call {{name}} today" },
  { type: "checkListItem", content: { text: "Book the room", checked: true }, props: {} },
  { type: "divider", content: {}, props: {} },
  { type: "embed", content: { note: "{{name}} board" }, props: { embedType: "table", viewConfig: { columns: ["a"] } } },
  { type: "table", content: { rows: [["Owner", "{{name}}"], ["Due", "Friday"]] }, props: {} },
  { type: "table", content: { headers: ["Topic", "{{name}}"], rows: [["Cadence", "Weekly"]] }, props: {} },
];

describe("instantiating a template whose stored blocks are in the legacy shapes", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("makes canonical rows with the same text and count, tokens replaced in a paragraph and a list item; the version is untouched", async () => {
    const { templateId, versionId } = await seedTemplate(world.a.workspace.id, world.a.owner.id, {
      blocks: LEGACY_BLOCKS,
      actions: [
        { type: "create_table", order: 1, outputKey: "tbl", config: { name: "T {{name}}", fields: [{ name: "a", type: "text" }] } },
        { type: "bind_embeds", order: 2, config: { bindings: [{ blockPosition: 5, sourceKey: "tbl" }] } },
      ],
    });
    const before = await prisma.pageTemplateVersion.findUniqueOrThrow({ where: { id: versionId } });

    const result = assertData(
      await instantiateTemplate(prisma, templateId, world.a.owner.id, { variableValues: { name: "Ada" }, workspaceId: world.a.workspace.id }),
    );
    const rows = await pageRows(result.page.id);

    expect(result.page.title).toBe("Plan for Ada");
    expect(rows).toHaveLength(LEGACY_BLOCKS.length);
    for (const row of rows) {
      expect(isCanonical({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction }), `${row.type} is canonical`).toBe(true);
    }
    expect(rows.map((r) => r.type)).toEqual(["heading", "paragraph", "bulletListItem", "checkListItem", "divider", "embed", "table", "table"]);
    expect(rows.map((r) => r.plainText)).toEqual(expectedTexts(LEGACY_BLOCKS, "Ada"));
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // A table stored with its headers beside its rows keeps them as its header row (phase 8 fix round 1).
    expect(rows[7]!.content).toEqual(normalizeBlock({ id: "x", type: "table", content: { headers: ["Topic", "Ada"], rows: [["Cadence", "Weekly"]] }, props: {} }).content);
    expect(rows[7]!.plainText).toContain("Topic");

    // The token inside the paragraph keeps the paragraph's formatting; the one in the list item is plain text.
    expect(rows[1]!.content).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "Hello " },
        { type: "text", marks: [{ type: "bold" }], text: "Ada" },
        { type: "text", text: ", welcome." },
      ],
    });
    expect(rows[2]!.content).toEqual(normalizeBlock({ id: "x", type: "bulletListItem", content: "Call Ada today", props: {} }).content);
    expect(rows[3]!.content).toEqual(normalizeBlock({ id: "x", type: "checkListItem", content: { text: "Book the room", checked: true }, props: {} }).content);
    expect(JSON.stringify(rows)).not.toContain("{{name}}");

    // bind_embeds bound the embed at its position; its other props and its content are the island's, tokens resolved.
    const table = await prisma.baseTable.findFirstOrThrow({ where: { workspaceId: world.a.workspace.id, name: "T Ada" } });
    expect(rows[5]!.props).toEqual({ embedType: "table", viewConfig: { columns: ["a"] }, sourceId: table.id, sourceType: "base_table" });
    expect(rows[5]!.content).toEqual({ note: "Ada board" });

    const after = await prisma.pageTemplateVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(JSON.stringify(after.blocks)).toBe(JSON.stringify(before.blocks));
    expect(after.blocks).toEqual(LEGACY_BLOCKS);
  });

  it("a condition that hides block index 2 still hides the same block", async () => {
    const blocks: StoredTemplateBlock[] = [
      { type: "heading", content: "Plan", props: { level: 1 } },
      { type: "paragraph", content: "Intro for {{name}}" },
      { type: "heading", content: { text: "MENA notes" }, props: { level: 2 } },
      { type: "paragraph", content: { text: "Only in MENA" } },
    ];
    const { templateId } = await seedTemplate(world.a.workspace.id, world.a.owner.id, {
      blocks,
      conditions: [{ blockPosition: 2, variable: "region", operator: "=", value: "MENA" }],
    });

    const hidden = assertData(
      await instantiateTemplate(prisma, templateId, world.a.owner.id, { variableValues: { name: "Ada", region: "EU" }, workspaceId: world.a.workspace.id }),
    );
    expect((await pageRows(hidden.page.id)).map((r) => r.plainText)).toEqual(["Plan", "Intro for Ada"]);

    const shown = assertData(
      await instantiateTemplate(prisma, templateId, world.a.owner.id, { variableValues: { name: "Ada", region: "MENA" }, workspaceId: world.a.workspace.id }),
    );
    const rows = await pageRows(shown.page.id);
    expect(rows.map((r) => r.plainText)).toEqual(["Plan", "Intro for Ada", "MENA notes", "Only in MENA"]);
    expect(rows.every((r) => isCanonical({ id: r.id, type: r.type, content: r.content, props: r.props, direction: r.direction }))).toBe(true);

    const preview = assertData(await previewTemplate(prisma, templateId, { name: "Ada", region: "EU" }));
    expect(preview.blocks).toHaveLength(2);
    for (const b of preview.blocks as StoredTemplateBlock[]) {
      // A template block has no direction of its own; content and props are what is compared.
      expect(isCanonical({ id: "x", type: b.type, content: b.content, props: b.props ?? {}, direction: "auto" }), `preview ${b.type} is canonical`).toBe(true);
    }
    expect((preview.blocks as StoredTemplateBlock[]).map((b) => blockPlainText({ id: "x", type: b.type, content: b.content, props: b.props ?? {} }))).toEqual(["Plan", "Intro for Ada"]);
  });

  it("a value is literal text: Markdown markers in it are not read as formatting or links", async () => {
    const { templateId } = await seedTemplate(world.a.workspace.id, world.a.owner.id, { blocks: LEGACY_BLOCKS.slice(0, 3) });
    const value = "*Ada* [site](https://example.com)";

    const result = assertData(
      await instantiateTemplate(prisma, templateId, world.a.owner.id, { variableValues: { name: value }, workspaceId: world.a.workspace.id }),
    );
    const rows = await pageRows(result.page.id);
    expect(rows[1]!.content).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "Hello " },
        { type: "text", marks: [{ type: "bold" }], text: value },
        { type: "text", text: ", welcome." },
      ],
    });
    expect(rows[2]!.plainText).toBe(`Call ${value} today`);
    expect(JSON.stringify(rows[2]!.content)).not.toContain('"marks"');
  });

  it("an empty variable leaves no empty text behind; a stored block the package does not recognise is copied as stored", async () => {
    const odd = { type: "table", content: { rows: [["Cadence", "{{name}}"]], caption: "Agreement" }, props: {} };
    const { templateId } = await seedTemplate(world.a.workspace.id, world.a.owner.id, {
      blocks: [{ type: "paragraph", content: "**{{name}}**" }, odd],
    });

    const result = assertData(
      await instantiateTemplate(prisma, templateId, world.a.owner.id, { variableValues: { name: "" }, workspaceId: world.a.workspace.id }),
    );
    const rows = await pageRows(result.page.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.content).toEqual({ type: "paragraph" });
    expect(isCanonical({ id: rows[0]!.id, type: rows[0]!.type, content: rows[0]!.content, props: rows[0]!.props, direction: rows[0]!.direction })).toBe(true);
    // Kept as stored (R-B4 "keep"), tokens still replaced, its text still searchable.
    expect(rows[1]!.content).toEqual({ rows: [["Cadence", ""]], caption: "Agreement" });
    expect(rows[1]!.plainText).not.toBe("");
  });
});

/**
 * T076 C1: a template's blocks are read when a page is made from it, as a copy (never refused for their shape). Text
 * or rows over 256 KB cost seconds of synchronous reading each time a page is made, so they are refused where they
 * come in: when a version is published. Nothing is created. (A variable value is put into the blocks after they are
 * read, into document nodes, so it costs no such reading.)
 */
describe("template blocks too large to read (T076 C1)", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  const rows = Array.from({ length: 4000 }, (_, r) => Array.from({ length: 10 }, (_, c) => `c${r}_${c}`));

  it("publishing a version with a {rows} table over 256 KB is refused at once; the template is unchanged", async () => {
    const { templateId } = await seedTemplate(world.a.workspace.id, world.a.owner.id, { blocks: [{ type: "paragraph", content: "ok" }] });
    const start = performance.now();
    const result = await publishVersion(prisma, templateId, world.a.owner.id, {
      blocks: [{ type: "paragraph", content: "fine" }, { type: "table", content: { rows } }],
      variables: [],
      actions: [],
      conditions: [],
    });
    expect(performance.now() - start).toBeLessThan(3000);
    expect("error" in result && result.error).toBe("VALIDATION");
    expect("error" in result && result.message).toMatch(/at index 1/);
    expect("error" in result && result.message).toMatch(/too large/);
    expect((await prisma.pageTemplate.findUniqueOrThrow({ where: { id: templateId } })).currentVersion).toBe(1);
  });
});
