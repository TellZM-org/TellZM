type Rec = Record<string, unknown>;

/**
 * Attributes the schema fills in that Task 2 never writes into stored content:
 * what the editor owns and the defaults of the list and table nodes. A value
 * equal to the one listed is dropped; any other value is kept. Read by the one
 * write form (`stored-form.ts`) and by nothing else: the conversion into
 * storage and the normaliser both write through it (Task 10 fix round 4).
 */
const SCHEMA_DEFAULTS: ReadonlyMap<string, Readonly<Rec>> = new Map([
  ["*", { blockId: null, dir: "auto", props: null }],
  ["orderedList", { start: 1, type: null }],
  ["tableCell", { colspan: 1, rowspan: 1, colwidth: null }],
  ["tableHeader", { colspan: 1, rowspan: 1, colwidth: null }],
]);

export function isSchemaDefault(nodeType: string, key: string, value: unknown): boolean {
  for (const table of [SCHEMA_DEFAULTS.get("*"), SCHEMA_DEFAULTS.get(nodeType)]) {
    if (table && Object.hasOwn(table, key) && table[key] === value) return true;
  }
  return false;
}
