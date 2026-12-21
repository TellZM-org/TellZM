/**
 * Shared parsing for task comment bodies (Tiptap JSON or plain string).
 */

export function mentionedUserIdsOf(body: unknown): string[] {
  const ids = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (record["type"] === "mention") {
      const attrs = record["attrs"];
      if (typeof attrs === "object" && attrs !== null) {
        const mention = attrs as Record<string, unknown>;
        const kind = mention["kind"];
        const id = mention["id"];
        if ((kind === undefined || kind === "user") && typeof id === "string" && id.length > 0) ids.add(id);
      }
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(body);
  return [...ids];
}

export function commentExcerptOf(body: unknown, maxLen = 200): string {
  if (typeof body === "string") {
    const plain = body.replace(/\s+/g, " ").trim();
    return plain.length <= maxLen ? plain : `${plain.slice(0, maxLen)}…`;
  }
  const visit = (node: unknown): string => {
    if (node === null || node === undefined) return "";
    if (typeof node === "string") return node;
    if (typeof node !== "object") return "";
    const record = node as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") return record["text"];
    if (record["type"] === "mention") {
      const attrs = record["attrs"];
      if (attrs && typeof attrs === "object") {
        const label = (attrs as Record<string, unknown>)["label"];
        if (typeof label === "string" && label.length > 0) return `@${label}`;
      }
      return "@mention";
    }
    if (Array.isArray(record["content"])) {
      return (record["content"] as unknown[]).map(visit).join("");
    }
    let out = "";
    for (const value of Object.values(record)) out += visit(value);
    return out;
  };
  const plain = visit(body).replace(/\s+/g, " ").trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen)}…`;
}