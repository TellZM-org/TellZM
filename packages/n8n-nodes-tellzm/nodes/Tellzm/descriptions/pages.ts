import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["page"], ...(ops ? { operation: ops } : {}) },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: show(),
    default: "list",
    options: [
      { name: "Get", value: "get", action: "Get a page" },
      { name: "List", value: "list", action: "List pages" },
      { name: "Search", value: "search", action: "Search pages" },
      { name: "Create", value: "create", action: "Create a page" },
      { name: "Update", value: "update", action: "Update a page" },
      { name: "Delete", value: "delete", action: "Soft-delete a page" },
      { name: "Append Blocks", value: "appendBlocks", action: "Append blocks to a page" },
    ],
  },
  {
    displayName: "Page ID",
    name: "pageId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the page",
    displayOptions: show(["get", "update", "delete", "appendBlocks"]),
  },
  {
    displayName: "Search Query",
    name: "q",
    type: "string",
    required: true,
    default: "",
    description: "Text to search for",
    displayOptions: show(["search"]),
  },
  {
    displayName: "Include Blocks",
    name: "includeBlocks",
    type: "boolean",
    default: false,
    description: "Whether to include the full block tree in the response",
    displayOptions: show(["get"]),
  },
  {
    displayName: "Page Body (JSON)",
    name: "pageBody",
    type: "json",
    default: '{\n  "title": "",\n  "parentPageId": null\n}',
    required: true,
    description: "Page fields: title, parentPageId, icon, properties (object).",
    displayOptions: show(["create", "update"]),
  },
  {
    displayName: "Blocks (JSON Array)",
    name: "blocksJson",
    type: "json",
    default: "[]",
    required: true,
    description: 'Array of block objects to append, e.g. [{"type":"paragraph","content":"Hello"}]',
    displayOptions: show(["appendBlocks"]),
  },
];

async function get(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.read");
  const pageId = this.getNodeParameter("pageId", i) as string;
  const includeBlocks = this.getNodeParameter("includeBlocks", i, false) as boolean;
  const data = await mcpCall.call(this, includeBlocks ? "get_page_blocks" : "get_page", { pageId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function list(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.read");
  const data = await mcpCall.call(this, "list_pages", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((p) => ({
    json: p as unknown as Record<string, never>,
  }));
}

async function search(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.read");
  const q = this.getNodeParameter("q", i) as string;
  const data = await mcpCall.call(this, "search_pages", { query: q });
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((p) => ({
    json: p as unknown as Record<string, never>,
  }));
}

async function create(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.write");
  const body = this.getNodeParameter("pageBody", i) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "page.create");
  const data = await mcpCall.call(this, "create_page", body, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function update(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.write");
  const pageId = this.getNodeParameter("pageId", i) as string;
  const body = this.getNodeParameter("pageBody", i) as Record<string, unknown>;
  const data = await mcpCall.call(this, "update_page", { pageId, ...body });
  return [{ json: data as unknown as Record<string, never> }];
}

async function del(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.write");
  const pageId = this.getNodeParameter("pageId", i) as string;
  await mcpCall.call(this, "archive_page", { pageId });
  return [{ json: { ok: true, pageId, archived: true } }];
}

async function appendBlocks(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "pages.write");
  const pageId = this.getNodeParameter("pageId", i) as string;
  const blocks = this.getNodeParameter("blocksJson", i) as unknown;
  const data = await mcpCall.call(this, "append_blocks", { pageId, blocks });
  return [{ json: data as unknown as Record<string, never> }];
}

export const handlers = { get, list, search, create, update, "delete": del, appendBlocks };
