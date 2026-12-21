"use client";

import { useCallback } from "react";
import { Link2 } from "lucide-react";

/**
 * Markdown <h2>/<h3> renderer. Generates a slug id, renders a hover-revealed
 * "#" affordance, and copies the deep link to the clipboard on click.
 */
export function AnchorHeading({
  level,
  children,
}: {
  level: 2 | 3;
  children: React.ReactNode;
}) {
  const text = extractText(children);
  const id = slugify(text);
  const onClick = useCallback(() => {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}${window.location.pathname}#${id}`;
    void navigator.clipboard.writeText(url);
    // Update the URL bar so the user has a deep link they can grab from address.
    history.replaceState(null, "", `#${id}`);
  }, [id]);

  const Tag = `h${level}` as const;
  return (
    <Tag
      id={id}
      className={`group relative scroll-mt-20 ${
        level === 2
          ? "text-2xl font-semibold tracking-tight mt-12 mb-4"
          : "text-lg font-semibold tracking-tight mt-8 mb-3"
      } text-text`}
    >
      <a
        href={`#${id}`}
        onClick={onClick}
        className="absolute -left-7 top-1/2 -translate-y-1/2 text-text-muted opacity-0 group-hover:opacity-100 hover:text-accent transition-opacity"
        aria-label={`Anchor for ${text}`}
      >
        <Link2 size={16} />
      </a>
      {children}
    </Tag>
  );
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return extractText(props?.children ?? "");
  }
  return "";
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}
