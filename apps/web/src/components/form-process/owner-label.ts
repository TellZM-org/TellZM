export type OwnerResolver = { type: string; userId?: string; roleKey?: string; nodeRef?: string; fieldKey?: string };

/** Who is responsible for a stage, in words. `names` are the workspace's people by id. */
export function ownerLabel(owner: OwnerResolver, names: Record<string, string>): string {
  if (owner.type === "user") return names[owner.userId ?? ""] ?? "a person no longer here";
  // A role is stored by its name.
  if (owner.type === "role") return `role: ${owner.roleKey}`;
  if (owner.type === "field") return `field: ${owner.nodeRef}.${owner.fieldKey}`;
  if (owner.type === "submitter") return `submitter of ${owner.nodeRef}`;
  return owner.type;
}
