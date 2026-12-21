import type { PrismaClient } from "@prisma/client";

/**
 * Detects if adding childTemplateId as a component of parentTemplateId
 * would create a circular reference.
 *
 * Uses BFS: starting from childTemplateId, traverse all its components.
 * If parentTemplateId appears anywhere in the subtree, it's a cycle.
 */
export async function detectCycle(
  parentTemplateId: string,
  childTemplateId: string,
  prisma: PrismaClient,
): Promise<boolean> {
  // If parent === child, immediate cycle
  if (parentTemplateId === childTemplateId) return true;

  // BFS from childTemplateId
  const visited = new Set<string>();
  const queue: string[] = [childTemplateId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);

    const components = await prisma.templateComponent.findMany({
      where: { parentTemplateId: currentId },
      select: { childTemplateId: true },
    });

    for (const comp of components) {
      if (comp.childTemplateId === parentTemplateId) return true;
      if (!visited.has(comp.childTemplateId)) {
        queue.push(comp.childTemplateId);
      }
    }
  }

  return false;
}
