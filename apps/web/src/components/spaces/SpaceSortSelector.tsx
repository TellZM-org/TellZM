"use client";

const SORT_OPTIONS = [
  { value: "last_interaction", label: "Last interaction" },
  { value: "hot", label: "Hot" },
  { value: "newest", label: "Newest" },
  { value: "most_voted", label: "Most Voted" },
  { value: "most_discussed", label: "Most Discussed" },
  { value: "oldest", label: "Oldest" },
];

type Props = { value: string; onChange: (value: string) => void };

export function SpaceSortSelector({ value, onChange }: Props) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none">
      {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
