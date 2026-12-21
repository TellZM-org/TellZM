"use client";

import { useState, useMemo, useCallback } from "react";
import { Plus, Trash2, Settings, X, Type, Heading, List, Code2, AlertCircle, Quote, Image, Minus, Database, ClipboardList, MousePointerClick, Table2, Calculator, ChevronDown } from "lucide-react";
import { createPortal } from "react-dom";
import { EmbedConfigPanel } from "../embed/EmbedConfigPanel";

type SubBlock = { type: string; content: unknown; props: Record<string, unknown> };
type Column = { blocks: SubBlock[] };

type Props = {
  block: { content: unknown; props: Record<string, unknown> };
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
};

const RATIOS: Record<string, string[]> = {
  "2": ["1:1", "2:1", "1:2", "3:1", "1:3"],
  "3": ["1:1:1", "2:1:1", "1:2:1", "1:1:2"],
  "4": ["1:1:1:1"],
};

const RATIO_LABELS: Record<string, string> = {
  "1:1": "Equal", "2:1": "Wide left", "1:2": "Wide right", "3:1": "¾ + ¼", "1:3": "¼ + ¾",
  "1:1:1": "Equal", "2:1:1": "Wide left", "1:2:1": "Wide center", "1:1:2": "Wide right",
  "1:1:1:1": "Equal",
};

const SUB_BLOCK_TYPES = [
  { type: "paragraph", label: "Text", icon: Type },
  { type: "heading", label: "Heading", icon: Heading },
  { type: "bulletListItem", label: "List", icon: List },
  { type: "quote", label: "Quote", icon: Quote },
  { type: "callout", label: "Callout", icon: AlertCircle },
  { type: "codeBlock", label: "Code", icon: Code2 },
  { type: "image", label: "Image", icon: Image },
  { type: "divider", label: "Divider", icon: Minus },
  { type: "embed", label: "Embed Data", icon: Database },
  { type: "form", label: "Form", icon: ClipboardList },
  { type: "button", label: "Button", icon: MousePointerClick },
  { type: "table", label: "Table", icon: Table2 },
  { type: "equation", label: "Equation", icon: Calculator },
  { type: "toggle", label: "Toggle", icon: ChevronDown },
];

const DEFAULT_TABLE_ROWS = [["Col 1", "Col 2"], ["", ""]];

/**
 * The rows of a nested table, row 0 drawn as the header. A table stored as
 * `{headers, rows}` has its headers as row 0 (spec 079 phase 8 fix round 1, as
 * the package reads it); an empty `headers` adds no row. An edit writes
 * `{rows}` with that header row in it, so the headers are kept.
 */
function nestedTableRows(content: unknown): string[][] {
  if (typeof content !== "object" || content === null) return DEFAULT_TABLE_ROWS;
  const { headers, rows } = content as { headers?: unknown; rows?: unknown };
  const headerRows = Array.isArray(headers) && headers.length > 0 ? [headers as string[]] : [];
  const bodyRows = Array.isArray(rows) ? (rows as string[][]) : [];
  if (headerRows.length === 0 && !Array.isArray(rows)) return DEFAULT_TABLE_ROWS;
  return [...headerRows, ...bodyRows];
}

function ratioToGridCols(ratio: string): string {
  return ratio.split(":").map(n => `${n}fr`).join(" ");
}

function parseColumns(content: unknown): Column[] {
  if (!content || typeof content !== "object") return [{ blocks: [{ type: "paragraph", content: "", props: {} }] }, { blocks: [{ type: "paragraph", content: "", props: {} }] }];
  const c = content as { columns?: unknown[] };
  if (!Array.isArray(c.columns) || c.columns.length === 0) return [{ blocks: [{ type: "paragraph", content: "", props: {} }] }, { blocks: [{ type: "paragraph", content: "", props: {} }] }];
  return c.columns.map((col: unknown) => {
    if (col && typeof col === "object" && "blocks" in (col as Record<string, unknown>)) return col as Column;
    if (col && typeof col === "object" && "text" in (col as Record<string, unknown>)) return { blocks: [{ type: "paragraph", content: (col as { text: string }).text, props: {} }] };
    return { blocks: [{ type: "paragraph", content: "", props: {} }] };
  });
}

function EmbedSubBlock({ block, onChange, onDelete, readOnly }: { block: SubBlock; onChange: (b: SubBlock) => void; onDelete: () => void; readOnly?: boolean }) {
  const [showConfig, setShowConfig] = useState(false);
  const sourceType = (block.props.sourceType as string) ?? "";
  const sourceId = (block.props.sourceId as string) ?? "";
  const viewConfig = (block.props.viewConfig as Record<string, unknown>) ?? { layout: "table" };

  return (
    <div className="group relative border border-dashed border-border rounded-lg p-3 bg-surface-2/30">
      <div className="flex items-center gap-2">
        <Database size={12} className="text-accent" />
        <span className="text-[11px] font-medium text-text">Embed Data</span>
        {sourceType && <span className="text-[10px] text-text-muted capitalize">· {sourceType.replace("_", " ")}</span>}
        {sourceId && <span className="text-[10px] text-text-muted truncate max-w-[100px]">· {sourceId.slice(0, 8)}...</span>}
        <div className="flex-1" />
        {!readOnly && (
          <button type="button" onClick={(e) => { e.stopPropagation(); e.preventDefault(); setShowConfig(true); }} className="p-1 rounded hover:bg-surface text-text-muted hover:text-accent" title="Configure embed">
            <Settings size={12} />
          </button>
        )}
        {!readOnly && <button type="button" onClick={(e) => { e.stopPropagation(); onDelete(); }} className="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-danger"><Trash2 size={10} /></button>}
      </div>
      {!sourceId && !readOnly && (
        <button type="button" onClick={(e) => { e.stopPropagation(); e.preventDefault(); setShowConfig(true); }} className="mt-2 w-full py-2 text-xs text-accent border border-dashed border-accent/30 rounded hover:bg-accent/5 transition-colors">
          Click to configure embed source
        </button>
      )}
      {showConfig && typeof document !== "undefined" && createPortal(
        <EmbedConfigPanel
          sourceType={sourceType}
          sourceId={sourceId}
          viewConfig={viewConfig as { layout: string; editMode?: string; filters?: { key: string; value: string }[] }}
          onSave={(props) => {
            onChange({ ...block, props: { ...block.props, ...props } });
            setShowConfig(false);
          }}
          onClose={() => setShowConfig(false)}
        />,
        document.body,
      )}
    </div>
  );
}

function SubBlockEditor({ block, onChange, onDelete, readOnly }: { block: SubBlock; onChange: (b: SubBlock) => void; onDelete: () => void; readOnly?: boolean }) {
  const text = typeof block.content === "string" ? block.content : (block.content as Record<string, unknown>)?.text as string ?? "";

  if (block.type === "divider") {
    return (
      <div className="group relative py-2">
        <hr className="border-border" />
        {!readOnly && <button type="button" onClick={onDelete} className="absolute -top-1 right-0 opacity-0 group-hover:opacity-100 p-0.5 rounded text-text-muted hover:text-danger"><Trash2 size={10} /></button>}
      </div>
    );
  }

  if (block.type === "image") {
    return (
      <div className="group relative">
        {text ? <img src={text} alt="" className="w-full rounded" /> : null}
        {!readOnly && (
          <div className="flex items-center gap-1">
            <input type="text" value={text} onChange={e => onChange({ ...block, content: e.target.value })} placeholder="Image URL..." className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
            <button type="button" onClick={onDelete} className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={10} /></button>
          </div>
        )}
      </div>
    );
  }

  if (block.type === "embed") {
    return <EmbedSubBlock block={block} onChange={onChange} onDelete={onDelete} readOnly={readOnly} />;
  }

  if (block.type === "table") {
    const rows = nestedTableRows(block.content);
    return (
      <div className="group relative">
        <div className="overflow-x-auto border border-border rounded text-[11px]">
          <table className="w-full">
            <thead><tr className="bg-surface-2">{(rows[0] ?? []).map((h, i) => <th key={i} className="px-2 py-1 text-left text-text-muted font-medium border-b border-border">{readOnly ? h : <input type="text" value={h} onChange={e => { const nr = rows.map(r => [...r]); nr[0]![i] = e.target.value; onChange({ ...block, content: { rows: nr } }); }} className="bg-transparent text-text-muted w-full focus:outline-none" />}</th>)}</tr></thead>
            <tbody>{rows.slice(1).map((row, ri) => <tr key={ri} className="border-b border-border last:border-0">{row.map((c, ci) => <td key={ci} className="px-2 py-1 text-text">{readOnly ? c : <input type="text" value={c} onChange={e => { const nr = rows.map(r => [...r]); nr[ri+1]![ci] = e.target.value; onChange({ ...block, content: { rows: nr } }); }} className="bg-transparent w-full focus:outline-none" />}</td>)}</tr>)}</tbody>
          </table>
        </div>
        {!readOnly && <button type="button" onClick={onDelete} className="absolute -top-1 -right-1 opacity-0 group-hover:opacity-100 p-0.5 rounded bg-surface text-text-muted hover:text-danger"><Trash2 size={10} /></button>}
      </div>
    );
  }

  if (block.type === "form" || block.type === "button" || block.type === "equation" || block.type === "toggle") {
    const labels: Record<string, { icon: typeof Database; label: string; placeholder: string }> = {
      form: { icon: ClipboardList, label: "Form", placeholder: "Configure form target in page editor" },
      button: { icon: MousePointerClick, label: "Button", placeholder: "Configure button actions in page editor" },
      equation: { icon: Calculator, label: "Equation", placeholder: "Enter equation..." },
      toggle: { icon: ChevronDown, label: "Toggle", placeholder: "Toggle content..." },
    };
    const meta = labels[block.type] ?? labels.form!;
    const Icon = meta.icon;
    return (
      <div className="group relative flex items-center gap-2 px-3 py-2 border border-border rounded-lg bg-surface-2/30">
        <Icon size={12} className="text-accent flex-shrink-0" />
        <span className="text-[11px] font-medium text-text">{meta.label}</span>
        {block.type === "equation" && !readOnly ? (
          <input type="text" value={text} onChange={e => onChange({ ...block, content: e.target.value })} placeholder={meta.placeholder} className="flex-1 text-[11px] bg-transparent text-text focus:outline-none font-mono" />
        ) : (
          <span className="text-[10px] text-text-muted flex-1">{text || meta.placeholder}</span>
        )}
        {!readOnly && <button type="button" onClick={onDelete} className="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-danger"><Trash2 size={10} /></button>}
      </div>
    );
  }

  const isHeading = block.type === "heading";
  const isList = block.type === "bulletListItem";
  const isCode = block.type === "codeBlock";
  const isCallout = block.type === "callout";
  const isQuote = block.type === "quote";

  const cls = isHeading ? "text-base font-semibold" : isCode ? "font-mono text-xs bg-surface-2 rounded px-2 py-1" : isCallout ? "text-xs bg-info/10 border border-info/20 rounded px-2 py-1.5" : isQuote ? "text-xs italic border-l-2 border-accent/40 pl-2" : "text-sm";

  return (
    <div className="group relative flex items-start gap-1">
      {isList && <span className="text-text-muted mt-0.5 text-xs">•</span>}
      {readOnly ? (
        <p className={`flex-1 text-text ${cls}`}>{text || "\u00A0"}</p>
      ) : (
        <textarea
          value={text}
          onChange={e => onChange({ ...block, content: e.target.value })}
          placeholder={isHeading ? "Heading..." : isList ? "List item..." : isCode ? "Code..." : isCallout ? "Callout..." : isQuote ? "Quote..." : "Type here..."}
          rows={1}
          className={`flex-1 text-text bg-transparent resize-none focus:outline-none placeholder:text-text-muted/40 ${cls}`}
          onInput={e => { const t = e.target as HTMLTextAreaElement; t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; }}
        />
      )}
      {!readOnly && (
        <button type="button" onClick={onDelete} className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-text-muted hover:text-danger flex-shrink-0">
          <Trash2 size={10} />
        </button>
      )}
    </div>
  );
}

export function ColumnListBlock({ block, readOnly, onUpdate }: Props) {
  const [showSettings, setShowSettings] = useState(false);
  const [addMenuCol, setAddMenuCol] = useState<number | null>(null);

  const columnCount = (block.props.columnCount as number) ?? 2;
  const ratio = (block.props.ratio as string) ?? "1:1";
  const columns = useMemo(() => parseColumns(block.content), [block.content]);

  const save = useCallback((newCols: Column[], newProps?: Record<string, unknown>) => {
    onUpdate({ columns: newCols }, { ...block.props, ...newProps });
  }, [onUpdate, block.props]);

  const setColumnCount = useCallback((count: number) => {
    const newCols = [...columns];
    while (newCols.length < count) newCols.push({ blocks: [{ type: "paragraph", content: "", props: {} }] });
    while (newCols.length > count) newCols.pop();
    const defaultRatio = count === 2 ? "1:1" : count === 3 ? "1:1:1" : "1:1:1:1";
    save(newCols, { columnCount: count, ratio: defaultRatio });
  }, [columns, save]);

  const updateBlock = useCallback((colIdx: number, blockIdx: number, newBlock: SubBlock) => {
    const newCols = columns.map((col, ci) => ci === colIdx ? { blocks: col.blocks.map((b, bi) => bi === blockIdx ? newBlock : b) } : col);
    save(newCols);
  }, [columns, save]);

  const deleteBlock = useCallback((colIdx: number, blockIdx: number) => {
    const col = columns[colIdx]!;
    if (col.blocks.length <= 1) return;
    const newCols = columns.map((c, ci) => ci === colIdx ? { blocks: c.blocks.filter((_, bi) => bi !== blockIdx) } : c);
    save(newCols);
  }, [columns, save]);

  const addBlock = useCallback((colIdx: number, type: string) => {
    const defaults: Record<string, { content: unknown; props: Record<string, unknown> }> = {
      heading: { content: "", props: { level: 3 } },
      divider: { content: null, props: {} },
      embed: { content: {}, props: { sourceType: "", sourceId: "", viewConfig: { layout: "table" } } },
      table: { content: { rows: [["Col 1", "Col 2"], ["", ""]] }, props: {} },
      form: { content: {}, props: {} },
      button: { content: {}, props: { label: "Click me" } },
      equation: { content: "", props: {} },
      toggle: { content: { text: "Toggle", blocks: [] }, props: {} },
      callout: { content: "", props: { emoji: "💡" } },
    };
    const d = defaults[type] ?? { content: "", props: {} };
    const newBlock: SubBlock = { type, ...d };
    const newCols = columns.map((c, ci) => ci === colIdx ? { blocks: [...c.blocks, newBlock] } : c);
    save(newCols);
    setAddMenuCol(null);
  }, [columns, save]);

  const gridCols = ratioToGridCols(ratio);
  const availableRatios = RATIOS[String(columnCount)] ?? ["1:1"];

  return (
    <div className="py-1">
      {/* Settings bar */}
      {!readOnly && (
        <div className="flex items-center gap-2 mb-2">
          <div className="flex items-center gap-1 text-[11px] text-text-muted">
            {[2, 3, 4].map(n => (
              <button
                key={n}
                type="button"
                onClick={() => setColumnCount(n)}
                className={`w-6 h-6 rounded text-center transition-colors ${columnCount === n ? "bg-accent text-white" : "bg-surface-2 hover:bg-surface"}`}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="w-px h-4 bg-border" />
          <div className="flex items-center gap-1">
            {availableRatios.map(r => (
              <button
                key={r}
                type="button"
                onClick={() => save(columns, { ratio: r })}
                className={`px-2 py-0.5 text-[10px] rounded transition-colors ${ratio === r ? "bg-accent text-white" : "bg-surface-2 text-text-muted hover:bg-surface"}`}
                title={RATIO_LABELS[r] ?? r}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Columns grid */}
      <div className="grid gap-3" style={{ gridTemplateColumns: gridCols }}>
        {columns.map((col, colIdx) => (
          <div key={colIdx} className="border border-border rounded-lg bg-surface min-h-[80px] flex flex-col">
            {/* Column label */}
            <div className="px-3 py-1.5 border-b border-border bg-surface-2/50 flex items-center justify-between rounded-t-lg">
              <span className="text-[10px] text-text-muted font-medium uppercase tracking-wider">Col {colIdx + 1}</span>
              {!readOnly && col.blocks.length > 0 && (
                <span className="text-[10px] text-text-muted">{col.blocks.length} block{col.blocks.length > 1 ? "s" : ""}</span>
              )}
            </div>

            {/* Sub-blocks */}
            <div className="p-2.5 space-y-1.5 flex-1">
              {col.blocks.map((subBlock, blockIdx) => (
                <SubBlockEditor
                  key={blockIdx}
                  block={subBlock}
                  readOnly={readOnly}
                  onChange={b => updateBlock(colIdx, blockIdx, b)}
                  onDelete={() => deleteBlock(colIdx, blockIdx)}
                />
              ))}
            </div>

            {/* Add block button */}
            {!readOnly && (
              <div className="relative px-2.5 pb-2">
                <button
                  type="button"
                  onClick={() => setAddMenuCol(addMenuCol === colIdx ? null : colIdx)}
                  className="flex items-center gap-1 w-full justify-center py-1.5 text-[11px] text-text-muted hover:text-accent border border-dashed border-border rounded hover:border-accent/40 transition-colors"
                >
                  <Plus size={10} /> Add block
                </button>

                {addMenuCol === colIdx && (
                  <div className="absolute bottom-full left-0 right-0 mb-1 bg-surface border border-border rounded-lg shadow-lg z-20 p-1">
                    {SUB_BLOCK_TYPES.map(bt => (
                      <button
                        key={bt.type}
                        type="button"
                        onClick={() => addBlock(colIdx, bt.type)}
                        className="flex items-center gap-2 w-full px-2 py-1.5 text-xs text-text hover:bg-surface-2 rounded transition-colors"
                      >
                        <bt.icon size={12} className="text-text-muted" />
                        {bt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
