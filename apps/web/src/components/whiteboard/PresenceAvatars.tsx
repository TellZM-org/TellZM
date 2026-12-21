"use client";

import type { PresenceUser } from "../../lib/whiteboard-presence";

export function PresenceAvatars({ users }: { users: PresenceUser[] }) {
  if (users.length === 0) return null;
  return (
    <div className="flex -space-x-1.5">
      {users.map((u) => (
        <div
          key={u.userId}
          title={u.name ?? "Someone"}
          className="w-6 h-6 rounded-full border-2 border-surface flex items-center justify-center text-[10px] font-medium text-white"
          style={{ backgroundColor: u.color }}
        >
          {(u.name ?? "?").charAt(0).toUpperCase()}
        </div>
      ))}
    </div>
  );
}
