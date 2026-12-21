"use client";

/**
 * Client-side XLSX export for the project table view.
 *
 * Consumes the same in-memory state the table view already renders
 * (flattened tree, visible columns, typed cell values) and produces an
 * .xlsx file matching `specs/026-export-tasks-excel/contracts/xlsx-output.md`.
 *
 * ExcelJS is loaded lazily so the import only hits the network on the
 * first click — the baseline table page bundle stays untouched.
 */

import type { ProjectTreeNode } from "./project-tree";

export type ExportCell =
  | { type: "text"; value: string }
  | { type: "number"; value: number }
  | { type: "date"; value: Date }
  | { type: "empty" };

export type ExportColumn = {
  key: string;
  label: string;
  width: number;
};

export type ChecklistItemForExport = {
  id: string;
  title: string;
  isCompleted: boolean;
  mandatory?: boolean;
};

export type BuildWorkbookInput = {
  project: { id: string; name: string };
  nodes: ProjectTreeNode[];
  visibleColumns: ExportColumn[];
  getCellValue: (task: unknown, col: { key: string }) => ExportCell;
  hierarchyActive: boolean;
  /** Optional: when present, each task's checklist items are written as sub-rows
   *  beneath the task row. Returns an empty array (or undefined) for tasks with no items. */
  getChecklistItems?: (task: unknown) => ChecklistItemForExport[] | undefined;
};

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const SECTION_FILL = "FFE3DFFB";
const MILESTONE_FILL = "FFEDEBFB";
const HEADER_FILL = "FF242424";
const HEADER_FONT = "FFF2F2F0";
const SECTION_FONT = "FF1A1A1A";
const BORDER_COLOR = "FF2E2E2E";

function filenameFor(projectName: string): string {
  const safeBase = projectName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 60) || "project";
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${safeBase}-tasks-${yyyy}-${mm}-${dd}.xlsx`;
}

function triggerDownload(
  buffer: ArrayBuffer | Uint8Array,
  filename: string,
): void {
  // Copy into a plain ArrayBuffer so TypeScript's BlobPart typing is happy
  // regardless of whether ExcelJS handed us a Uint8Array or an ArrayBuffer.
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function indentTitle(title: string, depth: number): string {
  return `${"  ".repeat(Math.max(0, depth))}${title}`;
}

function titleFromSectionLike(data: unknown): string {
  if (data && typeof data === "object" && "name" in data) {
    const name = (data as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

type TaskLike = {
  id: string;
  title: string;
  parentTaskId?: string | null;
};

export async function exportTasksToXlsx(
  input: BuildWorkbookInput,
): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Tasks", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  // Header row: fixed leading columns, then visible columns with `title`
  // removed (column 2 handles the title itself).
  const visibleCols = input.visibleColumns.filter((c) => c.key !== "title");
  const headerLabels = ["#", "Title", ...visibleCols.map((c) => c.label)];
  sheet.addRow(headerLabels);

  // Style the header row
  const headerRow = sheet.getRow(1);
  headerRow.height = 22;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 11, color: { argb: HEADER_FONT } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: HEADER_FILL },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
  });

  // Column widths: leading code column, title column, then map from visible widths
  sheet.getColumn(1).width = 10;
  sheet.getColumn(2).width = 60;
  visibleCols.forEach((col, i) => {
    const colObj = sheet.getColumn(3 + i);
    // Pixel → char heuristic (~7 px per char), clamp to [10, 60]
    const chars = Math.round(col.width / 7);
    colObj.width = Math.min(Math.max(chars, 10), 60);
  });

  // Body: iterate render nodes
  for (const node of input.nodes) {
    if (node.kind !== "task") {
      // Section / milestone header row (hierarchy mode only; the caller guarantees
      // that `nodes` is flat when hierarchy is inactive).
      if (!input.hierarchyActive) continue;
      const name = titleFromSectionLike(node.data);
      const row = sheet.addRow([node.code, name]);
      row.outlineLevel = node.kind === "section" ? 0 : 1;
      const fill = node.kind === "section" ? SECTION_FILL : MILESTONE_FILL;
      row.eachCell((cell) => {
        cell.font = { bold: true, size: 11, color: { argb: SECTION_FONT } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: fill },
        };
        cell.border = {
          bottom: { style: "thin", color: { argb: BORDER_COLOR } },
        };
      });
      continue;
    }

    const task = node.data as TaskLike;
    const values: Array<string | number | Date | null> = [
      node.code,
      indentTitle(task.title, node.depth),
    ];
    for (const col of visibleCols) {
      const cell = input.getCellValue(task, col);
      if (cell.type === "empty") values.push(null);
      else values.push(cell.value as string | number | Date);
    }
    const row = sheet.addRow(values);

    // Apply date formatting to any date cells
    visibleCols.forEach((col, i) => {
      const cell = input.getCellValue(task, col);
      if (cell.type === "date") {
        const excelCell = row.getCell(3 + i);
        excelCell.numFmt = "yyyy-mm-dd";
      }
    });

    // Outline level: +1 for being under a section, +1 more if under a milestone,
    // plus the task's own nesting depth for sub-tasks.
    const taskOutlineLevel = input.hierarchyActive
      ? Math.max(1, node.depth)
      : 0;
    row.outlineLevel = taskOutlineLevel;

    // Optional: emit checklist items as sub-rows under the task row.
    if (input.getChecklistItems) {
      const items = input.getChecklistItems(task) ?? [];
      items.forEach((item, idx) => {
        const checkMark = item.isCompleted ? "☑" : "☐";
        const flag = item.mandatory ? " (mandatory)" : "";
        const code = `${node.code}.c${idx + 1}`;
        const title = `${"  ".repeat(Math.max(0, node.depth) + 1)}${checkMark} ${item.title}${flag}`;
        const itemRow = sheet.addRow([code, title, ...visibleCols.map(() => null)]);
        itemRow.outlineLevel = taskOutlineLevel + 1;
        itemRow.getCell(1).font = { italic: true, size: 10, color: { argb: "FF888884" } };
        itemRow.getCell(2).font = item.isCompleted
          ? { strike: true, size: 10, color: { argb: "FF888884" } }
          : { size: 10, color: { argb: "FF1A1A1A" } };
      });
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  triggerDownload(buffer, filenameFor(input.project.name));
}
