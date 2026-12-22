import { z } from "zod";

/**
 * Lightweight Tiptap document validator.
 *
 * The full Tiptap node schema is huge and varies per extension set, so we
 * intentionally only check the *shape* rather than every node type:
 *
 *   - Must be an object (rejects raw strings, which would let HTML through)
 *   - Must have `type: "doc"` at the top level
 *   - `content` must be an array (or omitted, for an empty doc)
 *
 * Renderers downstream (Tiptap, react-email) handle malformed deeper nodes
 * gracefully — we just need to keep raw HTML and obvious garbage out.
 */

const TiptapNodeSchema: z.ZodType<unknown> = z.lazy(() =>
  z
    .object({
      type: z.string().min(1),
      attrs: z.record(z.string(), z.unknown()).optional(),
      content: z.array(TiptapNodeSchema).optional(),
      marks: z
        .array(
          z.object({
            type: z.string().min(1),
            attrs: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
      text: z.string().optional(),
    })
    .passthrough(),
);

export const TiptapDocSchema = z
  .object({
    type: z.literal("doc"),
    content: z.array(TiptapNodeSchema).optional(),
  })
  .passthrough();

export function isValidTiptapDoc(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  return TiptapDocSchema.safeParse(value).success;
}

/**
 * Validate the recipe / quickNotes Tiptap blobs on a ProcessGuidance payload.
 * Returns { ok: false, field } on the first invalid field, or { ok: true }.
 */
export function validateGuidanceTiptapFields(
  guidance: { recipe?: unknown | null; quickNotes?: unknown | null } | null,
): { ok: true } | { ok: false; field: string } {
  if (!guidance) return { ok: true };
  if (!isValidTiptapDoc(guidance.recipe ?? null)) return { ok: false, field: "recipe" };
  if (!isValidTiptapDoc(guidance.quickNotes ?? null)) return { ok: false, field: "quickNotes" };
  return { ok: true };
}
