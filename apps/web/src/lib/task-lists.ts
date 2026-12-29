import type { QueryClient } from "@tanstack/react-query";
import type { NextTo } from "./dnd/dropPlace";

/**
 * A change shown before the server answered, in every loaded list of tasks (`["tasks", ...]`), and how to take it back
 * when it is refused. Taken back is only what this change wrote and nobody wrote over since: another change of the same
 * list that was accepted, or is still on its way, stays (spec 088). A copy of the whole list would undo it too.
 */
type Row = Record<string, unknown>;

const without = (list: Row[], taskId: string) => list.filter((row) => row["id"] !== taskId);

/** The fields of `written` that still stand in the row go back to what they were. */
function restored(row: Row, before: Row, written: Row): Row {
  const back: Row = { ...row };
  for (const field of Object.keys(written)) {
    if (Object.is(row[field], written[field])) back[field] = before[field];
  }
  return back;
}

/** Runs `change` for every loaded list and collects how to take it back. `change` answers nothing where it wrote nothing. */
function inEachList(qc: QueryClient, change: (key: readonly unknown[], rows: Row[]) => (() => void) | undefined): () => void {
  const undos: (() => void)[] = [];
  for (const [key, list] of qc.getQueriesData<unknown>({ queryKey: ["tasks"] })) {
    const undo = Array.isArray(list) ? change(key, list as Row[]) : undefined;
    if (undo) undos.push(undo);
  }
  return () => undos.forEach((undo) => undo());
}

/** Writes some fields of a task. Returns how to take them back. */
export function patchTaskInLists(qc: QueryClient, taskId: string, data: Row): () => void {
  return patchTasksInLists(qc, new Map([[taskId, data]]));
}

/** The same for several tasks at once, each with its own fields. */
export function patchTasksInLists(qc: QueryClient, changes: ReadonlyMap<string, Row>): () => void {
  const changeOf = (row: Row) => changes.get(row["id"] as string);
  return inEachList(qc, (key, rows) => {
    const before = new Map(rows.filter(changeOf).map((row) => [row["id"], row]));
    if (before.size === 0) return undefined;
    qc.setQueryData(key, rows.map((row) => (before.has(row["id"]) ? { ...row, ...changeOf(row) } : row)));
    return () =>
      qc.setQueryData<Row[]>(key, (now) =>
        now?.map((row) => {
          const [was, written] = [before.get(row["id"]), changeOf(row)];
          return was && written ? restored(row, was, written) : row;
        }),
      );
  });
}

/** Puts a task beside another one, in a section when one is given. Returns how to take it back. */
export function moveTaskInLists(
  qc: QueryClient,
  taskId: string,
  place: { sectionId?: string | null; subSectionId?: string | null },
  nextTo: NextTo | null,
): () => void {
  return inEachList(qc, (key, rows) => {
    const task = rows.find((row) => row["id"] === taskId);
    if (task === undefined) return undefined;
    const others = without(rows, taskId);
    const at = others.findIndex((row) => row["id"] === nextTo?.taskId);
    // The same number as its neighbour, and its place in the list decides: sorting leaves it there.
    const written: Row = {
      ...(place.sectionId !== undefined ? { sectionId: place.sectionId } : {}),
      ...(place.subSectionId !== undefined ? { subSectionId: place.subSectionId } : {}),
      ...(at >= 0 ? { sortOrder: others[at]?.["sortOrder"] } : {}),
    };
    others.splice(at < 0 ? others.length : nextTo?.side === "before" ? at : at + 1, 0, { ...task, ...written });
    qc.setQueryData(key, others);

    const from = rows.indexOf(task);
    const aboveId = rows[from - 1]?.["id"];
    return () =>
      qc.setQueryData<Row[]>(key, (now) => {
        const row = now?.find((one) => one["id"] === taskId);
        if (now === undefined || row === undefined) return now;
        const rest = without(now, taskId);
        const above = rest.findIndex((one) => one["id"] === aboveId);
        rest.splice(above < 0 ? Math.min(from, rest.length) : above + 1, 0, restored(row, task, written));
        return rest;
      });
  });
}
