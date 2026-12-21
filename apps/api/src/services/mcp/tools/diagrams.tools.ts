/**
 * MCP tools for Diagrams (feature 057).
 *
 * Two scopes:
 *   - diagrams.read  → list/get whiteboards, shapes, connections, embeds; export
 *   - diagrams.write → lifecycle, embed CRUD, library permissions, scene mutations
 *
 * Every handler delegates to the diagram services so permission checks,
 * validation, and socket emits happen identically to the REST path.
 */
import * as wbService from "../../diagram/whiteboard.service.js";
import { withImageNote, withImageNotes } from "../../diagram/scene-images.js";
import * as sceneService from "../../diagram/scene.service.js";
import * as embedService from "../../diagram/embed.service.js";
import * as permService from "../../diagram/whiteboard-permissions.service.js";
import * as drawioService from "../../diagram/drawio.service.js";
import { exportWhiteboardImage } from "../../diagram/export.service.js";
import type { ToolDefinition, ToolContext } from "./types.js";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import { McpServiceError } from "../errors.js";
import { stringArg, stringArrayArg, emitFromTool, emitSceneFromTool } from "./types.js";
import { assertPageInWorkspace, assertWhiteboardInWorkspace } from "./tenancy.js";
import type {
  AutoLayoutInput,
  WhiteboardLibraryQuery,
  ExportWhiteboardInput,
} from "@axon/shared-types";

function ctxFor(c: ToolContext): { userId: string; workspaceId: string } {
  return { userId: c.connection.userId, workspaceId: c.connection.workspaceId };
}

function unwrap<T>(r: { ok: true; data: T } | { ok: false; error: { code: string; message: string } }): T {
  // On the page, not stored yet: the assistant must not send it again (spec 079 R-D15), as for the page tools.
  if (!r.ok && r.error.code === PAGE_WRITE_PENDING) throw new McpServiceError("PAGE_WRITE_PENDING", r.error.message);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}

export function getDiagramsTools(): ToolDefinition[] {
  return [
    // ─── Read tools ────────────────────────────────────────────

    {
      name: "list_whiteboards",
      description:
        "List whiteboards (Excalidraw kind by default) in the workspace, with optional location/owner/title filters and pagination. Pass kind='diagram' to list drawio diagrams instead.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: {
          q: { type: "string" },
          location: { type: "string", enum: ["page", "library", "any"] },
          kind: { type: "string", enum: ["whiteboard", "diagram"] },
          ownerId: { type: "string" },
          cursor: { type: "string" },
          limit: { type: "number", minimum: 1, maximum: 100 },
          sort: { type: "string", enum: ["updated_desc", "created_desc", "title_asc"] },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const query: WhiteboardLibraryQuery = {
          q: stringArg(args, "q"),
          location: (stringArg(args, "location") as "page" | "library" | "any" | undefined) ?? "any",
          kind: stringArg(args, "kind") as WhiteboardLibraryQuery["kind"],
          ownerId: stringArg(args, "ownerId"),
          cursor: stringArg(args, "cursor"),
          limit: typeof args.limit === "number" ? args.limit : undefined,
          sort: (stringArg(args, "sort") as "updated_desc" | "created_desc" | "title_asc" | undefined) ?? "updated_desc",
        };
        return unwrap(await wbService.listLibraryWhiteboards(ctx.prisma, ctxFor(ctx), query));
      },
    },

    {
      name: "list_diagrams",
      description: "List drawio diagrams in the workspace (alias for list_whiteboards with kind='diagram').",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: {
          q: { type: "string" },
          location: { type: "string", enum: ["page", "library", "any"] },
          ownerId: { type: "string" },
          cursor: { type: "string" },
          limit: { type: "number", minimum: 1, maximum: 100 },
          sort: { type: "string", enum: ["updated_desc", "created_desc", "title_asc"] },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const query: WhiteboardLibraryQuery = {
          q: stringArg(args, "q"),
          location: (stringArg(args, "location") as "page" | "library" | "any" | undefined) ?? "any",
          kind: "diagram",
          ownerId: stringArg(args, "ownerId"),
          cursor: stringArg(args, "cursor"),
          limit: typeof args.limit === "number" ? args.limit : undefined,
          sort: (stringArg(args, "sort") as "updated_desc" | "created_desc" | "title_asc" | undefined) ?? "updated_desc",
        };
        return unwrap(await wbService.listLibraryWhiteboards(ctx.prisma, ctxFor(ctx), query));
      },
    },

    {
      name: "list_page_whiteboards",
      description: "List whiteboards anchored on a given page, plus embeds present on it.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { pageId: { type: "string" } },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        return { items: unwrap(await wbService.listPageWhiteboards(ctx.prisma, ctxFor(ctx), pageId)) };
      },
    },

    {
      name: "list_library_whiteboards",
      description:
        "List library-only whiteboards (homePageId is null). Pass folderId to list just one folder's own boards, or folderId=\"root\" for boards not in any folder. Omit it for the whole library.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: {
          q: { type: "string" },
          folderId: {
            type: "string",
            description: 'A folder id, or "root" for boards outside any folder. Omit for the whole library.',
          },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        // "root" rather than a JSON null: MCP schemas make an explicit null
        // awkward to express, and omitted-vs-null is a real distinction here —
        // "don't filter" and "only the root" are different questions.
        const raw = stringArg(args, "folderId");
        const folderId = raw === undefined ? undefined : raw === "root" ? null : raw;
        return unwrap(
          await wbService.listLibraryWhiteboards(ctx.prisma, ctxFor(ctx), {
            location: "library",
            q: stringArg(args, "q"),
            ...(folderId !== undefined ? { folderId } : {}),
          }),
        );
      },
    },

    {
      name: "move_whiteboard_to_folder",
      description:
        'Move a whiteboard or diagram into a library folder, or pass folderId="root" to move it back out to the library root. The board\'s own kind decides which hierarchy, so you do not pass a kind — a whiteboard can only go in a whiteboard folder.',
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          folderId: { type: "string", description: 'Target folder id, or "root" for the library root.' },
        },
        required: ["whiteboardId", "folderId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const whiteboardId = stringArg(args, "whiteboardId");
        if (!whiteboardId) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, whiteboardId);
        const raw = stringArg(args, "folderId");
        const folderId = raw === "root" || !raw ? null : raw;
        const moved = unwrap(
          await wbService.moveWhiteboardToFolder(ctx.prisma, ctxFor(ctx), whiteboardId, folderId),
        );
        // Same event and payload the REST route sends for this operation —
        // matched deliberately, so a browser cannot tell which path made the
        // change.
        emitFromTool(ctx, "whiteboard:updated", {
          whiteboardId: moved.id,
          deltaType: "folder",
        });
        return moved;
      },
    },

    {
      name: "find_whiteboard",
      description: "Search whiteboards by title across the workspace.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const q = stringArg(args, "query");
        if (!q) throw new Error("query is required");
        return unwrap(await wbService.listLibraryWhiteboards(ctx.prisma, ctxFor(ctx), { q, location: "any" }));
      },
    },

    {
      name: "get_whiteboard",
      description: "Get a whiteboard's full structured scene (shapes, connections, groups, viewport) plus location metadata. The data of an image is shown as a short note; send the note back unchanged to keep the image.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const wb = unwrap(await wbService.getWhiteboard(ctx.prisma, ctxFor(ctx), id));
        return { ...wb, scene: withImageNotes(wb.scene) };
      },
    },

    {
      name: "get_shape",
      description: "Read a single shape by id.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, shapeId: { type: "string" } },
        required: ["whiteboardId", "shapeId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const shapeId = stringArg(args, "shapeId");
        if (!id || !shapeId) throw new Error("whiteboardId and shapeId are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const wb = unwrap(await wbService.getWhiteboard(ctx.prisma, ctxFor(ctx), id));
        const s = wb.scene.shapes.find((x) => x.id === shapeId);
        if (!s) throw new Error(`Shape ${shapeId} not found`);
        return withImageNote(s);
      },
    },

    {
      name: "get_connection",
      description: "Read a single connection by id.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, connectionId: { type: "string" } },
        required: ["whiteboardId", "connectionId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const connId = stringArg(args, "connectionId");
        if (!id || !connId) throw new Error("whiteboardId and connectionId are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const wb = unwrap(await wbService.getWhiteboard(ctx.prisma, ctxFor(ctx), id));
        const c = wb.scene.connections.find((x) => x.id === connId);
        if (!c) throw new Error(`Connection ${connId} not found`);
        return c;
      },
    },

    {
      name: "list_whiteboard_embeds",
      description: "List embed blocks referencing a given source whiteboard.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        return { embeds: unwrap(await wbService.listEmbedsForWhiteboard(ctx.prisma, ctxFor(ctx), id)) };
      },
    },

    {
      name: "export_whiteboard_image",
      description: "Export a whiteboard as base64-encoded SVG or PNG. Optional shape selection and resolution scale.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          format: { type: "string", enum: ["svg", "png"] },
          scale: { type: "number", enum: [1, 2, 3, 4] },
          background: { type: "string", enum: ["white", "transparent", "currentTheme"] },
          selection: {
            type: "object",
            properties: { shapeIds: { type: "array", items: { type: "string" } } },
            additionalProperties: false,
          },
        },
        required: ["whiteboardId", "format"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const format = stringArg(args, "format") as "svg" | "png" | undefined;
        if (!id || !format) throw new Error("whiteboardId and format are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const sel = (args.selection as { shapeIds?: string[] } | undefined)?.shapeIds;
        const input: ExportWhiteboardInput = {
          format,
          scale: typeof args.scale === "number" ? (args.scale as 1 | 2 | 3 | 4) : undefined,
          background: stringArg(args, "background") as ExportWhiteboardInput["background"],
          selection: sel && sel.length > 0 ? { shapeIds: sel } : undefined,
        };
        return unwrap(await exportWhiteboardImage(ctx.prisma, { userId: ctx.connection.userId }, id, input));
      },
    },

    // ─── Whiteboard lifecycle (write) ──────────────────────────

    {
      name: "create_whiteboard_in_page",
      description:
        "Create a new page-anchored whiteboard (Excalidraw). Inserts the home block on the target page. Diagrams (drawio) cannot be page-anchored — create them via create_diagram_in_library and embed.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string" },
          title: { type: "string" },
          blockPosition: { type: "number" },
          parentBlockId: { type: ["string", "null"] },
        },
        required: ["pageId", "title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const title = stringArg(args, "title");
        if (!pageId || !title) throw new Error("pageId and title are required");
        await assertPageInWorkspace(ctx, pageId);
        return unwrap(
          await wbService.createWhiteboardInPage(ctx.prisma, ctxFor(ctx), {
            pageId,
            title,
            blockPosition: typeof args.blockPosition === "number" ? args.blockPosition : undefined,
            parentBlockId: stringArg(args, "parentBlockId") ?? null,
          }),
        );
      },
    },

    {
      name: "create_whiteboard_in_library",
      description:
        "Create a new whiteboard or diagram directly in the workspace library (no page anchor). kind defaults to 'whiteboard'. Pass folderId to file it straight into a library folder — use list_diagram_folders to find one. Whiteboard and diagram folders are separate hierarchies, so the folder must match the kind.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          kind: { type: "string", enum: ["whiteboard", "diagram"] },
          folderId: { type: "string", description: "Library folder to create it in; omit for the library root." },
        },
        required: ["title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const title = stringArg(args, "title");
        if (!title) throw new Error("title is required");
        const kind = stringArg(args, "kind") as "whiteboard" | "diagram" | undefined;
        const folderId = stringArg(args, "folderId") ?? null;
        const created = unwrap(
          await wbService.createWhiteboardInLibrary(ctx.prisma, ctxFor(ctx), title, kind ?? "whiteboard", folderId),
        );
        emitFromTool(ctx, "whiteboard:created", {
          whiteboardId: created.whiteboard.id,
          workspaceId: ctx.connection.workspaceId,
          location: "library",
          title: created.whiteboard.title,
          ownerId: created.whiteboard.ownerId,
        });
        return created;
      },
    },

    {
      name: "create_diagram_in_library",
      description: "Create a new drawio diagram in the workspace library (alias for create_whiteboard_in_library with kind='diagram').",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const title = stringArg(args, "title");
        if (!title) throw new Error("title is required");
        return unwrap(await wbService.createWhiteboardInLibrary(ctx.prisma, ctxFor(ctx), title, "diagram"));
      },
    },

    {
      name: "update_whiteboard_title",
      description: "Update a whiteboard's title.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, title: { type: "string" } },
        required: ["whiteboardId", "title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const title = stringArg(args, "title");
        if (!id || !title) throw new Error("whiteboardId and title are required");
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(await wbService.updateWhiteboardTitle(ctx.prisma, ctxFor(ctx), id, title));
      },
    },

    {
      name: "promote_whiteboard_to_library",
      description:
        "Promote a page-anchored whiteboard to the workspace library. Removes the home page block and seeds permissions from the page so nobody loses access.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(await wbService.promoteWhiteboardToLibrary(ctx.prisma, ctxFor(ctx), id));
      },
    },

    {
      name: "move_whiteboard_to_page",
      description:
        "Move a library whiteboard to a target page. Inserts a whiteboard home block on that page and clears library permissions.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          pageId: { type: "string" },
          blockPosition: { type: "number" },
          parentBlockId: { type: ["string", "null"] },
        },
        required: ["whiteboardId", "pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const pageId = stringArg(args, "pageId");
        if (!id || !pageId) throw new Error("whiteboardId and pageId are required");
        await assertPageInWorkspace(ctx, pageId);
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(
          await wbService.moveWhiteboardToPage(ctx.prisma, ctxFor(ctx), id, {
            pageId,
            blockPosition: typeof args.blockPosition === "number" ? args.blockPosition : undefined,
            parentBlockId: stringArg(args, "parentBlockId") ?? null,
          }),
        );
      },
    },

    {
      name: "delete_whiteboard",
      description: "Soft-delete a whiteboard. Embed blocks pointing at it switch to a placeholder; row purged after 30 days.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(await wbService.softDeleteWhiteboard(ctx.prisma, ctxFor(ctx), id));
      },
    },

    // ─── Embed blocks ──────────────────────────────────────────

    {
      name: "create_whiteboard_embed_block",
      description: "Insert an embed block on a page that references an existing whiteboard.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string" },
          whiteboardId: { type: "string" },
          blockPosition: { type: "number" },
          parentBlockId: { type: ["string", "null"] },
        },
        required: ["pageId", "whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const whiteboardId = stringArg(args, "whiteboardId");
        if (!pageId || !whiteboardId) throw new Error("pageId and whiteboardId are required");
        await assertPageInWorkspace(ctx, pageId);
        await assertWhiteboardInWorkspace(ctx, whiteboardId);
        await assertWhiteboardInWorkspace(ctx, whiteboardId);
        return unwrap(
          await embedService.createWhiteboardEmbedBlock(
            ctx.prisma,
            ctxFor(ctx),
            pageId,
            whiteboardId,
            typeof args.blockPosition === "number" ? args.blockPosition : undefined,
            stringArg(args, "parentBlockId") ?? null,
          ),
        );
      },
    },

    {
      name: "delete_whiteboard_embed_block",
      description: "Remove an embed block from a page (does NOT delete the source whiteboard).",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { pageId: { type: "string" }, blockId: { type: "string" } },
        required: ["pageId", "blockId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const blockId = stringArg(args, "blockId");
        if (!pageId || !blockId) throw new Error("pageId and blockId are required");
        await assertPageInWorkspace(ctx, pageId);
        return unwrap(await embedService.deleteWhiteboardEmbedBlock(ctx.prisma, ctxFor(ctx), pageId, blockId));
      },
    },

    // ─── Library permissions ───────────────────────────────────

    {
      name: "set_library_whiteboard_permissions",
      description:
        "Replace all permission grants on a library whiteboard with the provided set (atomic). Each grant: { subjectType: USER|TEAM|WORKSPACE, subjectId, level: VIEW|EDIT }. Owner cannot be demoted.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          grants: {
            type: "array",
            items: {
              type: "object",
              properties: {
                subjectType: { type: "string", enum: ["USER", "TEAM", "WORKSPACE"] },
                subjectId: { type: "string" },
                level: { type: "string", enum: ["VIEW", "EDIT"] },
              },
              required: ["subjectType", "subjectId", "level"],
              additionalProperties: false,
            },
          },
        },
        required: ["whiteboardId", "grants"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const grants = (args.grants ?? []) as Array<{ subjectType: string; subjectId: string; level: string }>;
        // Replace = list existing, revoke each, then grant the new ones.
        const existing = unwrap(await permService.listPermissions(ctx.prisma, { userId: ctx.connection.userId }, id));
        for (const e of existing) {
          await permService.revokePermission(ctx.prisma, { userId: ctx.connection.userId }, id, e.id);
        }
        const created = [];
        for (const g of grants) {
          created.push(unwrap(await permService.grantPermission(ctx.prisma, { userId: ctx.connection.userId }, id, g)));
        }
        return { permissions: created };
      },
    },

    {
      name: "revoke_library_whiteboard_permission",
      description: "Revoke a single permission grant on a library whiteboard.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, permissionId: { type: "string" } },
        required: ["whiteboardId", "permissionId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const permissionId = stringArg(args, "permissionId");
        if (!id || !permissionId) throw new Error("whiteboardId and permissionId are required");
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(
          await permService.revokePermission(ctx.prisma, { userId: ctx.connection.userId }, id, permissionId),
        );
      },
    },

    // ─── Shapes ────────────────────────────────────────────────

    {
      name: "add_shape",
      description:
        "Add a single shape with explicit position, size, content, and style. Shape type ∈ {rectangle, ellipse, diamond, text, stickyNote, image, freedraw, line}.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, shape: { type: "object" } },
        required: ["whiteboardId", "shape"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(await sceneService.addShape(ctx.prisma, { userId: ctx.connection.userId }, id, args.shape));
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "add_shapes_batch",
      description: "Add many shapes atomically (all-or-nothing).",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapes: { type: "array", items: { type: "object" } },
        },
        required: ["whiteboardId", "shapes"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const shapes = Array.isArray(args.shapes) ? (args.shapes as unknown[]) : [];
        const result = unwrap(
          await sceneService.addShapesBatch(ctx.prisma, { userId: ctx.connection.userId }, id, shapes),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "update_shape",
      description: "Patch one or more fields on an existing shape (by id). Type is immutable; delete + add to change type.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeId: { type: "string" },
          patch: { type: "object" },
        },
        required: ["whiteboardId", "shapeId", "patch"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const shapeId = stringArg(args, "shapeId");
        if (!id || !shapeId) throw new Error("whiteboardId and shapeId are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.updateShape(ctx.prisma, { userId: ctx.connection.userId }, id, shapeId, args.patch),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "delete_shape",
      description: "Delete one or more shapes by id. Connections touching them are auto-dropped. Partial-success on missing ids.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeIds: { type: "array", items: { type: "string" } },
        },
        required: ["whiteboardId", "shapeIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const ids = stringArrayArg(args, "shapeIds");
        if (!id || !ids) throw new Error("whiteboardId and shapeIds are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(await sceneService.deleteShapes(ctx.prisma, { userId: ctx.connection.userId }, id, ids));
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    // ─── Connections ───────────────────────────────────────────

    {
      name: "add_connection",
      description:
        "Connect two shapes with an arrow. Both shape ids must exist and be different. Style and label optional; arrow type defaults to 'triangle'.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, connection: { type: "object" } },
        required: ["whiteboardId", "connection"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.addConnection(ctx.prisma, { userId: ctx.connection.userId }, id, args.connection),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "update_connection",
      description: "Patch label, arrow type, style, waypoints, or endpoints on an existing connection (by id).",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          connectionId: { type: "string" },
          patch: { type: "object" },
        },
        required: ["whiteboardId", "connectionId", "patch"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const connId = stringArg(args, "connectionId");
        if (!id || !connId) throw new Error("whiteboardId and connectionId are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.updateConnection(ctx.prisma, { userId: ctx.connection.userId }, id, connId, args.patch),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "delete_connection",
      description: "Delete one or more connections by id.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          connectionIds: { type: "array", items: { type: "string" } },
        },
        required: ["whiteboardId", "connectionIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const ids = stringArrayArg(args, "connectionIds");
        if (!id || !ids) throw new Error("whiteboardId and connectionIds are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.deleteConnections(ctx.prisma, { userId: ctx.connection.userId }, id, ids),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    // ─── Layout ────────────────────────────────────────────────

    {
      name: "auto_layout",
      description:
        "Reposition shapes using a graph-layout algorithm (hierarchical, tree, force, grid). Optional shapeIds restrict to a subset.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeIds: { type: "array", items: { type: "string" } },
          algorithm: { type: "string", enum: ["hierarchical", "tree", "force", "grid"] },
          options: {
            type: "object",
            properties: {
              direction: { type: "string", enum: ["TOP_DOWN", "LEFT_RIGHT", "RIGHT_LEFT", "BOTTOM_UP"] },
              spacing: { type: "number" },
            },
            additionalProperties: false,
          },
        },
        required: ["whiteboardId", "algorithm"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const algorithm = stringArg(args, "algorithm") as AutoLayoutInput["algorithm"] | undefined;
        if (!id || !algorithm) throw new Error("whiteboardId and algorithm are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const input: AutoLayoutInput = {
          algorithm,
          shapeIds: stringArrayArg(args, "shapeIds"),
          options: args.options as AutoLayoutInput["options"],
        };
        const result = unwrap(await sceneService.autoLayout(ctx.prisma, { userId: ctx.connection.userId }, id, input));
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "align_shapes",
      description: "Align ≥2 shapes on the chosen axis (left, center, right, top, middle, bottom).",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeIds: { type: "array", items: { type: "string" } },
          alignment: { type: "string", enum: ["left", "center", "right", "top", "middle", "bottom"] },
        },
        required: ["whiteboardId", "shapeIds", "alignment"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const ids = stringArrayArg(args, "shapeIds");
        const alignment = stringArg(args, "alignment");
        if (!id || !ids || !alignment) throw new Error("whiteboardId, shapeIds, and alignment are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.alignShapes(
            ctx.prisma,
            { userId: ctx.connection.userId },
            id,
            ids,
            alignment as Parameters<typeof sceneService.alignShapes>[4],
          ),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "distribute_shapes",
      description: "Evenly distribute ≥3 shapes along the chosen axis (horizontal or vertical).",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeIds: { type: "array", items: { type: "string" } },
          axis: { type: "string", enum: ["horizontal", "vertical"] },
        },
        required: ["whiteboardId", "shapeIds", "axis"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const ids = stringArrayArg(args, "shapeIds");
        const axis = stringArg(args, "axis");
        if (!id || !ids || !axis) throw new Error("whiteboardId, shapeIds, and axis are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.distributeShapes(
            ctx.prisma,
            { userId: ctx.connection.userId },
            id,
            ids,
            axis as Parameters<typeof sceneService.distributeShapes>[4],
          ),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "set_z_order",
      description: "Adjust z-order of shapes: bring_forward, send_backward, to_front, to_back.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeIds: { type: "array", items: { type: "string" } },
          operation: { type: "string", enum: ["bring_forward", "send_backward", "to_front", "to_back"] },
        },
        required: ["whiteboardId", "shapeIds", "operation"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const ids = stringArrayArg(args, "shapeIds");
        const op = stringArg(args, "operation");
        if (!id || !ids || !op) throw new Error("whiteboardId, shapeIds, and operation are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.setZOrder(
            ctx.prisma,
            { userId: ctx.connection.userId },
            id,
            ids,
            op as Parameters<typeof sceneService.setZOrder>[4],
          ),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    // ─── Grouping ──────────────────────────────────────────────

    {
      name: "group_shapes",
      description: "Group shapes together. Optional parentGroupId for nested groups.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          shapeIds: { type: "array", items: { type: "string" } },
          parentGroupId: { type: ["string", "null"] },
        },
        required: ["whiteboardId", "shapeIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const ids = stringArrayArg(args, "shapeIds");
        if (!id || !ids) throw new Error("whiteboardId and shapeIds are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.addGroup(
            ctx.prisma,
            { userId: ctx.connection.userId },
            id,
            ids,
            stringArg(args, "parentGroupId") ?? null,
          ),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    {
      name: "ungroup_shapes",
      description: "Dissolve a group. Member shapes drop the group id from their groupIds. Nested groups are not auto-dissolved.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, groupId: { type: "string" } },
        required: ["whiteboardId", "groupId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const groupId = stringArg(args, "groupId");
        if (!id || !groupId) throw new Error("whiteboardId and groupId are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.deleteGroup(ctx.prisma, { userId: ctx.connection.userId }, id, groupId),
        );
        emitSceneFromTool(ctx, id, result.delta);
        return result;
      },
    },

    // ─── Bulk replace ──────────────────────────────────────────

    {
      name: "replace_whiteboard_scene",
      description:
        "Atomically replace the entire whiteboard scene with the provided structured object. Use sparingly — granular tools are preferred.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" }, scene: { type: "object" } },
        required: ["whiteboardId", "scene"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(
          await sceneService.replaceWhiteboardScene(ctx.prisma, { userId: ctx.connection.userId }, id, args.scene),
        );
        emitSceneFromTool(ctx, id, result.delta);
        const { delta } = result;
        return delta.kind === "scene_replaced" && delta.scene ? { ...result, delta: { ...delta, scene: withImageNotes(delta.scene) } } : result;
      },
    },

    // ─── drawio (mxGraph) parallel renderer ────────────────────

    {
      name: "get_drawio_xml",
      description:
        "Read the drawio (mxGraph) XML for a whiteboard. Returns the full XML, per-page metadata, and an isEmpty flag. drawio is an alternative renderer that coexists with the Excalidraw structured shape model on the same whiteboard.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(await drawioService.getDrawioXml(ctx.prisma, { userId: ctx.connection.userId }, id));
      },
    },

    {
      name: "list_drawio_pages",
      description: "List the pages (`<diagram>` elements) inside a whiteboard's drawio XML.",
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        return unwrap(await drawioService.listDrawioPages(ctx.prisma, { userId: ctx.connection.userId }, id));
      },
    },

    {
      name: "set_drawio_xml",
      description:
        "Replace the entire drawio (mxGraph) XML for a whiteboard. Validates that the XML starts with <mxfile> or <mxGraphModel>, and that the resulting scene fits in the 5MB cap. Does not affect the Excalidraw structured shape model on the same whiteboard.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          xml: { type: "string", description: "Full mxfile or mxGraphModel XML" },
        },
        required: ["whiteboardId", "xml"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const xml = stringArg(args, "xml");
        if (!id || !xml) throw new Error("whiteboardId and xml are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(await drawioService.setDrawioXml(ctx.prisma, { userId: ctx.connection.userId }, id, xml));
        emitSceneFromTool(ctx, id, { kind: "scene_replaced" });
        return result;
      },
    },

    {
      name: "append_drawio_page",
      description:
        "Append a new page (`<diagram>` element) to a whiteboard's drawio XML. The optional `content` is the inner mxGraphModel; defaults to an empty page.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          whiteboardId: { type: "string" },
          name: { type: "string", description: "Page name (visible tab label, 1–80 chars)" },
          content: { type: "string", description: "Optional mxGraphModel XML to seed the new page" },
        },
        required: ["whiteboardId", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        const name = stringArg(args, "name");
        if (!id || !name) throw new Error("whiteboardId and name are required");
        await assertWhiteboardInWorkspace(ctx, id);
        const content = stringArg(args, "content");
        const result = unwrap(
          await drawioService.appendDrawioPage(
            ctx.prisma,
            { userId: ctx.connection.userId },
            id,
            { name, ...(content !== undefined ? { content } : {}) },
          ),
        );
        emitSceneFromTool(ctx, id, { kind: "scene_replaced" });
        return result;
      },
    },

    {
      name: "clear_drawio_xml",
      description: "Reset a whiteboard's drawio XML to an empty single-page mxfile. Excalidraw shapes/connections are untouched.",
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: { whiteboardId: { type: "string" } },
        required: ["whiteboardId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "whiteboardId");
        if (!id) throw new Error("whiteboardId is required");
        await assertWhiteboardInWorkspace(ctx, id);
        const result = unwrap(await drawioService.clearDrawioXml(ctx.prisma, { userId: ctx.connection.userId }, id));
        emitSceneFromTool(ctx, id, { kind: "scene_replaced" });
        return result;
      },
    },
  ];
}
