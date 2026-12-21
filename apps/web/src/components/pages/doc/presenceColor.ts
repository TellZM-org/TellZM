/**
 * The colour of a person on a page (cursor, avatar): one of eight, chosen from
 * the user id so it is the same on every screen and every visit (T043).
 * Each carries white text at a contrast of 4.5:1 or more.
 */
export const PRESENCE_COLORS = ["#6355E0", "#DC2626", "#047857", "#B45309", "#2563EB", "#A21CAF", "#0E7490", "#4D7C0F"] as const;

export function presenceColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length]!;
}
