"use client";

import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { UserPlus } from "lucide-react";
import { PersonSees, type PersonPurpose } from "../access/PersonSees";

type Member = {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
};

type MemberPickerProps = {
  members: Member[];
  value: string | null;
  onChange: (userId: string | null) => void;
  /** The project of the task, when it is open to the person: the list then says what everybody will see. */
  projectId: string | undefined;
  workspaceId: string | undefined;
  purpose?: PersonPurpose;
  /** Open from the start, as in a cell being edited. */
  defaultOpen?: boolean;
  onClose?: () => void;
};

export function MemberPicker({ members, value, onChange, projectId, workspaceId, purpose = "task", defaultOpen = false, onClose }: MemberPickerProps) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(defaultOpen);

  const filtered = members.filter((m) =>
    (m.name ?? "").toLowerCase().includes(search.toLowerCase()),
  );

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) onClose?.();
  };
  const choose = (userId: string | null) => {
    onChange(userId);
    changeOpen(false);
  };

  const selected = members.find((m) => m.userId === value);

  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="flex items-center gap-1.5 px-2 py-1 text-xs rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors">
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
        <Popover.Content className="bg-surface border border-border rounded-lg shadow-lg p-2 z-50 w-72" sideOffset={4}>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search members..."
            aria-label="Search members"
            className="w-full px-2 py-1.5 text-sm bg-surface-2 border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:border-accent mb-2"
          />
          <div className="max-h-48 overflow-y-auto space-y-0.5">
            {value && (
              <button
                type="button"
                onClick={() => choose(null)}
                className="w-full flex items-center gap-2 px-2 py-1.5 text-sm text-text-muted rounded-md hover:bg-surface-2"
              >
                Unassign
              </button>
            )}
            <PersonSees
              projectId={projectId}
              workspaceId={workspaceId}
              people={filtered.map((m) => ({ userId: m.userId, name: m.name ?? "Unknown" }))}
              purpose={purpose}
              onChoose={choose}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
