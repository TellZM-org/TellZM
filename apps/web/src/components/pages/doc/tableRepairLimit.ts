/**
 * A table the page format leaves short, in the editor (spec 079 T097 fix
 * rounds 3, 4 and 5: R2-5, N5, and A, B, C of round 5).
 *
 * The page format fills the short rows of a table with empty cells, but only
 * up to a limit for one table (`fillsShortRows` of `@axon/page-doc`) and up to
 * one budget for everything read together (`FILLER_BUDGET`); past either the
 * rows stay short, so small tables cannot grow into a million cells. Such a
 * table has places without a cell, and prosemirror-tables reads a missing
 * place as the table's first cell: whatever reads the table as a grid then
 * acts on cells the person never pointed at.
 *
 * So inside a table that has a place without a cell (`uneven`) nothing that
 * reads the grid runs, and a cell is a place for text like any other block:
 *
 * - the table extension's mouse, key, triple-click and paste handlers are not
 *   asked when the place is in such a table; ProseMirror's own then apply;
 * - no selection of cells stays there, however it came about;
 * - cells pasted there give their text to the cell of the cursor; cells
 *   dropped there do nothing;
 * - removing or replacing a selection that crosses a cell boundary there
 *   clears the selected text and keeps every cell and every row
 *   (`clearedAcross`);
 * - its commands on rows, columns and cells refuse there.
 *
 * The table extension fills a table when a change touches it. It sees the
 * page with every table it may not fill replaced by a block that is no table
 * (`forExtension`), so it works on every other table exactly as it does
 * alone. It may not fill a table that stays short by its own size
 * (`leftShort`), and in one round it fills no more than the page format's
 * budget, in the order of the page: one change can touch every table of a
 * page.
 *
 * Cells pasted into a table whose places are all filled go to the extension,
 * unless the page format would leave the pasted rows short or their spans pass
 * its limits: then their text is pasted (`asText`). Cells with a span that is no
 * finite number of at least 1 are pasted as their text anywhere (`oddSpans`).
 *
 * What a table misses is told from its cells (`missingPlaces`, `staysShort`),
 * never from its grid, which for such a table can be far larger than the table.
 */
import type { Command, RawCommands } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { EditorState, NodeSelection, Plugin, Selection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { CellSelection, fixTables, fixTablesKey, tableEditingKey } from "@tiptap/pm/tables";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { FILLER_BUDGET, MAX_COLSPAN, MAX_SPAN_PLACES, missingPlaces, rowReachAllowance, spanValue, staysShort } from "@axon/page-doc";
import type { CellSpans } from "@axon/page-doc";
import { isFromYjs } from "./remoteOrigin";

const isTable = (node: PMNode) => node.type.spec.tableRole === "table";

/** What a table misses: its places without a cell, and whether it stays short by its own size. */
type Places = { missing: number; short: boolean };

const places = new WeakMap<PMNode, Places>();

function placesOf(table: PMNode): Places {
  const known = places.get(table);
  if (known !== undefined) return known;
  const rows: CellSpans[][] = [];
  table.forEach((row) => {
    const cells: CellSpans[] = [];
    row.forEach((cell) => cells.push({ colspan: spanValue(cell.attrs.colspan), rowspan: spanValue(cell.attrs.rowspan) }));
    rows.push(cells);
  });
  const answer = { missing: missingPlaces(rows), short: staysShort(rows) };
  places.set(table, answer);
  return answer;
}

/** Whether this table stays short by its own size: the page format never fills it, and neither does the table extension. */
export function leftShort(table: PMNode): boolean {
  return placesOf(table).short;
}

/** Whether a place of this table has no cell now (left short for good, or for want of budget): then nothing reads it as a grid. */
export function uneven(table: PMNode): boolean {
  return placesOf(table).missing > 0;
}

/** The nearest table around this place, or null. */
function tableAround($pos: ResolvedPos): PMNode | null {
  for (let depth = $pos.depth; depth >= 0; depth--) if (isTable($pos.node(depth))) return $pos.node(depth);
  return null;
}

const inTable = ($pos: ResolvedPos) => tableAround($pos) !== null;

/** Whether the nearest table around this place has a place without a cell. */
export function inShortTable($pos: ResolvedPos): boolean {
  const table = tableAround($pos);
  return table !== null && uneven(table);
}

const fillable = new WeakMap<PMNode, number>();

/** The places the table extension would fill under this node: those of its tables that are short, but not for good. */
function toFill(node: PMNode): number {
  if (node.isLeaf || node.isTextblock) return 0;
  const known = fillable.get(node);
  if (known !== undefined) return known;
  let sum = isTable(node) && !leftShort(node) ? placesOf(node).missing : 0;
  node.forEach((child) => {
    sum += toFill(child);
  });
  fillable.set(node, sum);
  return sum;
}

const grids = new WeakMap<PMNode, PMNode>();

/**
 * The same page with every table the extension may not fill replaced by a
 * block of the same size that is no table (a quote holding its rows): what the
 * table extension may read. Every position is the same in both, and a node
 * without such a table is the same object, so the extension still sees what a
 * change left untouched.
 *
 * Without `round` only the tables that stay short for good are replaced. With
 * it, the tables it would fill take their places from the round's budget in
 * the order of the page, and one that asks for more than is left is replaced
 * too.
 */
function gridsOnly(node: PMNode, round: { left: number } | null = null): PMNode {
  if (node.isLeaf || node.isTextblock) return node;
  // With nothing to fill under it the answer is told by the node alone, and kept.
  const budget = round !== null && toFill(node) > 0 ? round : null;
  const known = budget === null ? grids.get(node) : undefined;
  if (known !== undefined) return known;
  let hidden = isTable(node) && leftShort(node);
  if (budget !== null && isTable(node) && !hidden) {
    const { missing } = placesOf(node);
    if (missing > budget.left) hidden = true;
    else budget.left -= missing;
  }
  const children: PMNode[] = [];
  let changed = false;
  node.forEach((child) => {
    const next = gridsOnly(child, budget);
    changed ||= next !== child;
    children.push(next);
  });
  const standIn = hidden ? (node.type.schema.nodes.blockquote ?? node.type.schema.topNodeType) : null;
  const result = standIn !== null ? standIn.create(null, Fragment.fromArray(children)) : changed ? node.copy(Fragment.fromArray(children)) : node;
  if (budget === null) grids.set(node, result);
  return result;
}

const rounds = new WeakMap<PMNode, PMNode>();

/**
 * The page as the table extension may read it in one round: it fills no more
 * places than the page format fills in one read of a page (`FILLER_BUDGET`).
 * On nearly every page nothing asks for that much, and only the tables that
 * stay short for good are kept from it.
 */
function forExtension(doc: PMNode): PMNode {
  if (toFill(doc) <= FILLER_BUDGET) return gridsOnly(doc);
  const known = rounds.get(doc);
  if (known !== undefined) return known;
  const result = gridsOnly(doc, { left: FILLER_BUDGET });
  rounds.set(doc, result);
  return result;
}

/** The steps, the mark and the selection of the extension's transaction on `forExtension`, put on the real page's. */
function replay(fix: Transaction, tr: Transaction): Transaction {
  for (const step of fix.steps) tr.step(step);
  if (fix.docChanged) tr.setMeta(fixTablesKey, { fixTables: true });
  if (fix.selectionSet) tr.setSelection(fix.selection.getBookmark().resolve(tr.doc));
  return tr;
}

/** Whether the selection is of cells, of a cell or of a row: what only a grid can hold. */
function ofCells(selection: Selection): boolean {
  if (selection instanceof CellSelection) return true;
  return selection instanceof NodeSelection && /^(cell|header_cell|row)$/.test(String(selection.node.type.spec.tableRole));
}

/** Whether a node is a table, a row or a cell, or holds one. */
function holdsCells(node: PMNode): boolean {
  if (node.type.spec.tableRole !== undefined) return true;
  let found = false;
  node.descendants((child) => {
    found ||= child.type.spec.tableRole !== undefined;
    return !found;
  });
  return found;
}

/**
 * The pieces of text under a pasted slice's tables, rows and cells, as blocks
 * of a cell; null when it holds none. With `deep`, also the tables inside the
 * slice's other blocks (a list, a quote) give their text: a block whose own
 * content cannot take those pieces gives them in its place.
 */
function textOfCells(slice: Slice, deep = false): Slice | null {
  let cells = false;
  const read = (content: Fragment): PMNode[] => {
    const blocks: PMNode[] = [];
    content.forEach((node) => {
      if (node.type.spec.tableRole !== undefined) {
        cells = true;
        blocks.push(...read(node.content));
      } else if (deep && !node.isTextblock && holdsCells(node)) {
        const inner = Fragment.fromArray(read(node.content));
        if (node.type.validContent(inner)) blocks.push(node.copy(inner));
        else blocks.push(...inner.content);
      } else blocks.push(node);
    });
    return blocks;
  };
  const blocks = read(slice.content);
  if (!cells) return null;
  // An empty cell brings an empty paragraph: nothing to put in.
  const full = blocks.filter((block) => !(block.isTextblock && block.content.size === 0));
  const open = (block: PMNode | undefined) => (block !== undefined && block.isTextblock ? 1 : 0);
  return new Slice(Fragment.fromArray(full), open(full[0]), open(full[full.length - 1]));
}

/**
 * Whether a span is one the table extension can pad with: a finite number of at
 * least 1. It pads with the value as it is, so `rowspan="1e5"` adds 100,000 rows
 * and `colspan="-10000000"` ten million cells, where the page format reads both
 * as 1 (spec 079 T103).
 */
function goodSpan(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 1;
}

/** Whether any cell anywhere in a pasted slice has a span that is no finite number of at least 1. */
function oddSpans(slice: Slice): boolean {
  let odd = false;
  slice.content.descendants((node) => {
    const role: unknown = node.type.spec.tableRole;
    if ((role === "cell" || role === "header_cell") && !(goodSpan(node.attrs.colspan) && goodSpan(node.attrs.rowspan))) odd = true;
    return !odd;
  });
  return odd;
}

/** A pasted cell's span as the extension's padding counts it: as the page format reads it (`spanValue`), and never less than the number itself. */
function pastedSpan(value: unknown): number {
  if (typeof value === "number" && value > 1 && !Number.isInteger(value)) return Number.isFinite(value) ? Math.ceil(value) : Number.MAX_SAFE_INTEGER;
  return spanValue(value);
}

/** The rows of cells a pasted slice holds, found as the table extension finds them (its `pastedCells`); null when it holds none. */
function pastedRows(slice: Slice): CellSpans[][] | null {
  let { content, openStart, openEnd } = slice;
  while (content.childCount === 1 && ((openStart > 0 && openEnd > 0) || content.child(0).type.spec.tableRole === "table")) {
    openStart--;
    openEnd--;
    content = content.child(0).content;
  }
  if (content.childCount === 0) return null;
  const spans = (cells: Fragment) => {
    const out: CellSpans[] = [];
    cells.forEach((cell) => out.push({ colspan: pastedSpan(cell.attrs.colspan), rowspan: pastedSpan(cell.attrs.rowspan) }));
    return out;
  };
  const role: unknown = content.child(0).type.spec.tableRole;
  if (role === "cell" || role === "header_cell") return [spans(content)];
  if (role !== "row") return null;
  const rows: CellSpans[][] = [];
  content.forEach((row) => rows.push(spans(row.content)));
  return rows;
}

/**
 * Whether pasted cells go into a table as their text: the page format would
 * leave their rows short, or their spans pass its limits. The table extension
 * pads pasted rows to the widest, and adds a row for every row a cell reaches
 * down, with no limit of its own: 500 cells became 63,000, and one cell
 * reaching 100,000 rows ended the page.
 */
function asText(slice: Slice): boolean {
  const rows = pastedRows(slice);
  if (rows === null) return false;
  let cells = 0;
  let reach = 0;
  let covered = 0;
  let height = rows.length;
  for (const [r, row] of rows.entries()) {
    for (const { colspan, rowspan } of row) {
      if (colspan > MAX_COLSPAN) return true;
      cells++;
      reach += rowspan - 1;
      covered += colspan * rowspan - 1;
      height = Math.max(height, r + rowspan);
    }
  }
  if (covered > MAX_SPAN_PLACES || reach > rowReachAllowance(cells, rows.length)) return true;
  // The extension adds the rows a cell reaches below the last pasted one, and fills those too.
  return staysShort(rows.concat(Array.from({ length: height - rows.length }, (): CellSpans[] => [])));
}

/** The first table with a place without a cell around `$pos`, from the outside in, that does not hold `other` in the same cell: where it starts and ends, or null. */
function crossedAround($pos: ResolvedPos, other: number): { start: number; end: number } | null {
  const $other = $pos.doc.resolve(other);
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (!isTable(node) || !uneven(node)) continue;
    const start = $pos.before(depth);
    const end = $pos.after(depth);
    // A table's cells are two levels below it.
    const mine = $pos.depth >= depth + 2 ? $pos.before(depth + 2) : -1;
    const theirs = other > start && other < end && $other.depth >= depth + 2 ? $other.before(depth + 2) : -1;
    if (mine !== theirs) return { start, end };
  }
  return null;
}

/** The selected text of every text block between `from` and `to` removed; the blocks, and with them every cell and every row, stay. */
function clearText(tr: Transaction, from: number, to: number): void {
  const parts: Array<[number, number]> = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const start = Math.max(from, pos + 1);
    const end = Math.min(to, pos + node.nodeSize - 1);
    if (start < end) parts.push([start, end]);
    return false;
  });
  // The last first, so that the places before it stay where they are.
  for (const [start, end] of parts.reverse()) tr.delete(start, end);
}

/**
 * The selection removed, where it crosses a cell boundary of a table that has
 * a place without a cell: in that table only the selected text goes, and every
 * cell and every row stays (the editor's own removal joins what is left of the
 * two ends, and the cells between go with their rows). What is selected
 * outside such a table goes as ever, a table wholly selected with it. One
 * transaction, so one undo; the cursor is where the selection began. Null when
 * the selection crosses no such boundary: then removing it is the editor's.
 */
function clearedAcross(state: EditorState): Transaction | null {
  const { $from, $to, from, to, empty } = state.selection;
  if (empty) return null;
  const first = crossedAround($from, to);
  const last = crossedAround($to, from);
  if (first === null && last === null) return null;
  const tr = state.tr;
  if (first !== null && to < first.end) clearText(tr, from, to);
  else {
    // From the end of the page backwards, so that the places before stay where they are.
    if (last !== null) clearText(tr, last.start, to);
    const start = first === null ? from : first.end;
    const end = last === null ? to : last.start;
    if (start < end) tr.delete(start, end);
    if (first !== null) clearText(tr, from, first.end);
  }
  return tr.setSelection(Selection.near(tr.doc.resolve(from), 1)).scrollIntoView();
}

/** Removes the selection as `clearedAcross` does, with `more` done in the same transaction; false when that is not this file's to do. */
function clearAcross(view: EditorView, more: (tr: Transaction) => Transaction = (tr) => tr): boolean {
  const tr = clearedAcross(view.state);
  if (tr === null) return false;
  view.dispatch(more(tr));
  return true;
}

/**
 * Whether this key removes or replaces what is selected: Delete, Backspace and Enter with any modifier, and a Mac's
 * other spellings of the first two, Ctrl+H, Ctrl+D and Alt+D (Alt changes the character, so the key's place is read).
 */
function removes(event: KeyboardEvent): boolean {
  if (event.key === "Delete" || event.key === "Backspace" || event.key === "Enter") return true;
  if (event.metaKey || event.ctrlKey === event.altKey) return false;
  const letter = event.altKey ? event.code : `Key${event.key.toUpperCase()}`;
  if (letter !== "KeyD" && !(event.ctrlKey && letter === "KeyH")) return false;
  return typeof navigator !== "undefined" && /Mac|iP(hone|[oa]d)/.test(navigator.platform);
}

/** The table extension's editing plugin, kept out of every table that has a place without a cell. */
export function leaveShortTablesAlone(plugin: Plugin): Plugin {
  const { appendTransaction: append, props } = plugin.spec;
  if (append === undefined || props === undefined) return plugin;
  const mousedown = props.handleDOMEvents?.mousedown;
  return new Plugin({
    ...plugin.spec,
    // A selection of cells cannot follow its table into being short for good (mapping it reads the grid): the cursor does.
    filterTransaction(tr, state) {
      const { selection } = state;
      if (selection instanceof CellSelection && tr.docChanged && !tr.selectionSet) {
        const $cell = tr.doc.resolve(tr.mapping.map(selection.$anchorCell.pos));
        const table = tableAround($cell);
        if (table !== null && leftShort(table)) tr.setSelection(Selection.near($cell, 1));
      }
      return true;
    },
    appendTransaction(transactions, oldState, state) {
      const doc = forExtension(state.doc);
      const { selection } = state;
      let tr: Transaction | null | undefined;
      // A change from the shared document is never repaired here: it was repaired where it was made, and a
      // repair here would be written back by every client that received it (spec 079 Phase 7, trap 3).
      if (transactions.some(isFromYjs)) tr = undefined;
      else if (doc === state.doc) tr = append.call(plugin, transactions, oldState, state);
      else {
        // Whether the nearest table around a place is one the extension sees.
        const seenAt = (pos: number) => {
          const $pos = state.doc.resolve(pos);
          for (let depth = $pos.depth; depth >= 0; depth--) if (isTable($pos.node(depth))) return isTable(doc.resolve(pos).node(depth));
          return true;
        };
        // A selection in a table kept from the extension is not the extension's to normalize: it gets the page without one.
        const inside = !seenAt(selection.anchor) || !seenAt(selection.head);
        const seen = EditorState.create({ doc, selection: inside ? undefined : selection.getBookmark().resolve(doc) });
        const fix = append.call(plugin, transactions, EditorState.create({ doc: forExtension(oldState.doc) }), seen);
        tr = fix === null || fix === undefined ? undefined : replay(fix, state.tr);
      }
      // No selection of cells stays in a table that still has a place without a cell: the cursor does.
      const set = tr !== null && tr !== undefined && tr.selectionSet;
      const chosen = set && tr ? tr.selection : selection;
      if (ofCells(chosen)) {
        const $at = (tr?.doc ?? state.doc).resolve(tr && !set ? tr.mapping.map(chosen.from) : chosen.from);
        const table = tableAround($at);
        if (table !== null && uneven(table)) tr = (tr ?? state.tr).setSelection(Selection.near($at, 1));
      }
      return tr;
    },
    props: {
      ...props,
      handleKeyDown(view, event) {
        if (removes(event) && clearAcross(view)) return true;
        if (inShortTable(view.state.selection.$head)) return false;
        return props.handleKeyDown?.call(this, view, event);
      },
      handleTextInput(view, _from, _to, text) {
        return clearAcross(view, (tr) => tr.insertText(text));
      },
      handleTripleClick(view, pos, event) {
        if (inShortTable(view.state.doc.resolve(pos))) return false;
        return props.handleTripleClick?.call(this, view, pos, event);
      },
      handlePaste(view, event, slice) {
        const { state } = view;
        const put = (tr: Transaction, content: Slice) =>
          view.dispatch((content.size > 0 ? tr.replaceSelection(content) : tr).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
        // Cells with a span the extension cannot pad with are pasted as their text, wherever they go (T103).
        const odd = oddSpans(slice);
        // Over a selection that crosses cells of such a table: its text goes, and what is pasted goes to the cursor, cells as their text.
        const cleared = clearedAcross(state);
        if (cleared !== null) {
          put(cleared, textOfCells(slice, odd) ?? slice);
          return true;
        }
        if (odd) {
          put(state.tr, textOfCells(slice, true) ?? slice);
          return true;
        }
        const { $head } = state.selection;
        if (!inShortTable($head) && !(inTable($head) && asText(slice))) return props.handlePaste?.call(this, view, event, slice);
        const text = textOfCells(slice);
        if (text === null) return false;
        // Empty cells bring nothing.
        if (text.size > 0) put(state.tr, text);
        return true;
      },
      handleDrop(view, event, slice, moved) {
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at === null) return false;
        if (inShortTable(view.state.doc.resolve(at.pos)) && textOfCells(slice) !== null) return true;
        // The dragged selection, moved: where it came from only its text goes; it arrives where the editor's own drop puts it.
        const tr = moved ? clearedAcross(view.state) : null;
        if (tr === null) return false;
        const pos = tr.mapping.map(dropPoint(view.state.doc, at.pos, slice) ?? at.pos);
        tr.replaceRange(pos, pos, slice);
        let end = pos;
        tr.mapping.maps[tr.mapping.maps.length - 1]?.forEach((_from, _to, _start, newEnd) => {
          end = newEnd;
        });
        view.focus();
        view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(end), -1)).setMeta("uiEvent", "drop"));
        return true;
      },
      handleDOMEvents: {
        ...props.handleDOMEvents,
        // As the editor's own cut: the selection goes on the clipboard, then only its text goes from the page.
        cut(view, event) {
          const tr = clearedAcross(view.state);
          if (tr === null) return false;
          const data = event.clipboardData;
          if (data) {
            const { dom, text } = view.serializeForClipboard(view.state.selection.content());
            data.clearData();
            data.setData("text/html", dom.innerHTML);
            data.setData("text/plain", text);
            view.dispatch(tr.setMeta("uiEvent", "cut"));
          }
          event.preventDefault();
          return true;
        },
        // An input method writes over the selection in the page's HTML, where none of these rules is asked: the text goes first.
        compositionstart(view) {
          clearAcross(view);
          return false;
        },
        mousedown(view, event) {
          const { $anchor } = view.state.selection;
          const target = event.target;
          // The extension starts from the selection's cell on a shift-click out of a table, else from the cell under the pointer.
          const started = event.shiftKey && inTable($anchor) ? $anchor : target instanceof Node && view.dom.contains(target) ? view.state.doc.resolve(view.posAtDOM(target, 0)) : null;
          if (started !== null && inShortTable(started)) return;
          return mousedown?.call(this, view, event);
        },
      },
    },
  });
}

/** Whether `plugin` is the table extension's editing plugin. */
export function isTableEditing(plugin: Plugin): boolean {
  return plugin.spec.key === tableEditingKey;
}

/** The table extension's commands that read no grid: they work in every table. */
const NO_GRID: ReadonlySet<string> = new Set(["insertTable", "deleteTable", "goToNextCell", "goToPreviousCell", "setCellAttribute"]);

/**
 * The table extension's commands, kept out of every table that has a place
 * without a cell: there each refuses, but those that read no grid. `fixTables`
 * repairs the tables the extension may fill, and `setCellSelection` selects
 * cells in the tables that miss none.
 */
export function commandsOutsideShortTables(commands: Partial<RawCommands>): Partial<RawCommands> {
  const guarded = Object.entries<(...args: never[]) => Command>(commands).map(([name, make]): [string, (...args: never[]) => Command] => {
    if (NO_GRID.has(name)) return [name, make];
    return [
      name,
      (...args: never[]) =>
        (context) => {
          const { tr, dispatch } = context;
          if (name === "fixTables") {
            const fix = dispatch === undefined ? undefined : fixTables(EditorState.create({ doc: forExtension(tr.doc) }));
            if (fix !== undefined) replay(fix, tr);
            return true;
          }
          const [position] = args as ReadonlyArray<{ anchorCell?: unknown } | undefined>;
          const at = name === "setCellSelection" && typeof position?.anchorCell === "number" ? tr.doc.resolve(position.anchorCell) : tr.selection.$head;
          if (inShortTable(at)) return false;
          return make(...args)(context);
        },
    ];
  });
  return Object.fromEntries(guarded);
}
