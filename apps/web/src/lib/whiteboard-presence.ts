export type PresenceUser = {
  userId: string;
  name: string | null;
  color: string;
  x: number;
  y: number;
  selectedIds: string[];
  lastSeen: number;
};

const PALETTE = [
  "#7C6FF7",
  "#34D399",
  "#FB923C",
  "#60A5FA",
  "#F87171",
  "#FBBF24",
  "#A78BFA",
  "#F472B6",
];

export function colorForUser(userId: string): string {
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length] as string;
}
