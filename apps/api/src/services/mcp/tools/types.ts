/**
 * Shared types for MCP tool modules.
 *
 * Every tool file exports a `getXxxTools(ctx): ToolDefinition[]` function.
 * `mcp-server.ts` aggregates them into one catalog and registers the pipeline
 * (scope guard → service call → audit) on each.
 */
import type { PrismaClient } from "@prisma/client";
import type { SocketService, WorkspaceEvent } from "../../../lib/socket-service.js";
import type { ResolvedConnection } from "../../oauth.service.js";

export type ToolContext = {
  prisma: PrismaClient;
  connection: ResolvedConnection;
  /**
   * Socket handle for broadcasting a write to anyone with the page open.
   *
   * MCP tools call services directly, so they bypass the route handlers where
   * most of this product's emission is written — meaning an agent's change was
   * correct and persisted but invisible until the viewer refreshed. Tools that
   * mutate should emit through `emitFromTool` below.
   *
   * Optional, and null-safe, because the MCP host is also constructed in
   * contexts without a live socket (tests, and any headless path). A missing
   * socket must degrade to "no broadcast", never to a failed write.
   */
  socketService?: SocketService | null;
  /**
   * False when this call's result will be serialized as JSON (inside
   * `batch`/`query`) and so cannot carry image content blocks. Absent means
   * "yes" — a direct call. Tools that read bytes only to return them as images
   * should check this first.
   */
  canReturnImages?: boolean;
  /** Whether the running tool reads or changes, by its scope. The shared checks in tenancy.ts refuse guests a change. */
  purpose?: "read" | "change";
};

/**
 * Emit a workspace-scoped event from a tool, if a socket is available.
 *
 * Deliberately tolerant: emission is an improvement to someone else's view,
 * never a precondition of the caller's write succeeding.
 */
export function emitFromTool(
  ctx: ToolContext,
  event: WorkspaceEvent,
  payload: Record<string, unknown> & { workspaceId?: string },
): void {
  const ws = payload.workspaceId ?? ctx.connection.workspaceId;
  if (!ctx.socketService || !ws) return;
  try {
    ctx.socketService.emitToWorkspace(ws, event, payload);
  } catch {
    // A broken socket must not fail a write that already committed.
  }
}

/**
 * Emit a scene delta from an Excalidraw scene/shape tool, if a socket is
 * available. Broadcasts to the *board room* (not the workspace room), which
 * is where the whiteboard editor's live-apply subscription listens.
 *
 * `actorId` is the caller's internal user id. There is no browser socket to
 * exclude on the MCP path (unlike a REST mutation, which carries the
 * originating `X-Socket-Id`), so every open browser — including one open by
 * the same user — applies the change. That is the desired behavior: an
 * agent's edit should appear live everywhere. The reducer on the client side
 * is idempotent, so a duplicate apply is harmless.
 *
 * Deliberately tolerant, mirroring `emitFromTool` above: emission is an
 * improvement to someone else's view, never a precondition of the caller's
 * write succeeding.
 */
export function emitSceneFromTool(ctx: ToolContext, whiteboardId: string, delta: unknown): void {
  if (!ctx.socketService) return;
  try {
    ctx.socketService.emitToWhiteboard(whiteboardId, "whiteboard:scene_changed", {
      whiteboardId,
      actorId: ctx.connection.userId,
      delta,
    });
    // Feature 068 US4 — a full-scene replacement (the drawio MCP write path:
    // set_drawio_xml / clear_drawio_xml / append_drawio_page) rewrites the
    // whole XML rather than emitting a mergeable delta, so drawio co-edit
    // clients can't patch it into their live canvas. Signal them to
    // reset-to-truth (reload the canonical XML) so an assistant's edit appears
    // live. Harmless for Excalidraw boards — their clients don't listen for
    // `whiteboard:drawio_resync` and apply the mergeable delta directly.
    if (delta && typeof delta === "object" && (delta as { kind?: unknown }).kind === "scene_replaced") {
      ctx.socketService.emitToWhiteboard(whiteboardId, "whiteboard:drawio_resync", {
        whiteboardId,
        reason: "mcp_edit",
      });
    }
  } catch {
    // A broken socket must never fail a write that already committed.
  }
}

/**
 * Images a tool wants delivered to the model as real MCP `image` content
 * blocks (so it can *see* a picture) rather than as a link it cannot open.
 *
 * Carried on the tool's return value under a Symbol key, deliberately:
 *  - the CallTool handler can find them (`takeImages`) and emit them after the
 *    JSON text block, and
 *  - everything else — `batch`/`query` result rows, JSON.stringify, the audit
 *    log — never sees them, because JSON ignores symbol-keyed properties. A
 *    multi-megabyte base64 string cannot leak into a text payload by accident;
 *    images only ride a direct tool call.
 */
export const MCP_IMAGES: unique symbol = Symbol("mcp.images");

export type McpImage = { data: string; mimeType: string };

/** Attach images to a tool result (no-op for an empty list). Returns `data`. */
export function withImages<T extends object>(data: T, images: McpImage[]): T {
  if (images.length > 0) {
    Object.defineProperty(data, MCP_IMAGES, { value: images, enumerable: false });
  }
  return data;
}

/** The images a tool attached via `withImages`, or [] for any other value. */
export function takeImages(data: unknown): McpImage[] {
  if (!data || typeof data !== "object") return [];
  const v = (data as { [MCP_IMAGES]?: unknown })[MCP_IMAGES];
  return Array.isArray(v) ? (v as McpImage[]) : [];
}

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Required scope; null means "any scope" (context tools). */
  requiredScope:
    | "tasks.read"
    | "tasks.write"
    | "projects.read"
    | "projects.write"
    | "routines.read"
    | "routines.write"
    | "datapoints.read"
    | "datapoints.write"
    | "base.read"
    | "base.write"
    | "reports.read"
    | "reports.write"
    | "gtd.read"
    | "gtd.write"
    | "space.read"
    | "space.write"
    | "pages.read"
    | "pages.write"
    | "forms.read"
    | "forms.write"
    | "calendar.read"
    | "calendar.write"
    | "apps.read"
    | "apps.write"
    | "teams.read"
    | "teams.write"
    | "diagrams.read"
    | "diagrams.write"
    | "audit.read"
    | null;
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
};

export function stringArg(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function numberArg(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v !== "" && !Number.isNaN(Number(v))) return Number(v);
  return undefined;
}

export function boolArg(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

export function stringArrayArg(obj: Record<string, unknown>, key: string): string[] | undefined {
  const v = obj[key];
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.length > 0);
  return out.length > 0 ? out : undefined;
}

/**
 * Resolve the caller's workspace role for services that take a `CallerCtx`
 * with `{ userId, role: MemberRole }`. Throws when the connection's user is
 * no longer a member (which shouldn't happen, but safer than crashing).
 */
export async function resolveCallerRole(ctx: ToolContext): Promise<{
  userId: string;
  role: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
}> {
  const member = await ctx.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId: ctx.connection.workspaceId,
        userId: ctx.connection.userId,
      },
    },
    select: { role: true, isActive: true, workspace: { select: { deletedAt: true } } },
  });
  if (!member || !member.isActive || member.workspace.deletedAt !== null) {
    throw new Error("Caller is not an active member of the connected workspace");
  }
  return { userId: ctx.connection.userId, role: member.role };
}
