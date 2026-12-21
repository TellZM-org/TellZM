"use client";

import type { ReactNode } from "react";
import { safeAttachmentHref, safeLinkHref } from "../../lib/public-page";

type Props = {
  /** The stored address, exactly as it was saved. */
  href: unknown;
  /** `attachment` also allows `blob:` and non-markup `data:` addresses. */
  kind?: "link" | "attachment";
  className?: string;
  title?: string;
  /** What to show when the address is not safe: the children as plain text
   *  (default) or nothing at all, for a link that is only an icon. */
  unsafe?: "text" | "none";
  /** Class for the plain-text fallback; defaults to `className`. */
  textClassName?: string;
  /** When set with a safe `data:` attachment, download instead of opening a new tab. */
  downloadName?: string;
  children: ReactNode;
};

/**
 * A link to an address someone stored. It opens in a new tab when the address
 * passes `safeLinkHref` (or `safeAttachmentHref`); otherwise the content is
 * shown as plain text, so a stored `javascript:` or `data:text/html` address
 * never becomes something a reader can click.
 */
export function StoredLink({
  href,
  kind = "link",
  className,
  title,
  unsafe = "text",
  textClassName,
  downloadName,
  children,
}: Props) {
  const safe = kind === "attachment" ? safeAttachmentHref(href) : safeLinkHref(href);
  if (!safe) {
    if (unsafe === "none") return null;
    return (
      <span className={textClassName ?? className} title={title}>
        {children}
      </span>
    );
  }
  const isDataDownload = kind === "attachment" && safe.startsWith("data:") && downloadName;
  return (
    <a
      href={safe}
      {...(isDataDownload
        ? { download: downloadName }
        : { target: "_blank", rel: "noopener noreferrer" })}
      className={className}
      title={title}
    >
      {children}
    </a>
  );
}
