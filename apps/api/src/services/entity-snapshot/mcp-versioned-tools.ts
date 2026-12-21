/**
 * MCP auto-snapshot wrapper.
 *
 * Every successful MCP tool call that mutates a versioned entity should fire a
 * forced snapshot of the post-mutation state. We can't hook into each tool
 * handler individually — there are 30+ block / shape / scene tools, and each
 * lives in its own module — so we centralize the policy here: a registry of
 * (toolName → entityType + arg extractor), invoked once from the MCP
 * dispatcher's success branch.
 *
 * Pattern:
 *   - `VERSIONED_MCP_TOOLS` maps every mutating tool name to the EntityKind it
 *     touches and how to pluck the entityId out of its `args` object.
 *   - `maybeSnapshotAfterMcpTool` is the dispatcher hook. Unknown tools and
 *     tools whose args lack an entityId are no-ops. Failures are caught and
 *     logged so a snapshot bug never breaks the underlying tool response.
 *   - Snapshots are written with `force: true` so they hit disk before the
 *     MCP invocation log row is written (the dispatcher awaits this call
 *     before `recordInvocation`). Source is "MCP" and label is
 *     `mcp:<toolName>`, which lets the retention pruner recognize them as
 *     prunable auto-snapshots (label LIKE 'mcp:%' in pruneOldSnapshots).
 *
 * To add a new entry: identify the tool name + its arg shape, then add a row
 * with the entityType and an extractor. Use `pickStringArg(key)` for the
 * common case where the entityId is a single top-level string arg.
 */
import type { PrismaClient } from "@prisma/client";
import type { EntityKind } from "@axon/shared-types";
import { recordSnapshot } from "./entity-snapshot.service.js";

export type VersionedToolConfig = {
  entityType: EntityKind;
  extractId: (args: Record<string, unknown>) => string | undefined;
};

/**
 * Factory for the common extractor that pulls a single top-level string arg.
 * Equivalent to `(a) => typeof a[key] === "string" ? a[key] : undefined`.
 */
function pickStringArg(key: string): (args: Record<string, unknown>) => string | undefined {
  return (args) => {
    const v = args[key];
    return typeof v === "string" ? v : undefined;
  };
}

const pageId = pickStringArg("pageId");
const whiteboardId = pickStringArg("whiteboardId");

/**
 * Registry of MCP tools that mutate versioned entities. After a successful
 * invocation of any tool in this map, the dispatcher fires a forced
 * recordSnapshot with `source: "MCP"` and `label: "mcp:<toolName>"`.
 *
 * Only tools that actually exist in the MCP catalog are listed — adding an
 * entry for a non-existent tool is harmless (the snapshot would never fire),
 * but adds noise. If a new mutating tool is added, register it here.
 *
 * Tool names verified against (as of 2026-05-25):
 *   - apps/api/src/services/mcp/tools/pages.tools.ts
 *   - apps/api/src/services/mcp/tools/diagrams.tools.ts
 */
export const VERSIONED_MCP_TOOLS: Record<string, VersionedToolConfig> = {
  // ─── PAGES ─────────────────────────────────────────────
  update_page:           { entityType: "PAGE", extractId: pageId },
  append_blocks:         { entityType: "PAGE", extractId: pageId },
  insert_blocks:         { entityType: "PAGE", extractId: pageId },
  update_block:          { entityType: "PAGE", extractId: pageId },
  update_block_by_index: { entityType: "PAGE", extractId: pageId },
  delete_block:          { entityType: "PAGE", extractId: pageId },
  delete_block_by_index: { entityType: "PAGE", extractId: pageId },
  move_block:            { entityType: "PAGE", extractId: pageId },
  reorder_blocks:        { entityType: "PAGE", extractId: pageId },
  swap_blocks:           { entityType: "PAGE", extractId: pageId },
  clone_block:           { entityType: "PAGE", extractId: pageId },

  // ─── DIAGRAMS (drawio) ─────────────────────────────────
  // These tools always operate on Whiteboard rows with kind="diagram"; we tag
  // the snapshot row as DIAGRAM to match the convention used by the in-process
  // drawio.service.ts hook (see T11).
  set_drawio_xml:        { entityType: "DIAGRAM", extractId: whiteboardId },
  append_drawio_page:    { entityType: "DIAGRAM", extractId: whiteboardId },
  clear_drawio_xml:      { entityType: "DIAGRAM", extractId: whiteboardId },

  // ─── WHITEBOARDS (Excalidraw) ──────────────────────────
  replace_whiteboard_scene: { entityType: "WHITEBOARD", extractId: whiteboardId },
  add_shape:                { entityType: "WHITEBOARD", extractId: whiteboardId },
  add_shapes_batch:         { entityType: "WHITEBOARD", extractId: whiteboardId },
  update_shape:             { entityType: "WHITEBOARD", extractId: whiteboardId },
  delete_shape:             { entityType: "WHITEBOARD", extractId: whiteboardId },
  add_connection:           { entityType: "WHITEBOARD", extractId: whiteboardId },
  delete_connection:        { entityType: "WHITEBOARD", extractId: whiteboardId },
  update_connection:        { entityType: "WHITEBOARD", extractId: whiteboardId },
  group_shapes:             { entityType: "WHITEBOARD", extractId: whiteboardId },
  ungroup_shapes:           { entityType: "WHITEBOARD", extractId: whiteboardId },
  align_shapes:             { entityType: "WHITEBOARD", extractId: whiteboardId },
  distribute_shapes:        { entityType: "WHITEBOARD", extractId: whiteboardId },
  set_z_order:              { entityType: "WHITEBOARD", extractId: whiteboardId },
  auto_layout:              { entityType: "WHITEBOARD", extractId: whiteboardId },

  // ─── WORKFLOWS ─────────────────────────────────────────
  // The current MCP catalog doesn't expose workflow mutations directly; when
  // added, append entries here with `entityType: "WORKFLOW"` and the right
  // extractor. The in-process workflow.service.ts hook from T12 already
  // covers REST-driven workflow mutations.
};

/**
 * Called by the MCP dispatcher after a successful tool handler returns.
 * Looks up the tool in the registry; if present, fires a forced snapshot.
 * No-op for unknown / non-mutating tools.
 *
 * Best-effort: errors are caught and logged, never thrown back to the caller.
 * The await is intentional — we want the snapshot row written before the
 * MCP invocation log row so any auditor seeing the invocation log can find
 * the matching snapshot via `(entityType, entityId, createdAt)`.
 */
export async function maybeSnapshotAfterMcpTool(
  prisma: PrismaClient,
  toolName: string,
  args: Record<string, unknown>,
  userId: string,
): Promise<void> {
  const cfg = VERSIONED_MCP_TOOLS[toolName];
  if (!cfg) return;
  const entityId = cfg.extractId(args);
  if (!entityId) return;
  try {
    await recordSnapshot(prisma, {
      entityType: cfg.entityType,
      entityId,
      source: "MCP",
      authorId: userId,
      label: `mcp:${toolName}`,
      force: true,
    });
  } catch (err) {
    console.error("[entity-snapshot] mcp auto-snapshot failed", {
      toolName,
      entityId,
      err,
    });
  }
}
