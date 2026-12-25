/**
 * MCP tools for Spaces (features 043-044).
 *
 * Read scope: list_spaces, get_space, list_space_entries, get_space_entry.
 * Write scope: create_space_entry, update_space_entry, add_space_comment.
 *
 * TENANCY: every handler that takes a space / entry / content-type / pin id must
 * call a guard from ./space-tenancy.js FIRST. The MCP gate only checks the caller,
 * and the services look rows up by id alone — see that file for why. A new tool
 * that forwards an id without a guard is a cross-tenant hole; the table-driven
 * test in __tests__/mcp-space-tools-tenancy.test.ts is where to add its case.
 */
import * as spaceService from "../../space/space.service.js";
import { throwMcpIfPlanError } from "../errors.js";
import * as projectService from "../../project.service.js";
import * as commentService from "../../space/space-comment.service.js";
import * as recordService from "../../base/base-record.service.js";
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg, emitFromTool } from "./types.js";
import type { BaseField, FieldValue, SpaceBehaviourConfigInput } from "@axon/shared-types";
import { permittedEntryFieldIds } from "@axon/shared-types";
import { fieldFromDb } from "../../base/field-types.js";
import {
  assertSpaceInWorkspace,
  assertSpaceReadable,
  assertEntryReadable,
  assertSpaceWrite,
  assertTableWrite,
  loadEntryInWorkspace,
  assertContentTypeInWorkspace,
  assertPinInWorkspace,
} from "./space-tenancy.js";
import { assertProjectInWorkspace } from "./tenancy.js";
import type { PrismaClient } from "@prisma/client";

/** Live fields of a space's backing table, as BaseField. */
export async function spaceFields(prisma: PrismaClient, tableId: string): Promise<BaseField[]> {
  const rows = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    orderBy: { position: "asc" },
  });
  return rows.map((r) => fieldFromDb(r as never));
}

/**
 * Let callers address fields by name as well as by id.
 *
 * Field ids are cuids that carry no meaning to a model composing a call, and
 * requiring them made every write a two-step dance behind `get_space`. Names
 * are matched case-insensitively; an ambiguous name (two fields differing only
 * in case) is left alone rather than guessed at, so it surfaces as a normal
 * UNKNOWN_FIELD instead of silently writing the wrong column.
 */
function resolveValueKeys(
  values: Record<string, FieldValue>,
  fields: BaseField[],
): Record<string, FieldValue> {
  const byId = new Set(fields.map((f) => f.id));
  const byName = new Map<string, string[]>();
  for (const f of fields) {
    const key = f.name.trim().toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), f.id]);
  }

  const out: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith("__") || byId.has(key)) {
      out[key] = value;
      continue;
    }
    const matches = byName.get(key.trim().toLowerCase());
    out[matches && matches.length === 1 ? matches[0]! : key] = value;
  }
  return out;
}

/**
 * Turn a FIELD_NOT_IN_CONTENT_TYPE rejection into an actionable message.
 *
 * The bare error names the offending field but not the alternative, which
 * left callers guessing at ids. Appending the permitted set makes the failure
 * self-correcting on the retry.
 */
async function withPermittedFieldHint(
  prisma: PrismaClient,
  result: { error: string; message: string },
  spaceId: string,
  values: Record<string, FieldValue>,
  fields: BaseField[],
): Promise<string> {
  if (result.error !== "FIELD_NOT_IN_CONTENT_TYPE") return result.message;
  const ctId = values["__contentTypeId"];
  if (typeof ctId !== "string" || !ctId) return result.message;
  const ct = await prisma.spaceContentType.findFirst({
    where: { id: ctId, spaceId },
    select: { id: true, name: true, fieldIds: true },
  });
  if (!ct) return result.message;
  const permitted = describePermittedFields(
    { id: ct.id, name: ct.name, fieldIds: (ct.fieldIds as string[]) ?? [] },
    fields,
  );
  const list = permitted.map((f) => `${f.name} (${f.id}, ${f.type})`).join(", ");
  return `${result.message}. Fields permitted on "${ct.name}": ${list}`;
}

/** What an entry of this content type may carry — names included, since the
 *  point of reporting it is to be read rather than diffed against ids. */
function describePermittedFields(
  contentType: { id: string; name: string; fieldIds: string[] } | null,
  fields: BaseField[],
): Array<{ id: string; name: string; type: string }> {
  const permitted = permittedEntryFieldIds(contentType, fields);
  return fields
    .filter((f) => !permitted || permitted.has(f.id))
    .map((f) => ({ id: f.id, name: f.name, type: f.type }));
}

export function getSpacesTools(): ToolDefinition[] {
  return [
    // ─── READ ───────────────────────────────────────────────

    {
      name: "list_spaces",
      description:
        "List all spaces in the connected workspace. Returns each space's name, slug, description, entry count, content types, and categories.",
      requiredScope: "space.read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, ctx) => {
        const result = await spaceService.listSpaces(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        return { spaces: result.data, total: result.data.length };
      },
    },

    {
      name: "get_space",
      description:
        "Get a space's full details including its fields (schema), content types (post types with their field mappings), categories, and tags. Each content type also reports `permittedFields` — the exact fields an entry of that type may carry, which is what create_space_entry/update_space_entry validate against. Use this before creating entries to know what fields exist and what content types are available.",
      requiredScope: "space.read",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string", description: "The space ID" },
        },
        required: ["spaceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        if (!spaceId) throw new Error("spaceId is required");
        await assertSpaceReadable(ctx, spaceId);
        const result = await spaceService.getSpace(ctx.prisma, spaceId);
        if ("error" in result) throw new Error(result.message);

        // Report each content type's effective field set rather than leaving
        // the caller to re-derive it from fieldIds — the implicit space-wide
        // fields (Category, Status, Assignee, ...) are not in that list.
        const fields = result.data.fields as BaseField[];
        const contentTypes = result.data.contentTypes.map((ct) => ({
          ...ct,
          permittedFields: describePermittedFields(
            { id: ct.id, name: ct.name, fieldIds: ct.fieldIds },
            fields,
          ),
        }));
        return { ...result.data, contentTypes };
      },
    },

    {
      name: "list_space_entries",
      description:
        "List entries in a space with optional filtering. Returns entries with their field values. Use get_space first to understand the field schema.",
      requiredScope: "space.read",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string" },
          limit: { type: "number", description: "Max entries (default 50, max 200)" },
          contentTypeId: { type: "string", description: "Filter by content type ID (from get_space contentTypes)" },
        },
        required: ["spaceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        if (!spaceId) throw new Error("spaceId is required");
        const space = await assertSpaceReadable(ctx, spaceId);
        const limit = typeof args["limit"] === "number" ? Math.min(args["limit"] as number, 200) : 50;

        const result = await recordService.listRecords(
          ctx.prisma,
          { kind: "custom", id: space.tableId },
          { limit },
        );
        if ("error" in result) throw new Error(result.message);

        let items = result.data.items;
        const contentTypeId = stringArg(args, "contentTypeId");
        if (contentTypeId) {
          items = items.filter(
            (e) => (e.values["__contentTypeId"] as string | undefined) === contentTypeId,
          );
        }

        // Same enrichment the web list uses, so `__createdByName` /
        // `__assigneeName` are present here too rather than leaving a caller
        // with bare user ids it cannot render.
        const { loadEntryPeopleNames, attachEntryPeopleNames } = await import(
          "../../space/space-entry-community.service.js"
        );
        const people = await loadEntryPeopleNames(ctx.prisma, items);
        const enriched = attachEntryPeopleNames(items, people);

        return { items: enriched, total: enriched.length };
      },
    },

    {
      name: "get_space_entry",
      description:
        "Get a single space entry by ID with all field values and comments.",
      requiredScope: "space.read",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string" },
          entryId: { type: "string" },
        },
        required: ["spaceId", "entryId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entryId = stringArg(args, "entryId");
        if (!entryId) throw new Error("entryId is required");
        await assertEntryReadable(ctx, entryId);
        const result = await recordService.getRecord(ctx.prisma, entryId);
        if ("error" in result) throw new Error(result.message);
        const { loadEntryPeopleNames, attachEntryPeopleNames } = await import(
          "../../space/space-entry-community.service.js"
        );
        const people = await loadEntryPeopleNames(ctx.prisma, [result.data]);
        const [entry] = attachEntryPeopleNames([result.data], people);
        const comments = await commentService.listComments(ctx.prisma, entryId);
        return { entry: entry ?? result.data, comments };
      },
    },

    // ─── WRITE ──────────────────────────────────────────────

    {
      name: "create_space_entry",
      description:
        "Create a new entry in a space. Pass values as a map of fieldId (or field NAME, matched case-insensitively) → value. Use get_space to discover fields, content types, and each type's permittedFields. For a specific content type, pass contentTypeId or include '__contentTypeId' in values. Value formats: text→string, rich_text→string or JSON, number→number, date→ISO string, checkbox→boolean, select→option id, user→{userId: string}.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string" },
          values: { type: "object", description: "Map of fieldId or field name → value. Include '__contentTypeId' for typed entries." },
          contentTypeId: { type: "string", description: "Content type ID — automatically added to values as __contentTypeId" },
        },
        required: ["spaceId", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        const rawValues = args["values"] as Record<string, FieldValue> | undefined;
        if (!spaceId || !rawValues) throw new Error("spaceId and values are required");
        const space = await assertSpaceWrite(ctx, spaceId, { kind: "contribute" });

        const fields = await spaceFields(ctx.prisma, space.tableId);
        const values = resolveValueKeys(rawValues, fields);

        const contentTypeId = stringArg(args, "contentTypeId");
        if (contentTypeId && !values["__contentTypeId"]) {
          values["__contentTypeId"] = contentTypeId;
        }

        const result = await recordService.createRecord(ctx.prisma, {
          tableId: space.tableId,
          values,
          createdById: ctx.connection.userId,
        });
        if ("error" in result) {
          throw new Error(
            await withPermittedFieldHint(ctx.prisma, result, space.id, values, fields),
          );
        }
        return result.data;
      },
    },

    {
      name: "update_space_entry",
      description:
        "Update field values on an existing space entry. Pass only the fields you want to change, keyed by fieldId or field NAME (matched case-insensitively).",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          entryId: { type: "string" },
          values: { type: "object", description: "Partial map of fieldId or field name → new value" },
        },
        required: ["entryId", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entryId = stringArg(args, "entryId");
        const rawValues = args["values"] as Record<string, FieldValue> | undefined;
        if (!entryId || !rawValues) throw new Error("entryId and values are required");

        const record = await loadEntryInWorkspace(ctx, entryId);
        const space = await ctx.prisma.space.findFirst({
          where: { tableId: record.tableId, deletedAt: null },
          select: { id: true },
        });
        await assertTableWrite(ctx, record.tableId, { kind: "edit", entryIds: [entryId] });

        const fields = await spaceFields(ctx.prisma, record.tableId);
        const values = resolveValueKeys(rawValues, fields);

        const result = await recordService.patchRecord(ctx.prisma, entryId, values, {
          actorId: ctx.connection.userId,
        });
        if ("error" in result) {
          if (!space) throw new Error(result.message);
          // The content type lives on the stored entry, not on the patch, so
          // read it back for the hint when the caller did not restate it.
          const stored = await ctx.prisma.baseRecord.findUnique({
            where: { id: entryId },
            select: { values: true },
          });
          const merged = {
            ...((stored?.values as Record<string, FieldValue>) ?? {}),
            ...values,
          };
          throw new Error(
            await withPermittedFieldHint(ctx.prisma, result, space.id, merged, fields),
          );
        }
        return result.data;
      },
    },

    {
      name: "add_space_comment",
      description:
        "Add a comment to a space entry. Content can be plain text (string) or rich text (Tiptap JSON). Returns the created comment with author info.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string" },
          entryId: { type: "string" },
          content: { description: "Comment text (string) or Tiptap JSON object" },
          parentCommentId: { type: "string", description: "Reply to a specific comment (optional)" },
        },
        required: ["spaceId", "entryId", "content"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        const entryId = stringArg(args, "entryId");
        const content = args["content"];
        if (!spaceId || !entryId || !content) throw new Error("spaceId, entryId, and content are required");
        const parentCommentId = stringArg(args, "parentCommentId");

        const tiptapContent = typeof content === "string"
          ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] }
          : content;

        const entry = await loadEntryInWorkspace(ctx, entryId);
        await assertTableWrite(ctx, entry.tableId, { kind: "contribute" });
        const result = await commentService.addComment(ctx.prisma, {
          entryId,
          authorId: ctx.connection.userId,
          content: tiptapContent,
          parentCommentId,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_space_entry",
      description: "Delete (soft-delete) a space entry by ID.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: { spaceId: { type: "string" }, entryId: { type: "string" } },
        required: ["spaceId", "entryId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        const entryId = stringArg(args, "entryId");
        if (!spaceId || !entryId) throw new Error("spaceId and entryId are required");
        const entry = await loadEntryInWorkspace(ctx, entryId);
        await assertTableWrite(ctx, entry.tableId, { kind: "delete", entryIds: [entryId] });
        const result = await recordService.deleteRecord(ctx.prisma, entryId);
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    {
      name: "react_to_entry",
      description: "Toggle an emoji reaction on a space entry. Reaction types: thumbs_up, heart, celebrate, eyes, thinking, rocket. If the user already has this reaction, it removes it.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          entryId: { type: "string" },
          reactionType: { type: "string", enum: ["thumbs_up", "heart", "celebrate", "eyes", "thinking", "rocket"] },
        },
        required: ["entryId", "reactionType"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entryId = stringArg(args, "entryId");
        const reactionType = stringArg(args, "reactionType");
        if (!entryId || !reactionType) throw new Error("entryId and reactionType are required");
        await assertEntryReadable(ctx, entryId);
        const { toggleReaction } = await import("../../space/space-reaction.service.js");
        return toggleReaction(ctx.prisma, entryId, ctx.connection.userId, reactionType);
      },
    },

    {
      name: "vote_on_entry",
      description: "Cast an upvote or downvote on a space entry. If the user already voted in the same direction, the vote is removed (toggle). If voted in the opposite direction, it switches.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          entryId: { type: "string" },
          direction: { type: "string", enum: ["up", "down"] },
        },
        required: ["entryId", "direction"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entryId = stringArg(args, "entryId");
        const direction = stringArg(args, "direction") as "up" | "down";
        if (!entryId || !direction) throw new Error("entryId and direction are required");
        await assertEntryReadable(ctx, entryId);
        const { castVote } = await import("../../space/space-vote.service.js");
        return castVote(ctx.prisma, entryId, ctx.connection.userId, direction);
      },
    },

    {
      name: "pin_space_entry",
      description: "Pin a space entry to the top of the list. Max 5 pins per space. Requires manager role.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: { spaceId: { type: "string" }, entryId: { type: "string" } },
        required: ["spaceId", "entryId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        const entryId = stringArg(args, "entryId");
        if (!spaceId || !entryId) throw new Error("spaceId and entryId are required");
        const space = await assertSpaceWrite(ctx, spaceId, { kind: "structure" });
        const entry = await loadEntryInWorkspace(ctx, entryId);
        // A pin ties an entry to a space, so it must be an entry OF this space. Pinning
        // another space's entry would make `listPins` (which includes the entry) return it.
        if (entry.tableId !== space.tableId) throw new Error("Entry not found");
        const { pinEntry } = await import("../../space/space-pin.service.js");
        const result = await pinEntry(ctx.prisma, spaceId, entryId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "unpin_space_entry",
      description: "Unpin a space entry. Pass the pin ID (from list_spaces pins data).",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: { pinId: { type: "string" } },
        required: ["pinId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pinId = stringArg(args, "pinId");
        if (!pinId) throw new Error("pinId is required");
        const pin = await assertPinInWorkspace(ctx, pinId);
        await assertSpaceWrite(ctx, pin.spaceId, { kind: "structure" });
        const { unpinEntry } = await import("../../space/space-pin.service.js");
        const result = await unpinEntry(ctx.prisma, pinId);
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    // ─── SPACE LIFECYCLE (G1) ───────────────────────────────

    {
      name: "create_space",
      description:
        "Create a new Space in the connected workspace. A Space is a structured collection (board/list/table/etc.) backed by its own table. Pass a name; optionally a slug, a templateId (from list_space_templates — seeds content types + fields), icon, color, description, and categories (array of {id, name, color?}). Returns the new space including its fields. Add content types with create_space_content_type and entries with create_space_entry.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string" },
          slug: { type: "string" },
          templateId: { type: "string", description: "Optional space template to seed fields/content types/categories" },
          icon: { type: "string" },
          color: { type: "string", description: "Hex color" },
          description: { type: "string" },
          categories: {
            type: "array",
            description: "Optional categories: [{ id, name, color? }]",
            items: { type: "object" },
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const name = stringArg(args, "name");
        if (!name) throw new Error("name is required");
        const result = await spaceService.createSpace(ctx.prisma, {
          workspaceId: ctx.connection.workspaceId,
          createdById: ctx.connection.userId,
          name,
          slug: stringArg(args, "slug"),
          templateId: stringArg(args, "templateId"),
          icon: stringArg(args, "icon") ?? null,
          color: stringArg(args, "color") ?? null,
          description: stringArg(args, "description") ?? null,
          categories: args["categories"] as
            | Array<{ id: string; name: string; color?: string }>
            | undefined,
        });
        throwMcpIfPlanError(result);
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:created", { workspaceId: ctx.connection.workspaceId, spaceId: result.data.id });
        return result.data;
      },
    },

    {
      name: "update_space",
      description:
        "Update a Space's metadata and behaviour: name, icon, color, description, categories (array of {id, name, color?}), defaultView, boardGroupByFieldId, and config (behaviour: { itemNoun, itemNounPlural, enabledViewTypes:[list|table|kanban|calendar|timeline|form|pivot], requiredFieldIds:[fieldId], defaultFilters }). Pass only what changes.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string" },
          name: { type: "string" },
          icon: { type: "string" },
          color: { type: "string" },
          description: { type: "string" },
          categories: { type: "array", items: { type: "object" } },
          defaultView: { type: "string" },
          boardGroupByFieldId: { type: "string" },
          config: {
            type: "object",
            description:
              "Behaviour config: { itemNoun?, itemNounPlural?, enabledViewTypes?: string[], requiredFieldIds?: string[], defaultFilters? }",
          },
        },
        required: ["spaceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        if (!spaceId) throw new Error("spaceId is required");
        await assertSpaceWrite(ctx, spaceId, { kind: "structure" });
        const result = await spaceService.updateSpace(ctx.prisma, spaceId, {
          name: stringArg(args, "name"),
          icon: stringArg(args, "icon"),
          color: stringArg(args, "color"),
          description: stringArg(args, "description"),
          categories: args["categories"] as
            | Array<{ id: string; name: string; color?: string }>
            | undefined,
          defaultView: stringArg(args, "defaultView"),
          boardGroupByFieldId: stringArg(args, "boardGroupByFieldId"),
          config: args["config"] as SpaceBehaviourConfigInput | undefined,
        });
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:updated", { workspaceId: ctx.connection.workspaceId, spaceId });
        return result.data;
      },
    },

    {
      name: "delete_space",
      description: "Soft-delete a Space (its entries become inaccessible; reversible in the DB). Pass the spaceId.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: { spaceId: { type: "string" } },
        required: ["spaceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        if (!spaceId) throw new Error("spaceId is required");
        await assertSpaceWrite(ctx, spaceId, { kind: "structure" });
        const result = await spaceService.deleteSpace(ctx.prisma, spaceId);
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:deleted", { workspaceId: result.data.workspaceId, spaceId });
        return result.data;
      },
    },

    // ─── CONTENT TYPES (G2) ─────────────────────────────────

    {
      name: "create_space_content_type",
      description:
        "Create a content type (a post/entry type, e.g. Bug or Story) in a Space. Pass spaceId and name; optionally icon, color, and fieldIds (the subset of the space's field ids this type exposes — omit to include all). Use the returned id as contentTypeId when creating entries.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string" },
          name: { type: "string" },
          icon: { type: "string" },
          color: { type: "string" },
          fieldIds: { type: "array", items: { type: "string" } },
        },
        required: ["spaceId", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const spaceId = stringArg(args, "spaceId");
        const name = stringArg(args, "name");
        if (!spaceId || !name) throw new Error("spaceId and name are required");
        await assertSpaceWrite(ctx, spaceId, { kind: "structure" });
        const result = await spaceService.createContentType(ctx.prisma, spaceId, {
          name,
          icon: stringArg(args, "icon") ?? null,
          color: stringArg(args, "color") ?? null,
          fieldIds: args["fieldIds"] as string[] | undefined,
        });
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:updated", { workspaceId: ctx.connection.workspaceId, spaceId });
        return result.data;
      },
    },

    {
      name: "update_space_content_type",
      description:
        "Update a content type: name, icon, color, fieldIds (exposed fields), fieldOverrides (per-type select/relation overrides), or sortOrder. Pass only what changes.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          contentTypeId: { type: "string" },
          name: { type: "string" },
          icon: { type: "string" },
          color: { type: "string" },
          fieldIds: { type: "array", items: { type: "string" } },
          fieldOverrides: { type: "object" },
          sortOrder: { type: "number" },
        },
        required: ["contentTypeId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const contentTypeId = stringArg(args, "contentTypeId");
        if (!contentTypeId) throw new Error("contentTypeId is required");
        const ct = await assertContentTypeInWorkspace(ctx, contentTypeId);
        await assertSpaceWrite(ctx, ct.spaceId, { kind: "structure" });
        const result = await spaceService.updateContentType(ctx.prisma, contentTypeId, {
          name: stringArg(args, "name"),
          icon: stringArg(args, "icon"),
          color: stringArg(args, "color"),
          fieldIds: args["fieldIds"] as string[] | undefined,
          fieldOverrides: args["fieldOverrides"] as Record<string, unknown> | undefined,
          sortOrder: numberArg(args, "sortOrder"),
        });
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:updated", { workspaceId: ctx.connection.workspaceId });
        return result.data;
      },
    },

    {
      name: "delete_space_content_type",
      description: "Delete a content type from a Space. Pass the contentTypeId.",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: { contentTypeId: { type: "string" } },
        required: ["contentTypeId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const contentTypeId = stringArg(args, "contentTypeId");
        if (!contentTypeId) throw new Error("contentTypeId is required");
        const ctDel = await assertContentTypeInWorkspace(ctx, contentTypeId);
        await assertSpaceWrite(ctx, ctDel.spaceId, { kind: "structure" });
        const result = await spaceService.deleteContentType(ctx.prisma, contentTypeId);
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:updated", { workspaceId: ctx.connection.workspaceId });
        return result.data;
      },
    },

    // ─── PROJECT ↔ SPACE LINK (G3) ──────────────────────────

    {
      name: "link_project_to_space",
      description:
        "Attach a Project to a Space, so the space owns that project (and its tasks/pages are reachable through the space). Pass projectId and spaceId. A project belongs to at most one space; this replaces any existing link.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string" }, spaceId: { type: "string" } },
        required: ["projectId", "spaceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const spaceId = stringArg(args, "spaceId");
        if (!projectId || !spaceId) throw new Error("projectId and spaceId are required");
        await assertSpaceWrite(ctx, spaceId, { kind: "structure" });
        const result = await projectService.setProjectSpace(
          ctx.prisma,
          projectId,
          ctx.connection.workspaceId,
          spaceId,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:updated", { workspaceId: ctx.connection.workspaceId, spaceId });
        return { id: result.data.id, name: result.data.name, spaceId: result.data.spaceId };
      },
    },

    {
      name: "unlink_project_from_space",
      description: "Detach a Project from its Space (sets the project's space to none). Pass the projectId.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string" } },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");
        await assertProjectInWorkspace(ctx, projectId);
        const linked = await ctx.prisma.project.findUnique({ where: { id: projectId }, select: { spaceId: true } });
        if (linked?.spaceId) await assertSpaceWrite(ctx, linked.spaceId, { kind: "structure" });
        const result = await projectService.setProjectSpace(
          ctx.prisma,
          projectId,
          ctx.connection.workspaceId,
          null,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        emitFromTool(ctx, "space:updated", { workspaceId: ctx.connection.workspaceId });
        return { id: result.data.id, name: result.data.name, spaceId: result.data.spaceId };
      },
    },
  ];
}
