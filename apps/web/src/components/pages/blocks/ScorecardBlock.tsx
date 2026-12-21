"use client";

import { useCallback, useMemo } from "react";
import { Plus, Trash2 } from "lucide-react";

type ScorecardItem = { label: string; score: number; maxScore: number; weight: number };
type Threshold = { min: number; verdict: string; color: string };
type Content = { title: string; items: ScorecardItem[]; thresholds: Threshold[] };

type Props = {
  block: { content: unknown; props: Record<string, unknown> };
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
};

const DEFAULT_THRESHOLDS: Threshold[] = [
  { min: 70, verdict: "Ready", color: "bg-success/20 text-success" },
  { min: 50, verdict: "Needs Work", color: "bg-warning/20 text-warning" },
  { min: 0, verdict: "Decline", color: "bg-danger/20 text-danger" },
];

export function ScorecardBlock({ block, readOnly, onUpdate }: Props) {
  const content = block.content as Content;
  const data: Content = {
    title: content?.title ?? "Scorecard",
    items: content?.items ?? [],
    thresholds: content?.thresholds ?? DEFAULT_THRESHOLDS,
  };

  const update = useCallback(
    (patch: Partial<Content>) => onUpdate({ ...data, ...patch }),
    [data, onUpdate],
  );

  const totalWeighted = useMemo(
    () => data.items.reduce((sum, it) => sum + (it.score / it.maxScore) * it.weight * 100, 0),
    [data.items],
  );
  const totalWeight = useMemo(
    () => data.items.reduce((sum, it) => sum + it.weight, 0),
    [data.items],
  );
  const finalScore = totalWeight > 0 ? totalWeighted / totalWeight : 0;

  const verdict = useMemo(() => {
    const sorted = [...data.thresholds].sort((a, b) => b.min - a.min);
    return sorted.find((t) => finalScore >= t.min) ?? sorted[sorted.length - 1];
  }, [finalScore, data.thresholds]);

  const updateItem = useCallback(
    (idx: number, patch: Partial<ScorecardItem>) => {
      const items = data.items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
      update({ items });
    },
    [data.items, update],
  );

  const addItem = useCallback(() => {
    update({ items: [...data.items, { label: "New item", score: 0, maxScore: 10, weight: 1 }] });
  }, [data.items, update]);

  const removeItem = useCallback(
    (idx: number) => update({ items: data.items.filter((_, i) => i !== idx) }),
    [data.items, update],
  );

  return (
    <div className="rounded-lg border border-border bg-surface overflow-hidden">
      <div className="px-4 py-2 border-b border-border bg-surface-2">
        {readOnly ? (
          <h4 className="text-sm font-medium text-text">{data.title}</h4>
        ) : (
          <input
            value={data.title}
            onChange={(e) => update({ title: e.target.value })}
            className="text-sm font-medium bg-transparent outline-none text-text w-full"
          />
        )}
      </div>

      <table className="w-full text-xs">
        <thead>
          <tr className="text-text-muted border-b border-border">
            <th className="text-left px-4 py-1.5 font-medium">Item</th>
            <th className="text-center px-2 py-1.5 font-medium w-16">Score</th>
            <th className="text-center px-2 py-1.5 font-medium w-12">Max</th>
            <th className="text-center px-2 py-1.5 font-medium w-14">Weight</th>
            <th className="text-center px-2 py-1.5 font-medium w-20">Weighted</th>
            {!readOnly && <th className="w-8" />}
          </tr>
        </thead>
        <tbody>
          {data.items.map((item, i) => {
            const weighted = item.maxScore > 0 ? (item.score / item.maxScore) * item.weight * 100 : 0;
            return (
              <tr key={i} className="border-b border-border/50">
                <td className="px-4 py-1.5 text-text">
                  {readOnly ? item.label : (
                    <input value={item.label} onChange={(e) => updateItem(i, { label: e.target.value })}
                      className="bg-transparent outline-none text-text w-full" />
                  )}
                </td>
                <td className="text-center px-2 py-1.5">
                  {readOnly ? <span className="text-text">{item.score}</span> : (
                    <input type="number" value={item.score} min={0} max={item.maxScore}
                      onChange={(e) => updateItem(i, { score: Number(e.target.value) })}
                      className="w-12 text-center bg-surface-2 rounded px-1 py-0.5 text-text outline-none border border-border" />
                  )}
                </td>
                <td className="text-center px-2 py-1.5 text-text-muted">{item.maxScore}</td>
                <td className="text-center px-2 py-1.5 text-text-muted">{item.weight}</td>
                <td className="text-center px-2 py-1.5 text-text">{weighted.toFixed(1)}</td>
                {!readOnly && (
                  <td className="px-1">
                    <button type="button" onClick={() => removeItem(i)} className="text-text-muted hover:text-danger">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="flex items-center justify-between px-4 py-2 border-t border-border">
        <div className="flex items-center gap-3">
          <span className="text-xs text-text-muted">Total: <strong className="text-text">{finalScore.toFixed(1)}</strong></span>
          {verdict && (
            <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${verdict.color}`}>
              {verdict.verdict}
            </span>
          )}
        </div>
        {!readOnly && (
          <button type="button" onClick={addItem}
            className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover">
            <Plus className="w-3.5 h-3.5" /> Add item
          </button>
        )}
      </div>
    </div>
  );
}
