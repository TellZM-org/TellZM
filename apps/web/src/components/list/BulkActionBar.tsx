'use client';

import { personName } from "../../lib/person-name";
import { useState, useRef, useEffect } from 'react';
import { UserPlus, CircleDot, AlertTriangle, Trash2, X, User } from 'lucide-react';
import { PersonSees } from '../access/PersonSees';
import { Refused } from '../access/ViewOnly';
import type { Verdict } from '../../hooks/useWorkRights';
import { STATUS_COLUMNS, PRIORITY_COLUMNS } from '../../lib/group-by';

type Member = {
  userId: string;
  user: { id: string; name: string | null; email: string };
};

type BulkActionBarProps = {
  selectedCount: number;
  members: Member[];
  projectId: string;
  workspaceId: string | undefined;
  /** Off when none of the chosen tasks may be changed, or deleted. */
  mayEdit: Verdict;
  mayDelete: Verdict;
  isRunning: boolean;
  onSetStatus: (status: string) => void;
  onSetPriority: (priority: string) => void;
  onAssign: (assigneeId: string | null) => void;
  onDelete: () => void;
  onClear: () => void;
};

type OpenMenu = 'status' | 'priority' | 'assign' | null;

export function BulkActionBar({
  selectedCount,
  members,
  projectId,
  workspaceId,
  mayEdit,
  mayDelete,
  isRunning,
  onSetStatus,
  onSetPriority,
  onAssign,
  onDelete,
  onClear,
}: BulkActionBarProps) {
  const [menu, setMenu] = useState<OpenMenu>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setMenu(null);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const btn =
    'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-text-muted hover:bg-surface-2 hover:text-text transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
  const editOff = isRunning || !mayEdit.allowed;

  return (
    <div
      ref={ref}
      className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2.5 shadow-lg"
    >
      <span className="text-sm font-medium text-text">{selectedCount} selected</span>
      <div className="h-4 w-px bg-border" />

      {/* Assign */}
      <div className="relative">
        <Refused reason={mayEdit.reason}>
        <button
          type="button"
          disabled={editOff}
          onClick={() => setMenu(menu === 'assign' ? null : 'assign')}
          className={btn}
        >
          <UserPlus className="h-4 w-4" />
          Assign
        </button>
        </Refused>
        {menu === 'assign' && (
          <div className="absolute bottom-full left-0 mb-2 min-w-[200px] max-h-64 overflow-y-auto bg-surface border border-border rounded-lg shadow-xl py-1">
            <button
              type="button"
              onClick={() => {
                onAssign(null);
                setMenu(null);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text hover:bg-surface-2 transition-colors"
            >
              <User size={12} className="text-text-muted" />
              Unassigned
            </button>
            <div className="my-1 border-t border-border" />
            <PersonSees
              projectId={projectId}
              workspaceId={workspaceId}
              people={members.map((m) => ({ userId: m.userId, name: personName(m.user) }))}
              purpose={selectedCount === 1 ? 'task' : 'tasks'}
              onChoose={(userId) => {
                onAssign(userId);
                setMenu(null);
              }}
            />
          </div>
        )}
      </div>

      {/* Status */}
      <div className="relative">
        <Refused reason={mayEdit.reason}>
        <button
          type="button"
          disabled={editOff}
          onClick={() => setMenu(menu === 'status' ? null : 'status')}
          className={btn}
        >
          <CircleDot className="h-4 w-4" />
          Set Status
        </button>
        </Refused>
        {menu === 'status' && (
          <div className="absolute bottom-full left-0 mb-2 min-w-[160px] bg-surface border border-border rounded-lg shadow-xl py-1">
            {STATUS_COLUMNS.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => {
                  onSetStatus(s.key);
                  setMenu(null);
                }}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text hover:bg-surface-2 transition-colors"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Priority */}
      <div className="relative">
        <Refused reason={mayEdit.reason}>
        <button
          type="button"
          disabled={editOff}
          onClick={() => setMenu(menu === 'priority' ? null : 'priority')}
          className={btn}
        >
          <AlertTriangle className="h-4 w-4" />
          Set Priority
        </button>
        </Refused>
        {menu === 'priority' && (
          <div className="absolute bottom-full left-0 mb-2 min-w-[160px] bg-surface border border-border rounded-lg shadow-xl py-1">
            {PRIORITY_COLUMNS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  onSetPriority(p.key);
                  setMenu(null);
                }}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text hover:bg-surface-2 transition-colors"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="h-4 w-px bg-border" />

      <Refused reason={mayDelete.reason}>
      <button
        type="button"
        disabled={isRunning || !mayDelete.allowed}
        onClick={onDelete}
        className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-danger hover:bg-danger/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <Trash2 className="h-4 w-4" />
        Delete
      </button>
      </Refused>

      <button
        type="button"
        onClick={onClear}
        className="ml-1 rounded-md p-1.5 text-text-muted hover:bg-surface-2 hover:text-text transition-colors"
        title="Clear selection"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
