'use client';

type CheckboxFieldProps = {
  value: boolean;
  mode: 'display' | 'edit';
  onChange: (v: boolean) => void;
};

export function CheckboxField({ value, mode, onChange }: CheckboxFieldProps) {
  return (
    <input
      type="checkbox"
      checked={value}
      onChange={(e) => onChange(e.target.checked)}
      disabled={mode === 'display'}
      className="h-4 w-4 cursor-pointer rounded border-border accent-accent disabled:cursor-default disabled:opacity-70"
    />
  );
}
