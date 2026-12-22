import { z } from "zod";

type WithoutDefault<T> = T extends z.ZodDefault<infer Inner> ? Inner : T;

/**
 * The schema of an update: every field may be left out, and a field that is left out stays out. `.partial()` alone does
 * not do that: Zod 4 fills in the default of a missing field, so an update of the title would also reset the rest.
 */
export function updateOf<Shape extends z.ZodRawShape>(
  create: z.ZodObject<Shape>,
): z.ZodObject<{ [K in keyof Shape]: z.ZodOptional<WithoutDefault<Shape[K]>> }> {
  const shape: Record<string, z.ZodOptional> = {};
  for (const [key, field] of Object.entries(create.shape)) {
    shape[key] = z.optional(field instanceof z.ZodDefault ? field.unwrap() : field);
  }
  return z.object(shape) as unknown as z.ZodObject<{ [K in keyof Shape]: z.ZodOptional<WithoutDefault<Shape[K]>> }>;
}
