/**
 * Build the Tiptap document the task comment API expects when the text includes
 * `@` mentions picked from the workspace member list.
 */
type InlineNode =
  | { type: "text"; text: string }
  | { type: "mention"; attrs: { kind: "user"; id: string; label: string } };

export function buildTaskCommentBody(
  text: string,
  picked: Record<string, string>,
): string | { type: "doc"; content: Array<{ type: "paragraph"; content: InlineNode[] }> } {
  const trimmed = text.trim();
  if (Object.keys(picked).length === 0) return trimmed;

  const nodes: InlineNode[] = [];
  const labels = Object.keys(picked).sort((a, b) => b.length - a.length);
  let last = 0;
  let index = 0;
  while (index < trimmed.length) {
    const at = trimmed.indexOf("@", index);
    if (at === -1) break;
    const before = trimmed.slice(last, at);
    if (before) nodes.push({ type: "text", text: before });
    const afterAt = trimmed.slice(at + 1);
    let matched: { label: string; userId: string; len: number } | null = null;
    for (const key of labels) {
      const display = trimmed.slice(at + 1, at + 1 + key.length);
      if (display.toLowerCase() !== key) continue;
      const next = trimmed[at + 1 + key.length];
      if (next !== undefined && /[A-Za-z0-9_]/.test(next)) continue;
      matched = { label: display, userId: picked[key]!, len: key.length };
      break;
    }
    if (matched) {
      nodes.push({
        type: "mention",
        attrs: { kind: "user", id: matched.userId, label: matched.label },
      });
      last = at + 1 + matched.len;
      index = last;
    } else {
      nodes.push({ type: "text", text: "@" });
      last = at + 1;
      index = last;
    }
  }
  const tail = trimmed.slice(last);
  if (tail) nodes.push({ type: "text", text: tail });
  if (nodes.length === 0) return trimmed;
  return { type: "doc", content: [{ type: "paragraph", content: nodes }] };
}

/**
 * What the plain box needs to edit a stored comment. Null for one it cannot show
 * whole (bold words, lists: an assistant can write those), as saving would remove them.
 */
export function taskCommentEditState(body: unknown): { text: string; picked: Record<string, string> } | null {
  if (typeof body === "string") return { text: body, picked: {} };
  const paragraphs = (body as { type?: unknown; content?: unknown } | null)?.content;
  if (!Array.isArray(paragraphs)) return null;
  const picked: Record<string, string> = {};
  const lines: string[] = [];
  for (const paragraph of paragraphs as Array<{ type?: unknown; content?: unknown }>) {
    if (paragraph?.type !== "paragraph") return null;
    let line = "";
    for (const node of (paragraph.content ?? []) as Array<{ type?: unknown; text?: unknown; marks?: unknown[]; attrs?: Record<string, unknown> }>) {
      if (node.type === "text" && typeof node.text === "string" && !node.marks?.length) line += node.text;
      else if (node.type === "hardBreak") line += "\n";
      else if (node.type === "mention" && typeof node.attrs?.["id"] === "string" && typeof node.attrs["label"] === "string") {
        picked[node.attrs["label"].toLowerCase()] = node.attrs["id"];
        line += `@${node.attrs["label"]}`;
      } else return null;
    }
    lines.push(line);
  }
  return { text: lines.join("\n"), picked };
}
