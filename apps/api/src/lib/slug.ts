import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Convert a human-readable name to a URL-safe slug.
 * - lowercases
 * - strips anything that isn't alphanumeric, whitespace, or hyphen
 * - collapses whitespace runs to single hyphens
 * - trims leading / trailing hyphens
 * - truncates to 60 characters
 * - falls back to "project" when the input has no usable characters
 *   (e.g. names written purely in non-Latin scripts)
 */
export function slugify(name: string): string {
  const raw = name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return raw.length > 0 ? raw : "project";
}

/**
 * Reserve a unique project slug. If the base is already taken, append `-N`
 * where N is the smallest positive integer that makes the slug unique.
 * Pass `excludeId` to allow updating an existing project without colliding
 * with its own current slug.
 */
export async function generateUniqueProjectSlug(
  prisma: PrismaClient | Prisma.TransactionClient,
  name: string,
  excludeId?: string,
): Promise<string> {
  const base = slugify(name);
  let candidate = base;
  let n = 1;
  // Cap the loop to avoid unbounded iteration in pathological cases
  for (let i = 0; i < 500; i += 1) {
    const existing = await prisma.project.findFirst({
      where: {
        slug: candidate,
        ...(excludeId ? { NOT: { id: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (!existing) return candidate;
    candidate = `${base}-${n}`;
    n += 1;
  }
  // Fallback: append a short random suffix
  return `${base}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Cuids are 25 chars starting with "c" followed by 24 base36 chars.
 * Slugs always contain at least one non-cuid character (hyphen or non-base36).
 * This regex matches the cuid shape conservatively.
 */
export function looksLikeCuid(value: string): boolean {
  return /^c[a-z0-9]{24}$/.test(value);
}
