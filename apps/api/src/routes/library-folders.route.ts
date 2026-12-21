/**
 * Library folder routes for the diagram + whiteboard libraries.
 * Folders nest via `parentId`, and grants on a folder are inherited by every
 * descendant (sub-folder + items). Items move into a folder via PATCH on
 * the whiteboard's parentDiagramFolderId / parentWhiteboardFolderId.
 */
import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as folderService from "../services/library/library-folder.service.js";
import {
  resolveLibraryFolder,
  type FolderKind,
} from "../lib/folder-permissions.js";

function isKind(s: string): s is FolderKind {
  return s === "diagram" || s === "whiteboard";
}

function httpFor(code: string): number {
  switch (code) {
    case "UNAUTHORIZED": return 401;
    case "FORBIDDEN":    return 403;
    case "NOT_FOUND":    return 404;
    case "VALIDATION":   return 400;
    default:             return 500;
  }
}

export default async function libraryFoldersRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // A folder resolves to its workspace via `resolveLibraryFolder`
  // (folder-permissions.ts — the :kind axis is invisible to a
  // WorkspaceResolver, so both folder models are probed there); the
  // workspace-scoped routes fall back to the `:workspaceId` identity. Rights
  // are §2a "library folders": reads/listing stay on the active-member floor
  // (a folder shared "with the workspace" is the folder's own permission and
  // opens to active members of that workspace only — enforced inside
  // getFolderAccess), writes are member-other-than-guest. The body `parentId`
  // on create/move is a destination id the guard cannot see — the folder
  // service refuses a parent of another workspace with its existing 400.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { folderId: resolveLibraryFolder },
      rights: {
        "POST /workspaces/:workspaceId/library/:kind/folders": { minRole: "MEMBER" },
        "PATCH /library/:kind/folders/:folderId": { minRole: "MEMBER" },
        "DELETE /library/:kind/folders/:folderId": { minRole: "MEMBER" },
        "PUT /library/:kind/folders/:folderId/permissions": { minRole: "MEMBER" },
        "DELETE /library/:kind/folders/:folderId/permissions/:permissionId": { minRole: "MEMBER" },
      },
    }),
  );

  // ─── Folder CRUD ─────────────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string; kind: string } }>(
    "/workspaces/:workspaceId/library/:kind/folders",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
      const r = await folderService.listFolders(
        fastify.prisma,
        { userId: request.user.id },
        request.params.kind,
        request.params.workspaceId,
      );
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success(r.data));
    },
  );

  fastify.post<{
    Params: { workspaceId: string; kind: string };
    Body: { name: string; parentId?: string | null };
  }>("/workspaces/:workspaceId/library/:kind/folders", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
    const r = await folderService.createFolder(
      fastify.prisma,
      { userId: request.user.id },
      request.params.kind,
      request.params.workspaceId,
      { name: request.body.name, parentId: request.body.parentId ?? null },
    );
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.status(201).send(success(r.data));
  });

  fastify.patch<{
    Params: { kind: string; folderId: string };
    Body: { name?: string; parentId?: string | null };
  }>("/library/:kind/folders/:folderId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
    const r = await folderService.updateFolder(
      fastify.prisma,
      { userId: request.user.id },
      request.params.kind,
      request.params.folderId,
      request.body,
    );
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.delete<{ Params: { kind: string; folderId: string } }>(
    "/library/:kind/folders/:folderId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
      const r = await folderService.deleteFolder(
        fastify.prisma,
        { userId: request.user.id },
        request.params.kind,
        request.params.folderId,
      );
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.status(204).send();
    },
  );

  // ─── Folder permissions (shared by all descendants) ──────────────

  fastify.get<{ Params: { kind: string; folderId: string } }>(
    "/library/:kind/folders/:folderId/permissions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
      const r = await folderService.listFolderPermissions(
        fastify.prisma,
        { userId: request.user.id },
        request.params.kind,
        request.params.folderId,
      );
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success(r.data));
    },
  );

  fastify.put<{
    Params: { kind: string; folderId: string };
    Body: { subjectType: string; subjectId: string; level: string };
  }>("/library/:kind/folders/:folderId/permissions", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
    const r = await folderService.grantFolderPermission(
      fastify.prisma,
      { userId: request.user.id },
      request.params.kind,
      request.params.folderId,
      request.body,
    );
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.delete<{ Params: { kind: string; folderId: string; permissionId: string } }>(
    "/library/:kind/folders/:folderId/permissions/:permissionId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!isKind(request.params.kind)) return reply.status(400).send(error("VALIDATION", "kind must be diagram or whiteboard"));
      const r = await folderService.revokeFolderPermission(
        fastify.prisma,
        { userId: request.user.id },
        request.params.kind,
        request.params.folderId,
        request.params.permissionId,
      );
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.status(204).send();
    },
  );
}
