import type { FastifyRequest, FastifyReply } from "fastify";
import type { MemberRole } from "@prisma/client";
import type { MinRole } from "./workspace-guard.js";
import { error } from "./response.js";
import { tableOpens } from "../services/base/table-access.js";
import { spaceWriteRefusal } from "../services/space/space-permissions.service.js";
import type { SpaceWrite } from "../services/space/space-permissions.service.js";

const ROLE_RANK: Record<MemberRole, number> = { GUEST: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

/**
 * Workspace-membership guard for routes addressed by a record or table id.
 *
 * The base-record routes authenticated the caller and then acted on whatever
 * id was in the URL. The service layer could not compensate: getRecord,
 * listRecords, patchRecord, deleteRecord, restoreRecord and listInverseLinks
 * take no userId, so they have nothing to check against. Any signed-in user
 * could therefore read, edit or delete any record in any workspace if they
 * knew its id — and base records back both data tables and spaces.
 *
 * The fix belongs here rather than in the services: those functions are also
 * called internally (MCP tools, bulk operations, the space entry routes) where
 * the caller has already been scoped, and threading a userId through all of
 * them would change six signatures and every internal call site.
 *
 * Membership — not a capability — is the right baseline: there is no
 * data-table capability in the role model. A guest is the exception, see
 * services/base/table-access.ts.
 */

type IdSource =
  | "recordId"      // :recordId path param
  | "tableId"       // :tableId path param
  | "querySourceId" // ?sourceId= — GET /base-records addresses the table by query
  | "bodyTableId";  // { sourceId } (custom-table id) in the body — the bulk endpoint

/** `tableId` is null for a system table, which is never written here. */
type Target = { workspaceId: string; tableId: string | null };

async function targetOf(
  request: FastifyRequest,
  source: IdSource,
): Promise<Target | null> {
  const params = request.params as Record<string, string> | undefined;
  const query = request.query as Record<string, string> | undefined;
  const body = request.body as Record<string, unknown> | undefined;

  const id =
    source === "querySourceId"
      ? query?.["sourceId"]
      : source === "bodyTableId"
        ? // The bulk endpoint (POST /base-records/bulk) carries the custom-table
          // id as `sourceId` (its BulkSchema + the web CSV importer). Accept the
          // legacy `tableId` spelling as a fallback so a hand-built caller using
          // either field still resolves.
          typeof body?.["sourceId"] === "string"
          ? (body["sourceId"] as string)
          : typeof body?.["tableId"] === "string"
            ? (body["tableId"] as string)
            : undefined
        : params?.[source];
  if (!id) return null;

  const prisma = request.server.prisma;

  // A system-table read is addressed by a key, not a BaseTable id, and carries
  // its own workspaceId — let those through to the handler's own validation
  // rather than failing to resolve and 404-ing a legitimate request.
  if (source === "querySourceId" && query?.["sourceKind"] === "system") {
    const workspaceId = query?.["workspaceId"];
    return workspaceId ? { workspaceId, tableId: null } : null;
  }

  if (source === "tableId" || source === "querySourceId" || source === "bodyTableId") {
    const table = await prisma.baseTable.findUnique({
      where: { id },
      select: { workspaceId: true },
    });
    return table ? { workspaceId: table.workspaceId, tableId: id } : null;
  }

  const record = await prisma.baseRecord.findUnique({
    where: { id },
    select: { tableId: true, table: { select: { workspaceId: true } } },
  });
  return record ? { workspaceId: record.table.workspaceId, tableId: record.tableId } : null;
}

/** What the writes of one bulk call are, per kind. An unreadable body is left to the handler's own validation. */
function bulkWrites(body: unknown): SpaceWrite[] {
  const operations = (body as { operations?: unknown } | undefined)?.operations;
  if (!Array.isArray(operations)) return [];
  const ids = (op: "update" | "delete"): string[] =>
    (operations as Array<{ op?: unknown; id?: unknown }>).flatMap((item) =>
      item?.op === op && typeof item.id === "string" ? [item.id] : [],
    );
  return [
    { kind: "contribute" },
    { kind: "edit", entryIds: ids("update") },
    { kind: "delete", entryIds: ids("delete") },
  ];
}

type Options = {
  minRole?: MinRole;
  /**
   * What the route writes. A table that belongs to a space follows the roles of
   * that space as well: the entry of a space can be reached as a plain record,
   * and the answer must not depend on the address it was reached by.
   */
  write?: "contribute" | "edit" | "delete" | "bulk";
};

export function requireRecordAccess(source: IdSource, options?: Options) {
  return async function (request: FastifyRequest, reply: FastifyReply) {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const target = await targetOf(request, source);
    if (!target) {
      // The row does not exist. Deliberately 404 rather than 403 so this guard
      // does not become an existence oracle for ids in other workspaces.
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }

    const member = await request.server.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: target.workspaceId, userId: request.user.id } },
      select: {
        isActive: true,
        role: true,
        workspace: { select: { deletedAt: true } },
        user: { select: { deletedAt: true } },
      },
    });

    // isActive matters: archived users and people an admin deactivated keep
    // their membership row, so a bare existence check would still let them in.
    // A soft-deleted workspace or user hides everything in it the same way.
    if (
      !member ||
      !member.isActive ||
      member.workspace.deletedAt !== null ||
      member.user.deletedAt !== null
    ) {
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }

    // Data tables are closed to guests, those of a space are not: services/base/table-access.ts decides.
    if (member.role === "GUEST" && target.tableId !== null && !(await tableOpens(request.server.prisma, request.user.id, target.tableId))) {
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }

    // Spec 078 T223 (owner decision 2026-12-13): guests may not write data-table records.
    if (options?.minRole && ROLE_RANK[member.role] < ROLE_RANK[options.minRole]) {
      return reply.status(403).send(error("FORBIDDEN", "You do not have permission to do this"));
    }

    const recordId = (request.params as Record<string, string | undefined> | undefined)?.["recordId"];
    const kind = options?.write;
    const writes: SpaceWrite[] =
      kind === undefined ? []
      : kind === "bulk" ? bulkWrites(request.body)
      : kind === "contribute" ? [{ kind }]
      : [{ kind, entryIds: recordId ? [recordId] : [] }];
    if (target.tableId !== null) {
      for (const write of writes) {
        const refusal = await spaceWriteRefusal(request.server.prisma, target.tableId, request.user.id, write);
        if (refusal) return reply.status(403).send(error("FORBIDDEN", refusal));
      }
    }

    return undefined;
  };
}
