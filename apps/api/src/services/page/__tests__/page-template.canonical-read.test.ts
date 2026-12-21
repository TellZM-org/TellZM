/**
 * Spec 079, T047: a template version's blocks are read in the one block format
 * wherever they are handed out (the template read, the version diff), and the
 * stored version is never rewritten.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { normalizeBlock } from "@axon/page-doc";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { getTemplate } from "../page-template.service.js";
import { diffVersions } from "../page-template-version.service.js";

function assertData<T>(r: { error: string; message: string } | { data: T }): T {
  if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
  return r.data;
}

const json = (value: unknown) => value as Prisma.InputJsonValue;

/** The canonical content of a paragraph holding `text`. */
const paragraph = (text: string) => normalizeBlock({ id: "x", type: "paragraph", content: text, props: {} }).content;

describe("template version blocks are read in the one block format", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  async function seedTemplate(versions: unknown[][]) {
    const template = await prisma.pageTemplate.create({
      data: { workspaceId: world.a.workspace.id, name: "T", authorId: world.a.owner.id, status: "published", currentVersion: versions.length, tags: [] },
    });
    const ids: string[] = [];
    for (const [i, blocks] of versions.entries()) {
      const v = await prisma.pageTemplateVersion.create({
        data: { templateId: template.id, version: i + 1, blocks: json(blocks), variables: json([]), actions: json([]), conditions: json([]) },
      });
      ids.push(v.id);
    }
    return { templateId: template.id, versionIds: ids };
  }

  it("the template read hands out canonical blocks, keeps their other keys, and leaves the stored version as it was", async () => {
    const stored = [
      { type: "heading", content: "Title", props: { level: 1 }, position: 0, direction: "auto", parentBlockId: null },
      { type: "bulletList", content: { text: "an item" }, props: {}, position: 1, direction: "auto", parentBlockId: null },
      { type: "embed", content: { url: "x" }, props: { embedType: "table" }, position: 2, direction: "auto", parentBlockId: null },
    ];
    const { templateId, versionIds } = await seedTemplate([stored]);
    const before = await prisma.pageTemplateVersion.findUniqueOrThrow({ where: { id: versionIds[0]! } });

    const template = assertData(await getTemplate(prisma, templateId));

    expect(template.currentVersionData?.blocks).toEqual([
      { type: "heading", content: normalizeBlock({ id: "x", type: "heading", content: "Title", props: { level: 1 } }).content, props: { level: 1 }, position: 0, direction: "auto", parentBlockId: null },
      { type: "bulletListItem", content: normalizeBlock({ id: "x", type: "bulletListItem", content: "an item", props: {} }).content, props: {}, position: 1, direction: "auto", parentBlockId: null },
      stored[2],
    ]);
    const after = await prisma.pageTemplateVersion.findUniqueOrThrow({ where: { id: versionIds[0]! } });
    expect(JSON.stringify(after.blocks)).toBe(JSON.stringify(before.blocks));
  });

  it("the version diff compares blocks in the one block format: a legacy block and its canonical twin are not a change", async () => {
    const { versionIds } = await seedTemplate([
      [
        { type: "paragraph", content: "same text" },
        { type: "paragraph", content: { text: "old text" } },
      ],
      [
        { type: "paragraph", content: paragraph("same text"), props: {} },
        { type: "paragraph", content: paragraph("new text"), props: {} },
        { type: "paragraph", content: "added" },
      ],
    ]);

    const diff = assertData(await diffVersions(prisma, versionIds[0]!, versionIds[1]!));

    expect(diff.modified).toEqual([{ position: 1, type: "paragraph", content: paragraph("new text") }]);
    expect(diff.added).toEqual([{ position: 2, type: "paragraph", content: paragraph("added") }]);
    expect(diff.removed).toEqual([]);
  });
});
