'use client';

type SelectOption = {
  key: string;
  label: string;
  color: string;
};

type MultiSelectFieldProps = {
  value: string[];
  mode: 'display' | 'edit';
  onChange: (v: string[]) => void;
  options: SelectOption[];
};

export function MultiSelectField({
  value,
  mode,
  onChange,
  options,
}: MultiSelectFieldProps) {
  const selectedOptions = options.filter((o) => value.includes(o.key));

  if (mode === 'display') {
    if (selectedOptions.length === 0) {
      return <span className="text-sm text-text-muted">—</span>;
    }
    return (
      <div className="flex flex-wrap gap-1">
        {selectedOptions.map((opt) => (
          <span
            key={opt.key}
            className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium text-text"
            style={{
              backgroundColor: `${opt.color}20`,
              border: `1px solid ${opt.color}40`,
            }}
          >
            <span
              className="mr-1.5 h-2 w-2 rounded-full"
              style={{ backgroundColor: opt.color }}
            />
            {opt.label}
          </span>
        ))}
      </div>
    );
  }

  const handleToggle = (key: string) => {
    if (value.includes(key)) {
      onChange(value.filter((v) => v !== key));
    } else {
      onChange([...value, key]);
    }
  };

  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-surface p-2">
      {options.map((opt) => (
        <label
          key={opt.key}
          className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm text-text hover:bg-surface-2"
        >
          <input
            type="checkbox"
            checked={value.includes(opt.key)}
            onChange={() => handleToggle(opt.key)}
            className="h-3.5 w-3.5 rounded border-border accent-accent"
          />
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: opt.color }}
          />
          {opt.label}
        </label>
      ))}
    </div>
  );
}
