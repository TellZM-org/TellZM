/**
 * 064 — MCP tools for the whiteboard and diagram library folders.
 *
 * The product is folder-organised; MCP was folder-blind. Every handler
 * delegates to `library-folder.service`, which already implements the
 * visibility rule: workspace OWNER/ADMIN see everything, otherwise the visible
 * set is folders you own plus every folder named in a grant matching you, your
 * teams, or the workspace — plus all their descendants. Re-deriving that here
 * is how the two would drift, and a drift that loosens the MCP side is a
 * disclosure rather than a bug.
 *
 * A note on sockets. `ToolContext` carries only `prisma` and `connection`, so
 * a tool cannot emit directly. What it inherits depends on where emission was
 * written:
 *
 *   - Emission in the SERVICE (apps, calendar, entity-snapshot) → MCP tools
 *     calling those DO broadcast.
 *   - Emission in the ROUTE (most entities, ~20 route files) → the MCP path
 *     bypasses it.
 *
 * Here specifically: folder create/rename/delete emit nothing on the REST path
 * either, so nothing is skipped. A board MOVE does emit `whiteboard:updated`
 * from its route, and the MCP equivalent does not.
 *
 * This is pre-existing and product-wide, not a property of these tools — see
 * the tracking entry. Fixing it belongs at the host or by moving emission into
 * the services, not inside a folder feature.
 */
import * as folderService from "../../library/library-folder.service.js";
import type { ToolDefinition, ToolContext } from "./types.js";
import { stringArg } from "./types.js";
import { assertWhiteboardFolderInWorkspace } from "./tenancy.js";
import type { FolderKind } from "../../../lib/folder-permissions.js";

function ctxFor(c: ToolContext): { userId: string; workspaceId: string } {
  return { userId: c.connection.userId, workspaceId: c.connection.workspaceId };
}

function unwrap<T>(r: { ok: true; data: T } | { ok: false; error: { code: string; message: string } }): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}

/**
 * The single most likely caller mistake is treating the two libraries as one
 * tree, so `kind` is required everywhere and every description says why.
 */
function kindArg(args: Record<string, unknown>): FolderKind {
  const k = stringArg(args, "kind");
  if (k !== "whiteboard" && k !== "diagram") {
    throw new Error(
      'VALIDATION_ERROR: kind must be "whiteboard" or "diagram" — these are two separate folder hierarchies',
    );
  }
  return k;
}

const KINDS_NOTE =
  "Whiteboard folders and diagram folders are SEPARATE hierarchies — a whiteboard cannot live in a diagram folder or vice versa. `kind` selects which library.";

export function getDiagramFolderTools(): ToolDefinition[] {
  return [
    {
      name: "list_diagram_folders",
      description: `List the folders of a workspace's whiteboard or diagram library. Returns a flat list; use each folder's parentId to reconstruct nesting. Only folders you can see are returned. ${KINDS_NOTE}`,
      requiredScope: "diagrams.read",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["whiteboard", "diagram"] },
        },
        required: ["kind"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const kind = kindArg(args);
        return unwrap(
          await folderService.listFolders(ctx.prisma, ctxFor(ctx), kind, ctx.connection.workspaceId),
        );
      },
    },

    {
      name: "create_diagram_folder",
      description: `Create a folder in the whiteboard or diagram library. Pass parentId to nest it, or omit for a top-level folder. ${KINDS_NOTE}`,
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["whiteboard", "diagram"] },
          name: { type: "string" },
          parentId: { type: "string", description: "Parent folder id; omit for top level." },
        },
        required: ["kind", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const kind = kindArg(args);
        const name = stringArg(args, "name");
        if (!name) throw new Error("VALIDATION_ERROR: name is required");
        const parentId = stringArg(args, "parentId") ?? null;
        return unwrap(
          await folderService.createFolder(ctx.prisma, ctxFor(ctx), kind, ctx.connection.workspaceId, {
            name,
            parentId,
          }),
        );
      },
    },

    {
      name: "rename_diagram_folder",
      description: `Rename a folder in the whiteboard or diagram library. ${KINDS_NOTE}`,
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["whiteboard", "diagram"] },
          folderId: { type: "string" },
          name: { type: "string" },
        },
        required: ["kind", "folderId", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const kind = kindArg(args);
        const folderId = stringArg(args, "folderId");
        const name = stringArg(args, "name");
        if (!folderId) throw new Error("VALIDATION_ERROR: folderId is required");
        if (!name) throw new Error("VALIDATION_ERROR: name is required");
        await assertWhiteboardFolderInWorkspace(ctx, kind, folderId);
        return unwrap(
          await folderService.updateFolder(ctx.prisma, ctxFor(ctx), kind, folderId, { name }),
        );
      },
    },

    {
      name: "delete_diagram_folder",
      description:
        "Delete a folder from the whiteboard or diagram library. Behaves exactly as deleting the folder in the app does — this tool does not define its own rule for what happens to the boards inside, so check the app's behaviour if that matters. " +
        KINDS_NOTE,
      requiredScope: "diagrams.write",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["whiteboard", "diagram"] },
          folderId: { type: "string" },
        },
        required: ["kind", "folderId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const kind = kindArg(args);
        const folderId = stringArg(args, "folderId");
        if (!folderId) throw new Error("VALIDATION_ERROR: folderId is required");
        await assertWhiteboardFolderInWorkspace(ctx, kind, folderId);
        return unwrap(await folderService.deleteFolder(ctx.prisma, ctxFor(ctx), kind, folderId));
      },
    },
  ];
}
