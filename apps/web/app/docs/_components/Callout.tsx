import { Info, AlertTriangle, AlertOctagon, CheckCircle2, Lightbulb } from "lucide-react";

type CalloutType = "note" | "tip" | "important" | "warning" | "caution";

const CONFIG: Record<CalloutType, { icon: typeof Info; label: string; tint: string }> = {
  note: { icon: Info, label: "Note", tint: "border-info/40 bg-info/5 text-info" },
  tip: { icon: Lightbulb, label: "Tip", tint: "border-success/40 bg-success/5 text-success" },
  important: {
    icon: AlertOctagon,
    label: "Important",
    tint: "border-accent/40 bg-accent/5 text-accent",
  },
  warning: {
    icon: AlertTriangle,
    label: "Warning",
    tint: "border-warning/40 bg-warning/5 text-warning",
  },
  caution: {
    icon: AlertOctagon,
    label: "Caution",
    tint: "border-danger/40 bg-danger/5 text-danger",
  },
};

export function Callout({
  type,
  children,
}: {
  type: CalloutType;
  children: React.ReactNode;
}) {
  const { icon: Icon, label, tint } = CONFIG[type];
  return (
    <aside className={`my-6 p-4 border rounded-lg flex gap-3 ${tint}`}>
      <Icon size={16} className="shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wider mb-1">
          {label}
        </div>
        <div className="text-text [&_p]:m-0 [&_p+p]:mt-2 [&_a]:text-current [&_a]:underline">
          {children}
        </div>
      </div>
    </aside>
  );
}

/**
 * Parse a markdown blockquote payload for GFM-style callout syntax:
 *   > [!NOTE]
 *   > body text
 * If matched returns { type, body }; otherwise null and the caller falls back
 * to a plain blockquote.
 */
export function parseCalloutFromBlockquote(children: React.ReactNode): {
  type: CalloutType;
  body: React.ReactNode;
} | null {
  // react-markdown produces a tree of <p> nodes inside the blockquote. The
  // first <p>'s first text node is what we inspect.
  const first = extractFirstText(children);
  const match = first?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i);
  if (!match) return null;
  const type = match[1]!.toLowerCase() as CalloutType;
  // Strip the marker out of the children tree. We rebuild the tree minus the
  // leading marker text. Cheapest path: walk children, when we hit the first
  // text node, replace it with text-after-marker; if empty, drop the parent.
  const body = stripFirstTextMatch(children, match[0]);
  return { type, body };
}

function extractFirstText(node: React.ReactNode): string | null {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    for (const c of node) {
      const t = extractFirstText(c);
      if (t !== null && t.length > 0) return t;
    }
    return null;
  }
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return extractFirstText(props?.children ?? null);
  }
  return null;
}

function stripFirstTextMatch(node: React.ReactNode, marker: string): React.ReactNode {
  // Walk once, modify the first text occurrence. We don't try to be clever
  // about React keys; this only runs at render time for blockquotes.
  let done = false;
  const walk = (n: React.ReactNode): React.ReactNode => {
    if (done) return n;
    if (typeof n === "string") {
      if (n.startsWith(marker)) {
        done = true;
        const stripped = n.slice(marker.length).replace(/^\n+/, "");
        return stripped.length > 0 ? stripped : null;
      }
      return n;
    }
    if (Array.isArray(n)) return n.map(walk);
    if (n && typeof n === "object" && "props" in n) {
      const el = n as React.ReactElement<{ children?: React.ReactNode }>;
      return { ...el, props: { ...el.props, children: walk(el.props.children) } };
    }
    return n;
  };
  return walk(node);
}
