import { AsyncLocalStorage } from "node:async_hooks";
import type { SnapshotSource } from "@prisma/client";

/**
 * Who is writing, for the version a live write forces before it replaces,
 * moves or deletes blocks (fix round 1, m4). The assistant's tool calls run
 * inside `withWriteSource("MCP", ...)` (mcp-server.ts), so the version names
 * the same source the snapshot service records for them; everything else is a
 * person: "USER".
 */
const writeSource = new AsyncLocalStorage<SnapshotSource>();

export function withWriteSource<T>(source: SnapshotSource, fn: () => Promise<T>): Promise<T> {
  return writeSource.run(source, fn);
}

export function currentWriteSource(): SnapshotSource {
  return writeSource.getStore() ?? "USER";
}
