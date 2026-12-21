import { SAFE_TARGET } from "./markdown-inline.js";

export const CONTROL = /[\u0000-\u001f\u007f]/;

/** A link target that may become an anchor or a Markdown link: the parser's accepted targets, without control characters. */
export function isSafeHref(href: string): boolean {
  return SAFE_TARGET.test(href) && !CONTROL.test(href);
}

/**
 * Whether a link mark with this `href` may be a link in a page document. The
 * one rule for the editor's link mark (`schema.ts`), the conversion into
 * storage (`stored-form.ts`) and the schema fitter (`fit-schema.ts`): a link mark
 * failing it is dropped, its text kept. An href is never rewritten (no scheme
 * is added). Stricter rules for what a reader may emit stay in `isSafeHref`.
 */
export function isLinkHref(href: unknown): href is string {
  return typeof href === "string" && SAFE_TARGET.test(href);
}
