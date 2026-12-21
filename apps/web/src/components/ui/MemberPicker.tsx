"use client";

import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { UserPlus } from "lucide-react";

type Member = {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
};

type MemberPickerProps = {
  members: Member[];
  value: string | null;
  onChange: (userId: string | null) => void;
};

export function MemberPicker({ members, value, onChange }: MemberPickerProps) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);

  const filtered = members.filter((m) =>
    (m.name ?? "").toLowerCase().includes(search.toLowerCase()),
  );

  const selected = members.find((m) => m.userId === value);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button className="flex items-center gap-1.5 px-2 py-1 text-xs rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors">
          {selected ? (
            <>
              <div className="w-5 h-5 rounded-full bg-accent flex items-center justify-center text-white text-[9px] font-bold">
                {(selected.name ?? "?")[0]?.toUpperCase()}
              </div>
              <span>{selected.name}</span>
            </>
          ) : (
            <>
              <UserPlus size={14} />
              <span>Assign</span>
            </>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="bg-surface border border-border rounded-lg shadow-lg p-2 z-50 w-56" sideOffset={4}>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search members..."
            className="w-full px-2 py-1.5 text-sm bg-surface-2 border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:border-accent mb-2"
          />
          <div className="max-h-48 overflow-y-auto space-y-0.5">
            {value && (
              <button
                onClick={() => { onChange(null); setOpen(false); }}
                className="w-full flex items-center gap-2 px-2 py-1.5 text-sm text-text-muted rounded-md hover:bg-surface-2"
              >
                Unassign
              </button>
            )}
            {filtered.map((m) => (
              <button
                key={m.userId}
                onClick={() => { onChange(m.userId); setOpen(false); }}
                className="w-full flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2"
              >
                <div className="w-6 h-6 rounded-full bg-accent flex items-center justify-center text-white text-[10px] font-bold">
                  {(m.name ?? "?")[0]?.toUpperCase()}
                </div>
                <span>{m.name ?? "Unknown"}</span>
              </button>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
