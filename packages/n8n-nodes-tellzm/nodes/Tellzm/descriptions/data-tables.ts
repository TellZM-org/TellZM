import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["dataTable"], ...(ops ? { operation: ops } : {}) },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: show(),
    default: "listTables",
    options: [
      { name: "List Tables", value: "listTables", action: "List tables" },
      { name: "Get Table", value: "getTable", action: "Get table" },
      { name: "List Records", value: "listRecords", action: "List records" },
      { name: "Get Record", value: "getRecord", action: "Get record" },
      { name: "Create Record", value: "createRecord", action: "Create a record" },
      { name: "Update Record", value: "updateRecord", action: "Update a record" },
      { name: "Upsert Record", value: "upsertRecord", action: "Upsert by primary field" },
      { name: "Delete Record", value: "deleteRecord", action: "Delete a record" },
      { name: "Bulk Records", value: "bulkRecords", action: "Bulk upsert / delete records" },
    ],
  },
  {
    displayName: "Table ID",
    name: "tableId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the data table",
    displayOptions: show([
      "getTable", "listRecords", "getRecord", "createRecord", "updateRecord",
      "upsertRecord", "deleteRecord", "bulkRecords",
    ]),
  },
  {
    displayName: "Record ID",
    name: "recordId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the record",
    displayOptions: show(["getRecord", "updateRecord", "deleteRecord"]),
  },
  {
    displayName: "Record Values (JSON)",
    name: "recordValues",
    type: "json",
    default: "{}",
    required: true,
    description: "Object mapping field keys to values",
    displayOptions: show(["createRecord", "updateRecord", "upsertRecord"]),
  },
  {
    displayName: "Upsert Key Field",
    name: "upsertKeyField",
    type: "string",
    required: true,
    default: "",
    description: "Field name used to look up the existing record (must be unique)",
    displayOptions: show(["upsertRecord"]),
  },
  {
    displayName: "Bulk Operations (JSON Array)",
    name: "bulkOps",
    type: "json",
    default: "[]",
    required: true,
    description: 'Array of operations: [{ op: "create" | "update" | "delete", id?, values? }]',
    displayOptions: show(["bulkRecords"]),
  },
];

async function listTables(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.read");
  const data = await mcpCall.call(this, "list_base_tables", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((t) => ({
    json: t as unknown as Record<string, never>,
  }));
}

async function getTable(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.read");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const data = await mcpCall.call(this, "get_base_table", { tableId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function listRecords(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.read");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const data = await mcpCall.call(this, "list_base_records", { tableId });
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((r) => ({
    json: r as unknown as Record<string, never>,
  }));
}

async function getRecord(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.read");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const recordId = this.getNodeParameter("recordId", i) as string;
  const data = await mcpCall.call(this, "get_base_record", { tableId, recordId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function createRecord(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.write");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const values = this.getNodeParameter("recordValues", i) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "record.create");
  const data = await mcpCall.call(this, "create_base_record", { tableId, values }, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function updateRecord(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.write");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const recordId = this.getNodeParameter("recordId", i) as string;
  const values = this.getNodeParameter("recordValues", i) as Record<string, unknown>;
  const data = await mcpCall.call(this, "update_base_record", { tableId, recordId, values });
  return [{ json: data as unknown as Record<string, never> }];
}

async function upsertRecord(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.write");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const values = this.getNodeParameter("recordValues", i) as Record<string, unknown>;
  const keyField = this.getNodeParameter("keyField", i, "") as string;
  const args: Record<string, unknown> = { tableId, values };
  if (keyField) args.keyField = keyField;
  const data = await mcpCall.call(this, "upsert_base_record", args);
  return [{ json: data as unknown as Record<string, never> }];
}

async function deleteRecord(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.write");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const recordId = this.getNodeParameter("recordId", i) as string;
  await mcpCall.call(this, "delete_base_record", { tableId, recordId });
  return [{ json: { ok: true, tableId, recordId, deleted: true } }];
}

async function bulkRecords(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "base.write");
  const tableId = this.getNodeParameter("tableId", i) as string;
  const operations = this.getNodeParameter("bulkOperations", i) as unknown;
  const data = await mcpCall.call(this, "bulk_records", { tableId, operations });
  return [{ json: data as unknown as Record<string, never> }];
}

export const handlers = { listTables, getTable, listRecords, getRecord, createRecord, updateRecord, upsertRecord, deleteRecord, bulkRecords };
