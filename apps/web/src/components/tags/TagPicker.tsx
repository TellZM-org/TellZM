'use client';

import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Tag, Plus, Check, X } from 'lucide-react';

type TagItem = {
  id: string;
  name: string;
  color: string;
};

type TagPickerProps = {
  tags: TagItem[];
  taskTags: string[];
  onAdd: (tagId: string) => void;
  onRemove: (tagId: string) => void;
  onCreate: (name: string, color: string) => void;
};

const DEFAULT_COLORS = [
  '#F87171',
  '#FB923C',
  '#FBBF24',
  '#34D399',
  '#60A5FA',
  '#A78BFA',
  '#F472B6',
  '#888884',
];

export function TagPicker({
  tags,
  taskTags,
  onAdd,
  onRemove,
  onCreate,
}: TagPickerProps) {
  const [search, setSearch] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [newColor, setNewColor] = useState(DEFAULT_COLORS[0] ?? "#F87171");

  const filteredTags = tags.filter((t) =>
    t.name.toLowerCase().includes(search.toLowerCase())
  );

  const noMatch = search.trim().length > 0 && filteredTags.length === 0;

  const handleToggle = (tagId: string) => {
    if (taskTags.includes(tagId)) {
      onRemove(tagId);
    } else {
      onAdd(tagId);
    }
  };

  const handleCreate = () => {
    if (search.trim()) {
      onCreate(search.trim(), newColor);
      setSearch('');
      setIsCreating(false);
    }
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-muted hover:bg-surface-2 hover:text-text transition-colors">
          <Tag className="h-3.5 w-3.5" />
          Tags
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className="z-50 w-56 rounded-lg border border-border bg-surface p-2 shadow-xl"
          sideOffset={4}
          align="start"
        >
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search or create..."
            className="mb-2 w-full rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text outline-none focus:border-accent placeholder:text-text-muted"
            autoFocus
          />

          <div className="max-h-48 overflow-y-auto">
            {filteredTags.map((tag) => {
              const isSelected = taskTags.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  onClick={() => handleToggle(tag.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text hover:bg-surface-2 transition-colors"
                >
                  <span
                    className="h-3 w-3 rounded-full shrink-0"
                    style={{ backgroundColor: tag.color }}
                  />
                  <span className="flex-1 text-left truncate">{tag.name}</span>
                  {isSelected && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                </button>
              );
            })}
          </div>

          {noMatch && !isCreating && (
            <button
              onClick={() => setIsCreating(true)}
              className="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-accent hover:bg-surface-2 transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              Create &quot;{search.trim()}&quot;
            </button>
          )}

          {isCreating && (
            <div className="mt-2 border-t border-border pt-2">
              <p className="mb-1.5 text-xs text-text-muted">Pick a color:</p>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {DEFAULT_COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setNewColor(c)}
                    className={`h-5 w-5 rounded-full border-2 transition-colors ${
                      newColor === c ? 'border-text' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
              <div className="flex gap-1.5">
                <button
                  onClick={handleCreate}
                  className="flex-1 rounded-md bg-accent px-2 py-1 text-xs font-medium text-text hover:bg-accent-hover transition-colors"
                >
                  Create
                </button>
                <button
                  onClick={() => setIsCreating(false)}
                  className="rounded-md p-1 text-text-muted hover:text-text hover:bg-surface-2"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <Popover.Arrow className="fill-border" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
