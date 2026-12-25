/**
 * MCP tools for Pages (features 045-046).
 *
 * Read scope: list_pages, get_page, get_page_fingerprints, get_page_blocks, search_pages,
 *   list_page_backlinks, list_page_comments, list_page_templates, get_template_variables.
 * Write scope: CRUD pages/blocks, templates, embeds, comments.
 */
import {
  ISLAND_BLOCK_TYPES,
  TEXT_BLOCK_TYPES,
  blockInlineMarkdown,
  normalizeBlock,
  type StoredBlock,
} from "@axon/page-doc";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import { BLOCK_LOAD_ORDER } from "../../page/block-order.js";
import * as pageService from "../../page/page.service.js";
import * as blockService from "../../page/page-block.service.js";
import * as searchService from "../../page/page-search.service.js";
import * as commentService from "../../page/page-comment.service.js";
import * as templateService from "../../page/page-template.service.js";
import * as instantiateService from "../../page/page-instantiate.service.js";
import * as galleryService from "../../page/page-gallery.service.js";
import * as fingerprintService from "../../page/page-fingerprint.service.js";
import { listBacklinks } from "../../page/page-backlink.service.js";
import { actionProjectRefusal } from "../../page/page-place.js";
import { assertNotGuest, assertPageAllows, assertPageOpens, assertProjectInWorkspace, type PageNeed } from "./tenancy.js";
import type { ToolDefinition, ToolContext } from "./types.js";
import { stringArg, numberArg, boolArg, stringArrayArg } from "./types.js";
import { McpServiceError, throwMcpIfPlanError } from "../errors.js";

function svcUnwrap<T>(result: { data: T } | { error: string; message: string }): T {
  throwMcpIfPlanError(result);
  if ("error" in result) {
    // On the page, not stored yet: the assistant must not send it again (spec 079 R-D15).
    if (result.error === PAGE_WRITE_PENDING) throw new McpServiceError("PAGE_WRITE_PENDING", result.message);
    if (result.error === "VALIDATION_ERROR") throw new McpServiceError("VALIDATION", result.message);
    throw new Error(result.message);
  }
  return result.data;
}

const BLOCK_TYPE_MAP: Record<string, string> = {
  bullet_list_item: "bulletListItem", bulleted_list: "bulletListItem", bullet_list: "bulletListItem",
  numbered_list_item: "numberedListItem", ordered_list_item: "numberedListItem", ordered_list: "numberedListItem",
  check_list_item: "checkListItem", todo: "checkListItem", todo_item: "checkListItem", checklist: "checkListItem",
  code_block: "codeBlock", code: "codeBlock",
  table_of_contents: "tableOfContents", toc: "tableOfContents",
  column_list: "columnList", columns: "columnList",
  page_mention: "pageMention", task_mention: "taskMention",
};

function normalizeBlockType(type: string): string {
  return BLOCK_TYPE_MAP[type] ?? type;
}

function normalizeBlocks(blocks: unknown[]): unknown[] {
  return blocks.map((b: any) => {
    const type = normalizeBlockType(b.type ?? "paragraph");
    let content = b.content;

    // If content is missing, try common alternative field names
    if (content === undefined || content === null) {
      if (b.text !== undefined) content = b.text;
      else if (b.value !== undefined) content = b.value;
      else if (b.body !== undefined) content = b.body;
    }

    // If content is a plain string, wrap in {text: ...} for consistency
    if (typeof content === "string") {
      content = { text: content };
    }

    return { ...b, type, content: content ?? {} };
  });
}

// ─── Reading block content (spec 079) ───────────────────────────────

type ReadFormat = "text" | "rich";

const FORMAT_DESCRIPTION =
  'text (default): a text block\'s content is {text} in inline Markdown (a check row is {text, checked}), the form update_block and the insert tools take, with no ## or - prefix; a block that cannot be written as one text without losing content (a toggle, a table, columns, a mention or link that has no Markdown spelling) comes back as its document node with contentFormat "rich". rich: every text block as its document node, with contentFormat "rich". Blocks that are one unit (embeds, forms, whiteboards, mentions as blocks ...) are always returned as stored.';

const FORMAT_PROPERTY = {
  type: "string",
  enum: ["text", "rich"],
  description: FORMAT_DESCRIPTION,
};

const FORMAT_NOTE =
  ' Text blocks are returned as {text} in inline Markdown by default; a check row is {text, checked}; a block that cannot be one text comes back as a document node with contentFormat "rich", and format "rich" returns every text block that way. The Markdown is text, not safe to set as HTML: escape it, or render it with a Markdown renderer that escapes HTML.';

function formatArg(args: Record<string, unknown>): ReadFormat {
  const raw = args["format"];
  if (raw === undefined || raw === null) return "text";
  if (raw === "text" || raw === "rich") return raw;
  throw new Error("format must be 'text' or 'rich'");
}

type ReadableRow = { id: string; type: string; content: unknown; props: unknown; direction?: string };

/** Whether the first item of a check row is checked. */
function firstItemChecked(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const items = (node as { content?: unknown }).content;
  const item: unknown = Array.isArray(items) ? items[0] : undefined;
  const attrs = typeof item === "object" && item !== null ? (item as { attrs?: unknown }).attrs : undefined;
  return typeof attrs === "object" && attrs !== null && (attrs as { checked?: unknown }).checked === true;
}

/**
 * The `content` and `props` an assistant reads for a stored row, in any stored
 * shape. An island is returned exactly as stored. In `text` format a text block
 * is `{text}` when the whole block can be written as one text (a check row also
 * carries `checked`), else its canonical content and props with
 * `contentFormat: "rich"`; `rich` always returns the canonical form.
 */
function readableContent(row: ReadableRow, format: ReadFormat): { content: unknown; props: unknown; contentFormat?: "rich" } {
  const stored: StoredBlock = { id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction };
  const canonical = normalizeBlock(stored);
  if (!TEXT_BLOCK_TYPES.has(canonical.type) || ISLAND_BLOCK_TYPES.has(canonical.type)) {
    return { content: row.content, props: row.props };
  }
  if (format === "text") {
    const text = blockInlineMarkdown(stored);
    if (text !== null) {
      return {
        content: canonical.type === "checkListItem" ? { text, checked: firstItemChecked(canonical.content) } : { text },
        props: row.props,
      };
    }
  }
  return { content: canonical.content, props: canonical.props, contentFormat: "rich" };
}

// ─── Tenancy guards (cross-workspace isolation) ─────────────────────
// An MCP connection is scoped to exactly one workspace
// (ctx.connection.workspaceId), but the page services fetch by id with NO
// workspace predicate. Every handler that accepts a caller-supplied page /
// block / comment id MUST call the matching guard before it reads or mutates,
// so a connection for workspace A cannot touch workspace B's data by id. A miss
// is reported as "not found" — byte-identical to a genuinely absent id — so the
// guard never discloses that an id exists in another workspace. classify() in
// mcp-server.ts maps an Error whose message contains "not found" to NOT_FOUND.

// Within the workspace the person must be able to read the page: a page of a closed project is "not found" too
// (spec 086). Archived pages pass, because tools list and restore them. A tool that writes needs the right to edit the
// page; the few that need less say so.

async function assertPageInWorkspace(ctx: ToolContext, pageId: string | undefined, need?: PageNeed): Promise<void> {
  await assertPageAllows(ctx, pageId, "Page not found", need);
}

/** The block must be of the page the call names: a version of that page is saved afterwards (mcp-versioned-tools). */
async function assertBlockInWorkspace(ctx: ToolContext, blockId: string | undefined, pageId: string | undefined): Promise<void> {
  const found = blockId
    ? await ctx.prisma.pageBlock.findUnique({ where: { id: blockId }, select: { pageId: true } })
    : null;
  const blockPageId = pageId === undefined || pageId === found?.pageId ? found?.pageId : null;
  await assertPageOpens(ctx, blockPageId, "Block not found"); // not on an archived page
  await assertPageAllows(ctx, blockPageId, "Block not found");
}

async function assertCommentInWorkspace(ctx: ToolContext, commentId: string | undefined): Promise<void> {
  const found = commentId
    ? await ctx.prisma.pageComment.findFirst({ where: { id: commentId, deletedAt: null }, select: { pageId: true } })
    : null;
  await assertPageOpens(ctx, found?.pageId, "Comment not found");
  await assertPageAllows(ctx, found?.pageId, "Comment not found", "comment");
}

// A template is visible to this connection iff it belongs to the caller's
// workspace OR it is a published public template — the exact predicate
// listTemplates() uses. Otherwise another workspace's private template (the
// default `visibility: "workspace"`) could be read by id. Reported as "not
// found" so a private template's existence never leaks across tenants.
async function assertTemplateVisible(ctx: ToolContext, templateId: string | undefined): Promise<void> {
  if (!templateId) throw new Error("Template not found");
  const found = await ctx.prisma.pageTemplate.findFirst({
    where: {
      id: templateId,
      deletedAt: null,
      OR: [
        { workspaceId: ctx.connection.workspaceId },
        { visibility: "public", status: "published" },
      ],
    },
    select: { id: true },
  });
  if (!found) throw new Error("Template not found");
}

export function getPageTools(): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    // ─── READ ────────────────────────────────────────────────

    {
      name: "list_pages",
      description:
        "List pages in the workspace with optional filtering by space, project, parent page, or status. Supports cursor-based pagination.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          spaceId: { type: "string", description: "Filter by space ID" },
          projectId: { type: "string", description: "Filter by project ID" },
          parentPageId: { type: "string", description: "Filter by parent page ID (pass null for root pages)" },
          status: { type: "string", description: "Filter by status (draft, published, archived)" },
          limit: { type: "number", description: "Max results (default 50, max 200)" },
          cursor: { type: "string", description: "Cursor for pagination" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const result = await pageService.listPages(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          {
            spaceId: stringArg(args, "spaceId"),
            projectId: stringArg(args, "projectId"),
            parentPageId: stringArg(args, "parentPageId") ?? undefined,
            status: stringArg(args, "status"),
            limit: numberArg(args, "limit"),
            cursor: stringArg(args, "cursor"),
          },
        );
        return svcUnwrap(result);
      },
    },

    {
      name: "get_page",
      description:
        "Get a page by ID with its full block tree, owner info, and metadata." + FORMAT_NOTE,
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          format: FORMAT_PROPERTY,
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        const format = formatArg(args);
        await assertPageInWorkspace(ctx, pageId);
        const page = svcUnwrap(await pageService.getPage(ctx.prisma, pageId, ctx.connection.userId));
        if (page.blocks === undefined) return page;
        return { ...page, blocks: page.blocks.map((b) => ({ ...b, ...readableContent(b, format) })) };
      },
    },

    {
      name: "get_page_fingerprints",
      description:
        "Get a short content fingerprint for up to 50 pages in one call, without their blocks. The fingerprint changes whenever a page or any of its blocks is created, edited, moved or deleted. Use it to check whether a locally kept summary of a page is still current before calling get_page. A page that does not exist, was deleted or is in another workspace comes back as { pageId, missing: true }.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          pageIds: {
            type: "array",
            items: { type: "string" },
            description: "Page IDs to fingerprint (1 to 50)",
          },
        },
        required: ["pageIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageIds = stringArrayArg(args, "pageIds");
        if (!pageIds) throw new Error("pageIds is required");
        return svcUnwrap(
          await fingerprintService.getPageFingerprints(
            ctx.prisma,
            ctx.connection.workspaceId,
            ctx.connection.userId,
            pageIds,
          ),
        );
      },
    },

    {
      name: "get_page_blocks",
      description:
        "Get all blocks for a page ordered by position. Use this when you only need the block tree without page metadata." + FORMAT_NOTE,
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          format: FORMAT_PROPERTY,
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        const format = formatArg(args);
        await assertPageInWorkspace(ctx, pageId);
        const blocks = await ctx.prisma.pageBlock.findMany({
          where: { pageId },
          orderBy: BLOCK_LOAD_ORDER,
        });
        return { blocks: blocks.map((b) => ({ ...b, ...readableContent(b, format) })), total: blocks.length };
      },
    },

    {
      name: "search_pages",
      description:
        "Search pages by title or block content. Returns matching pages with excerpts.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query" },
          projectId: { type: "string", description: "Filter by project" },
          status: { type: "string", description: "Filter by status" },
          limit: { type: "number", description: "Max results (default 20, max 100)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const query = stringArg(args, "query");
        if (!query) throw new Error("query is required");
        const result = await searchService.searchPages(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          {
            query,
            projectId: stringArg(args, "projectId"),
            status: stringArg(args, "status"),
            limit: numberArg(args, "limit"),
          },
        );
        return svcUnwrap(result);
      },
    },

    {
      name: "list_page_backlinks",
      description:
        "List all pages that link to the given page. Useful for understanding page relationships and navigation.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The target page ID" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        // One reader, one filter: only sources in the page's workspace that are not deleted and open to the person.
        const listed = await listBacklinks(ctx.prisma, pageId, ctx.connection.userId);
        if ("error" in listed) throw new Error(listed.message);
        // The source pages' icon and status, for exactly the sources the service listed.
        const sources = await ctx.prisma.page.findMany({
          where: { id: { in: listed.data.map((b) => b.sourcePageId) } },
          select: { id: true, title: true, icon: true, status: true },
        });
        const sourceById = new Map(sources.map((p) => [p.id, p]));
        const backlinks = listed.data.flatMap((b) => {
          const sourcePage = sourceById.get(b.sourcePageId);
          return sourcePage
            ? [{ id: b.id, sourcePageId: b.sourcePageId, targetPageId: b.targetPageId, sourceBlockId: b.sourceBlockId, createdAt: b.createdAt, sourcePage }]
            : [];
        });
        return { backlinks, total: backlinks.length };
      },
    },

    {
      name: "list_page_comments",
      description:
        "List comments on a page, threaded by parent/reply structure. Optionally filter by resolved status.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          resolved: { type: "boolean", description: "Filter by resolved status" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        const result = await commentService.listComments(ctx.prisma, pageId);
        const comments = svcUnwrap(result);
        const resolved = boolArg(args, "resolved");
        if (resolved !== undefined) {
          return comments.filter((c: Record<string, unknown>) => c.resolved === resolved);
        }
        return comments;
      },
    },

    {
      name: "list_page_templates",
      description:
        "List available page templates. Includes both workspace-specific and public templates.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          category: { type: "string", description: "Filter by category ID" },
          locale: { type: "string", description: "Filter by locale (e.g. en, ar)" },
          search: { type: "string", description: "Search by template name" },
          limit: { type: "number", description: "Max results (default 50, max 200)" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const result = await templateService.listTemplates(
          ctx.prisma,
          ctx.connection.workspaceId,
          {
            category: stringArg(args, "category"),
            locale: stringArg(args, "locale"),
            search: stringArg(args, "search"),
            limit: numberArg(args, "limit"),
          },
        );
        return svcUnwrap(result);
      },
    },

    {
      name: "get_template_variables",
      description:
        "Get the variables defined in a page template's current version. Use this before instantiate_template to know what variable values to provide.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          templateId: { type: "string", description: "The template ID" },
        },
        required: ["templateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const templateId = stringArg(args, "templateId");
        if (!templateId) throw new Error("templateId is required");
        await assertTemplateVisible(ctx, templateId);
        const template = svcUnwrap(await templateService.getTemplate(ctx.prisma, templateId));
        return {
          templateId: template.id,
          name: template.name,
          variables: template.currentVersionData?.variables ?? [],
        };
      },
    },

    // ─── WRITE ───────────────────────────────────────────────

    {
      name: "create_page",
      description:
        "Create a new page with optional initial blocks. Each block must have 'type' and 'content'. Content should be a string or {text: '...'} object. Example block: {type: 'heading', content: 'My Title', props: {level: 1}}. For paragraphs: {type: 'paragraph', content: 'Body text here'}. For checklists: {type: 'checkListItem', content: 'Task to do'}. Supports idempotency keys to prevent duplicate creation.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Page title" },
          parentPageId: { type: "string", description: "Parent page ID for nesting" },
          projectId: { type: "string", description: "Associate with a project" },
          spaceId: { type: "string", description: "Associate with a space (page belongs directly to the space)" },
          icon: { type: "string", description: "Page icon (emoji or URL)" },
          status: { type: "string", description: "Page status: draft, published, archived" },
          blocks: {
            type: "array",
            description: "Initial blocks to create",
            items: {
              type: "object",
              properties: {
                type: { type: "string" },
                content: { description: "Block content (string or Tiptap JSON)" },
                props: { type: "object" },
              },
              required: ["type"],
            },
          },
          dry_run: { type: "boolean", description: "If true, validate without creating" },
          idempotency_key: { type: "string", description: "Unique key to prevent duplicate creation" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        if (boolArg(args, "dry_run")) {
          return { dry_run: true, valid: true, message: "Page creation would succeed" };
        }

        const idempotencyKey = stringArg(args, "idempotency_key");
        if (idempotencyKey) {
          const existing = await ctx.prisma.page.findFirst({
            where: {
              workspaceId: ctx.connection.workspaceId,
              properties: { path: ["__idempotencyKey"], equals: idempotencyKey },
            },
          });
          if (existing) {
            await assertPageOpens(ctx, existing.id, "Idempotency key already used", { allowDeleted: true });
            return { deduplicated: true, page: existing };
          }
        }

        const properties: Record<string, unknown> = args["properties"] as Record<string, unknown> ?? {};
        if (idempotencyKey) properties.__idempotencyKey = idempotencyKey;

        const rawBlocks = args["blocks"] as { type: string; content?: unknown; props?: Record<string, unknown> }[] | undefined;
        const blocks = rawBlocks ? normalizeBlocks(rawBlocks) as { type: string; content?: unknown; props?: Record<string, unknown> }[] : undefined;
        // A block that cannot be held is answered before the page is created: nothing is created.
        if (blocks?.length) {
          const rejected = blockService.firstRejectedBlock(blocks);
          if (rejected) svcUnwrap(rejected);
          const closed = await actionProjectRefusal(ctx.prisma, ctx.connection, blocks.flatMap((block) => block.props?.["actions"] ?? []));
          if (closed) svcUnwrap(closed);
        }

        const result = await pageService.createPage(ctx.prisma, {
          workspaceId: ctx.connection.workspaceId,
          title: stringArg(args, "title") ?? "",
          parentPageId: stringArg(args, "parentPageId"),
          projectId: stringArg(args, "projectId"),
          spaceId: stringArg(args, "spaceId"),
          icon: stringArg(args, "icon"),
          status: stringArg(args, "status") as "draft" | "published" | "archived" | undefined,
          properties,
          ownerId: ctx.connection.userId,
        });
        const page = svcUnwrap(result);

        if (blocks?.length) {
          // All blocks in one write, so the page never has some of them.
          svcUnwrap(await blockService.insertBlocks(ctx.prisma, {
            pageId: page.id,
            blocks,
            startPosition: 0,
            createdById: ctx.connection.userId,
          }));
        }

        return page;
      },
    },

    {
      name: "update_page",
      description:
        "Update page metadata (title, icon, status, properties, spaceId). Pass spaceId to attach the page to a Space, or null to detach. Does not modify blocks — use block tools for that.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          title: { type: "string" },
          icon: { type: "string" },
          status: { type: "string" },
          spaceId: { type: ["string", "null"], description: "Attach to a Space (id) or detach (null)" },
          properties: { type: "object", description: "Custom properties to set" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        const patch: Record<string, unknown> = {};
        const title = stringArg(args, "title");
        if (title !== undefined) patch.title = title;
        const icon = stringArg(args, "icon");
        if (icon !== undefined) patch.icon = icon;
        const status = stringArg(args, "status");
        if (status !== undefined) patch.status = status;
        if (args["properties"]) patch.properties = args["properties"];
        // spaceId: a string attaches, an explicit null detaches. First, so that a refusal changes nothing.
        if ("spaceId" in args) {
          const moved = svcUnwrap(await pageService.movePage(ctx.prisma, pageId, { spaceId: stringArg(args, "spaceId") ?? null }, ctx.connection.userId));
          if (Object.keys(patch).length === 0) return moved;
        }
        return svcUnwrap(await pageService.updatePage(ctx.prisma, pageId, patch, { actorId: ctx.connection.userId }));
      },
    },

    {
      name: "append_blocks",
      description:
        "Append one or more blocks to the end of a page. Each block needs a type and optional content/props. Valid block types: paragraph, heading, bulletListItem, numberedListItem, checkListItem, codeBlock, image, video, file, table, divider, callout, quote, toggle, embed, bookmark, equation, columnList, tableOfContents, pageMention, taskMention, form, progress, guidance, scorecard, gate. Snake_case aliases (e.g. bullet_list_item) are auto-converted.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          blocks: {
            type: "array",
            description: "Blocks to append",
            items: {
              type: "object",
              properties: {
                type: { type: "string" },
                content: { description: "Block content — use a string for text, or {text: \"...\"} object. Also accepts \"text\", \"value\", or \"body\" as field name aliases." },
                props: { type: "object" },
              },
              required: ["type"],
            },
          },
        },
        required: ["pageId", "blocks"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const rawBlocks = args["blocks"] as { type: string; content?: unknown; props?: Record<string, unknown> }[];
        if (!pageId || !rawBlocks?.length) throw new Error("pageId and blocks are required");
        await assertPageInWorkspace(ctx, pageId);
        const blocks = normalizeBlocks(rawBlocks) as typeof rawBlocks;
        // All blocks in one write: a block that cannot be held writes none and the error names its index.
        const results = svcUnwrap(await blockService.insertBlocks(ctx.prisma, {
          pageId,
          blocks,
          createdById: ctx.connection.userId,
        }));
        return { blocks: results };
      },
    },

    {
      name: "insert_blocks",
      description:
        "Insert blocks after a specific block. Use this for inserting content at a precise position in the page.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          afterBlockId: { type: "string", description: "Insert after this block ID" },
          blocks: {
            type: "array",
            description: "Blocks to insert",
            items: {
              type: "object",
              properties: {
                type: { type: "string" },
                content: { description: "Block content — use a string for text, or {text: \"...\"} object. Also accepts \"text\", \"value\", or \"body\" as field name aliases." },
                props: { type: "object" },
              },
              required: ["type"],
            },
          },
        },
        required: ["pageId", "afterBlockId", "blocks"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const afterBlockId = stringArg(args, "afterBlockId");
        const rawBlocks = args["blocks"] as { type: string; content?: unknown; props?: Record<string, unknown> }[];
        if (!pageId || !afterBlockId || !rawBlocks?.length) throw new Error("pageId, afterBlockId, and blocks are required");
        await assertPageInWorkspace(ctx, pageId);
        const blocks = normalizeBlocks(rawBlocks) as typeof rawBlocks;

        const results = svcUnwrap(await blockService.insertBlocks(ctx.prisma, {
          pageId,
          blocks,
          // The anchor's position is read inside the write, under the page lock.
          afterBlockId,
          createdById: ctx.connection.userId,
        }));
        return { blocks: results };
      },
    },

    {
      name: "update_block",
      description:
        "Update a single block's type, content, or props. Content {text} is inline Markdown. A block that was read with contentFormat \"rich\" cannot be written as {text} without losing content: pass its rich form, or pass replace: true to replace it with the text.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID (for verification)" },
          blockId: { type: "string", description: "The block ID to update" },
          type: { type: "string", description: "New block type" },
          content: { description: "New block content" },
          props: { type: "object", description: "New block props" },
          replace: {
            type: "boolean",
            description: "Replace a block read with contentFormat \"rich\" by the {text} given (its mentions, links or structure that the text cannot carry are dropped). Default false: such a write is refused.",
          },
        },
        required: ["pageId", "blockId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const blockId = stringArg(args, "blockId");
        if (!blockId) throw new Error("blockId is required");
        await assertBlockInWorkspace(ctx, blockId, stringArg(args, "pageId"));
        const rawType = stringArg(args, "type");
        return svcUnwrap(await blockService.updateBlock(ctx.prisma, blockId, {
          type: rawType ? normalizeBlockType(rawType) : undefined,
          content: args["content"],
          props: args["props"] as Record<string, unknown> | undefined,
          updatedById: ctx.connection.userId,
          keepRichContent: boolArg(args, "replace") !== true,
        }));
      },
    },

    {
      name: "delete_block",
      description:
        "Delete a block from a page. Child blocks are cascade-deleted.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID (for verification)" },
          blockId: { type: "string", description: "The block ID to delete" },
        },
        required: ["pageId", "blockId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const blockId = stringArg(args, "blockId");
        if (!blockId) throw new Error("blockId is required");
        await assertBlockInWorkspace(ctx, blockId, stringArg(args, "pageId"));
        return svcUnwrap(await blockService.deleteBlock(ctx.prisma, blockId, ctx.connection.userId));
      },
    },

    {
      name: "reorder_blocks",
      description:
        "Reorder blocks within a page by providing the new ordered list of block IDs. For simpler operations, use move_block (move by index) or swap_blocks (swap two indexes) instead.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          blockIds: {
            type: "array",
            items: { type: "string" },
            description: "Ordered list of block IDs representing the new order",
          },
        },
        required: ["pageId", "blockIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const blockIds = args["blockIds"] as string[];
        if (!pageId || !blockIds?.length) throw new Error("pageId and blockIds are required");
        await assertPageInWorkspace(ctx, pageId);
        const moves = blockIds.map((id, i) => ({ id, position: i }));
        return svcUnwrap(await blockService.reorderBlocks(ctx.prisma, pageId, moves, ctx.connection.userId));
      },
    },

    {
      name: "move_block",
      description:
        "Move a block to a new position within the same page using 0-based index numbers. Get the current block list with get_page_blocks first, then specify which block index to move and where. Example: move block at index 5 to index 2 (shifts other blocks down).",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          fromIndex: { type: "number", description: "Current 0-based index of the block to move" },
          toIndex: { type: "number", description: "Target 0-based index position" },
        },
        required: ["pageId", "fromIndex", "toIndex"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const fromIndex = numberArg(args, "fromIndex");
        const toIndex = numberArg(args, "toIndex");
        if (!pageId || fromIndex === undefined || toIndex === undefined) throw new Error("pageId, fromIndex, and toIndex are required");
        await assertPageInWorkspace(ctx, pageId);
        // The block at fromIndex is resolved under the page lock, or in the page's live document (R-D9).
        return svcUnwrap(await blockService.moveBlockAt(ctx.prisma, pageId, fromIndex, toIndex, ctx.connection.userId));
      },
    },

    {
      name: "swap_blocks",
      description:
        "Swap two blocks by their 0-based index positions. Block at indexA goes to indexB and vice versa.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          indexA: { type: "number", description: "First block index (0-based)" },
          indexB: { type: "number", description: "Second block index (0-based)" },
        },
        required: ["pageId", "indexA", "indexB"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const indexA = numberArg(args, "indexA");
        const indexB = numberArg(args, "indexB");
        if (!pageId || indexA === undefined || indexB === undefined) throw new Error("pageId, indexA, and indexB are required");
        await assertPageInWorkspace(ctx, pageId);
        return svcUnwrap(await blockService.swapBlocksAt(ctx.prisma, pageId, indexA, indexB, ctx.connection.userId));
      },
    },

    {
      name: "delete_block_by_index",
      description:
        "Delete a block by its 0-based index position. Simpler than delete_block when you don't have the block ID. Get the block list with get_page_blocks to see indexes.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          index: { type: "number", description: "0-based index of the block to delete" },
        },
        required: ["pageId", "index"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const index = numberArg(args, "index");
        if (!pageId || index === undefined) throw new Error("pageId and index are required");
        await assertPageInWorkspace(ctx, pageId);
        return svcUnwrap(await blockService.deleteBlockAt(ctx.prisma, pageId, index, ctx.connection.userId));
      },
    },

    {
      name: "update_block_by_index",
      description:
        "Update a block's content or type by its 0-based index position. Simpler than update_block when you don't have the block ID. Content can be a string (auto-wrapped as {text: '...'}) or an object. A block read with contentFormat \"rich\" is not replaced by text unless replace is true.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          index: { type: "number", description: "0-based index of the block to update" },
          type: { type: "string", description: "New block type (optional)" },
          content: { description: "New content — string or object" },
          props: { type: "object", description: "New props (optional)" },
          replace: {
            type: "boolean",
            description: "Replace a block read with contentFormat \"rich\" by the text given (what the text cannot carry is dropped). Default false: such a write is refused.",
          },
        },
        required: ["pageId", "index"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const index = numberArg(args, "index");
        if (!pageId || index === undefined) throw new Error("pageId and index are required");
        await assertPageInWorkspace(ctx, pageId);

        const rawType = stringArg(args, "type");
        let content = args["content"];
        if (typeof content === "string") content = { text: content };

        // The block at the index is resolved under the page lock, or in the page's live document (R-D9).
        return svcUnwrap(await blockService.updateBlockAt(ctx.prisma, pageId, index, {
          type: rawType ? normalizeBlockType(rawType) : undefined,
          content,
          props: args["props"] as Record<string, unknown> | undefined,
          updatedById: ctx.connection.userId,
          keepRichContent: boolArg(args, "replace") !== true,
        }));
      },
    },

    {
      name: "get_block_by_index",
      description:
        "Get a single block's full content by its 0-based index position. Returns the block's id, type, content, and props. Useful when you need to read a specific block before updating it." + FORMAT_NOTE,
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          index: { type: "number", description: "0-based index of the block" },
          format: FORMAT_PROPERTY,
        },
        required: ["pageId", "index"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const index = numberArg(args, "index");
        if (!pageId || index === undefined) throw new Error("pageId and index are required");
        const format = formatArg(args);
        await assertPageInWorkspace(ctx, pageId);

        const blocks = await ctx.prisma.pageBlock.findMany({
          where: { pageId },
          orderBy: BLOCK_LOAD_ORDER,
        });

        if (index < 0 || index >= blocks.length) throw new Error(`index ${index} out of range (0-${blocks.length - 1})`);

        const b = blocks[index]!;
        return { id: b.id, index, type: b.type, ...readableContent(b, format), direction: b.direction, totalBlocks: blocks.length };
      },
    },

    {
      name: "move_page",
      description:
        "Move a page to a different parent page or project. Prevents circular references.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID to move" },
          parentPageId: { type: "string", description: "New parent page ID (null for root)" },
          projectId: { type: "string", description: "New project ID" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        // The service asks the destination: of this workspace and open to the person.
        return svcUnwrap(await pageService.movePage(ctx.prisma, pageId, {
          parentPageId: stringArg(args, "parentPageId") ?? null,
          projectId: stringArg(args, "projectId"),
        }, ctx.connection.userId));
      },
    },

    {
      name: "duplicate_page",
      description:
        "Duplicate a page including all its blocks. The copy is created as a draft with '(copy)' appended to the title.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID to duplicate" },
          title: { type: "string", description: "Custom title for the copy (optional)" },
          idempotency_key: { type: "string", description: "Unique key to prevent duplicate creation" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId, "view");
        const result = svcUnwrap(await pageService.duplicatePage(ctx.prisma, pageId, ctx.connection.userId));
        const title = stringArg(args, "title");
        if (title) {
          return svcUnwrap(await pageService.updatePage(ctx.prisma, result.id, { title }, { actorId: ctx.connection.userId }));
        }
        return result;
      },
    },

    {
      name: "archive_page",
      description:
        "Soft-delete (archive) a page and all its descendant pages.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID to archive" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        return svcUnwrap(await pageService.deletePage(ctx.prisma, pageId, ctx.connection.userId));
      },
    },

    {
      name: "restore_page",
      description:
        "Restore a previously archived page and its descendants.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID to restore" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        if (!pageId) throw new Error("pageId is required");
        await assertPageInWorkspace(ctx, pageId);
        return svcUnwrap(await pageService.restorePage(ctx.prisma, pageId, ctx.connection.userId));
      },
    },

    // ─── TEMPLATE ────────────────────────────────────────────

    {
      name: "instantiate_template",
      description:
        "Create a new page from a template. Use get_template_variables first to know which variable values to provide. Supports dry_run for preview and idempotency keys.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          templateId: { type: "string", description: "The template ID" },
          variableValues: { type: "object", description: "Map of variable name → value" },
          parentPageId: { type: "string", description: "Parent page for the new page" },
          projectId: { type: "string", description: "Project to associate with" },
          dry_run: { type: "boolean", description: "Preview without creating" },
          idempotency_key: { type: "string", description: "Unique key to prevent duplicates" },
        },
        required: ["templateId", "variableValues"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const templateId = stringArg(args, "templateId");
        const variableValues = args["variableValues"] as Record<string, unknown>;
        if (!templateId || !variableValues) throw new Error("templateId and variableValues are required");
        await assertTemplateVisible(ctx, templateId);

        if (boolArg(args, "dry_run")) {
          const { previewTemplate } = await import("../../page/page-instantiate.service.js");
          return previewTemplate(ctx.prisma, templateId, variableValues);
        }

        return svcUnwrap(await instantiateService.instantiateTemplate(
          ctx.prisma,
          templateId,
          ctx.connection.userId,
          {
            variableValues,
            parentPageId: stringArg(args, "parentPageId"),
            projectId: stringArg(args, "projectId"),
            idempotencyKey: stringArg(args, "idempotency_key"),
            workspaceId: ctx.connection.workspaceId,
          },
        ));
      },
    },

    {
      name: "create_template",
      description:
        "Create a page template from an existing page. Captures the page's blocks as the template's initial version.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          sourcePageId: { type: "string", description: "The page to use as template source" },
          name: { type: "string", description: "Template name" },
          description: { type: "string", description: "Template description" },
          locale: { type: "string", description: "Template locale (default: en)" },
          idempotency_key: { type: "string", description: "Unique key to prevent duplicates" },
        },
        required: ["sourcePageId", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sourcePageId = stringArg(args, "sourcePageId");
        const name = stringArg(args, "name");
        if (!sourcePageId || !name) throw new Error("sourcePageId and name are required");
        await assertNotGuest(ctx);
        await assertPageInWorkspace(ctx, sourcePageId, "view");
        return svcUnwrap(await templateService.createFromPage(
          ctx.prisma,
          sourcePageId,
          ctx.connection.userId,
          ctx.connection.workspaceId,
          {
            sourcePageId,
            name,
            description: stringArg(args, "description"),
            locale: stringArg(args, "locale") ?? "en",
            tags: [],
          },
        ));
      },
    },

    {
      name: "list_template_categories",
      description:
        "List all template categories with their template counts.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, ctx) => {
        return svcUnwrap(await galleryService.listCategories(ctx.prisma));
      },
    },

    // ─── EMBEDS ──────────────────────────────────────────────

    {
      name: "embed_table_view",
      description:
        "Embed a base table view into a page as a live data block. The table is rendered inline with optional layout and filters.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page to embed into" },
          tableId: { type: "string", description: "The base table ID to embed" },
          layout: { type: "string", description: "Display layout: table, grid, list" },
          filters: { type: "array", description: "Filter conditions for the table data" },
          afterBlockId: { type: "string", description: "Insert after this block (appends if omitted)" },
        },
        required: ["pageId", "tableId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const tableId = stringArg(args, "tableId");
        if (!pageId || !tableId) throw new Error("pageId and tableId are required");
        await assertPageInWorkspace(ctx, pageId);

        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9); a block
        // this page does not have means the end.
        const afterBlockId = stringArg(args, "afterBlockId");

        return svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId,
          type: "embed",
          content: {},
          props: {
            sourceType: "base_table",
            sourceId: tableId,
            layout: stringArg(args, "layout") ?? "table",
            filters: args["filters"] ?? [],
          },
          afterBlockId,
          createdById: ctx.connection.userId,
        }));
      },
    },

    {
      name: "embed_report_widget",
      description:
        "Embed a report widget into a page. Renders the report chart/table inline.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page to embed into" },
          reportId: { type: "string", description: "The report ID to embed" },
          afterBlockId: { type: "string", description: "Insert after this block" },
        },
        required: ["pageId", "reportId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const reportId = stringArg(args, "reportId");
        if (!pageId || !reportId) throw new Error("pageId and reportId are required");
        await assertPageInWorkspace(ctx, pageId);

        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const afterBlockId = stringArg(args, "afterBlockId");

        return svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId,
          type: "embed",
          content: {},
          props: { sourceType: "report", sourceId: reportId },
          afterBlockId,
          createdById: ctx.connection.userId,
        }));
      },
    },

    {
      name: "embed_space_posts",
      description:
        "Embed a live feed of space posts into a page with optional filtering.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page to embed into" },
          spaceId: { type: "string", description: "The space ID" },
          filters: { type: "object", description: "Filter criteria for posts" },
          afterBlockId: { type: "string", description: "Insert after this block" },
        },
        required: ["pageId", "spaceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const spaceId = stringArg(args, "spaceId");
        if (!pageId || !spaceId) throw new Error("pageId and spaceId are required");
        await assertPageInWorkspace(ctx, pageId);

        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const afterBlockId = stringArg(args, "afterBlockId");

        return svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId,
          type: "embed",
          content: {},
          props: {
            sourceType: "space",
            sourceId: spaceId,
            filters: args["filters"] ?? {},
          },
          afterBlockId,
          createdById: ctx.connection.userId,
        }));
      },
    },

    {
      name: "embed_project_tasks",
      description:
        "Embed a project's task list into a page with optional filtering.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page to embed into" },
          projectId: { type: "string", description: "The project ID" },
          filters: { type: "object", description: "Filter criteria for tasks" },
          afterBlockId: { type: "string", description: "Insert after this block" },
        },
        required: ["pageId", "projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const projectId = stringArg(args, "projectId");
        if (!pageId || !projectId) throw new Error("pageId and projectId are required");
        await assertPageInWorkspace(ctx, pageId);
        await assertProjectInWorkspace(ctx, projectId);

        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const afterBlockId = stringArg(args, "afterBlockId");

        return svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId,
          type: "embed",
          content: {},
          props: {
            sourceType: "project_tasks",
            sourceId: projectId,
            filters: args["filters"] ?? {},
          },
          afterBlockId,
          createdById: ctx.connection.userId,
        }));
      },
    },

    {
      name: "create_button_block",
      description:
        "Create a button block that executes actions when clicked. Actions can create tasks, update records, navigate, or run custom logic.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page to add the button to" },
          label: { type: "string", description: "Button label text" },
          actions: {
            type: "array",
            description: "Actions to execute on click",
            items: {
              type: "object",
              properties: {
                type: { type: "string", description: "Action type: create_task, update_record, navigate, open_url" },
                config: { type: "object", description: "Action configuration" },
              },
              required: ["type", "config"],
            },
          },
          afterBlockId: { type: "string", description: "Insert after this block" },
        },
        required: ["pageId", "label", "actions"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const label = stringArg(args, "label");
        const actions = args["actions"];
        if (!pageId || !label || !actions) throw new Error("pageId, label, and actions are required");
        await assertPageInWorkspace(ctx, pageId);

        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const afterBlockId = stringArg(args, "afterBlockId");

        return svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId,
          type: "button",
          content: { text: label },
          props: { label, actions },
          afterBlockId,
          createdById: ctx.connection.userId,
        }));
      },
    },

    // ─── COMMENTS ────────────────────────────────────────────

    {
      name: "add_comment",
      description:
        "Add a comment to a page, optionally anchored to a specific block. Content can be plain text or Tiptap JSON.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          blockId: { type: "string", description: "Anchor comment to a specific block (optional)" },
          content: { description: "Comment text (string) or Tiptap JSON" },
        },
        required: ["pageId", "content"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId");
        const content = args["content"];
        if (!pageId || !content) throw new Error("pageId and content are required");
        await assertPageInWorkspace(ctx, pageId, "comment");

        const tiptapContent = typeof content === "string"
          ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] }
          : content;

        return svcUnwrap(await commentService.addComment(ctx.prisma, {
          pageId,
          blockId: stringArg(args, "blockId"),
          authorId: ctx.connection.userId,
          content: tiptapContent,
        }));
      },
    },

    {
      name: "resolve_comment",
      description:
        "Mark a page comment as resolved.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID" },
          commentId: { type: "string", description: "The comment ID to resolve" },
        },
        required: ["pageId", "commentId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const commentId = stringArg(args, "commentId");
        if (!commentId) throw new Error("commentId is required");
        await assertCommentInWorkspace(ctx, commentId);
        await ctx.prisma.pageComment.update({
          where: { id: commentId },
          data: { resolved: true },
        });
        return { ok: true, commentId };
      },
    },

    // ─── STUBS ───────────────────────────────────────────────

    {
      name: "publish_page",
      description:
        "Publish a page to make it publicly accessible. (Coming soon)",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID to publish" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async () => {
        return { error: "not_yet_available", message: "Page publishing ships in Phase 5" };
      },
    },

    {
      name: "export_page",
      description:
        "Export a page to PDF, Markdown, or HTML. (Coming soon)",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page ID to export" },
          format: { type: "string", enum: ["pdf", "markdown", "html"], description: "Export format" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      handler: async () => {
        return { error: "not_yet_available", message: "Page exporting ships in Phase 5" };
      },
    },

    // ─── CLONE BLOCK ──────────────────────────────────────────

    {
      name: "clone_block",
      description:
        "Duplicate (clone) a block within the same page. Creates an identical copy of the block with the same type, content, and props, inserted immediately after the original. Useful for repeating sections, duplicating tables, or replicating checklists.",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "The page containing the block" },
          blockId: { type: "string", description: "The block to clone" },
        },
        required: ["pageId", "blockId"],
      },
      requiredScope: "pages.write",
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId")!;
        const blockId = stringArg(args, "blockId")!;
        await assertPageInWorkspace(ctx, pageId);
        // On a page open here the copy is of what people see (projected first); a row the package does not
        // recognise is copied as it is.
        const cloned = svcUnwrap(await blockService.cloneBlock(ctx.prisma, pageId, blockId, ctx.connection.userId));
        return { clonedBlockId: cloned.id, type: cloned.type, position: cloned.position };
      },
    },

    // ─── NEW BLOCK TYPES ──────────────────────────────────────

    {
      name: "create_progress_block",
      description:
        "Add a multi-phase progress tracker block to a page. Shows horizontal connected phases with status indicators (pending/active/completed/blocked). Use for project milestones, onboarding phases, workflow stages, or any sequential process. Each phase has a label and optional description.",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "Target page ID" },
          phases: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "Phase name (e.g. 'Planning', 'Execution')" },
                status: { type: "string", enum: ["pending", "active", "completed", "blocked"], description: "Phase status" },
                description: { type: "string", description: "Optional phase description" },
              },
              required: ["label", "status"],
            },
            description: "Array of phases in order",
          },
          afterBlockId: { type: "string", description: "Insert after this block (omit to append at end)" },
        },
        required: ["pageId", "phases"],
      },
      requiredScope: "pages.write",
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId")!;
        await assertPageInWorkspace(ctx, pageId);
        const phases = args.phases as { label: string; status: string; description?: string }[];
        const afterBlockId = stringArg(args, "afterBlockId");
        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const block = svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId, type: "progress", content: { phases }, props: {}, afterBlockId, direction: "auto", keepDirection: true, createdById: ctx.connection.userId,
        }));
        return { blockId: block.id };
      },
    },

    {
      name: "create_guidance_block",
      description:
        "Add a tabbed guidance block to a page with four sections: Recipe (step-by-step instructions), Quick Notes (gotchas and tips), Decision Tree (conditional logic and thresholds), and Links (reference documents). Perfect for SOPs, task instructions, consultant playbooks, and operational procedures.",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "Target page ID" },
          recipe: { type: "string", description: "Step-by-step instructions. Use numbered steps." },
          quickNotes: { type: "string", description: "Gotchas, warnings, and tips for this step" },
          decisionTree: { type: "string", description: "If/then logic, thresholds, branch conditions" },
          links: {
            type: "array",
            items: { type: "object", properties: { label: { type: "string" }, url: { type: "string" } }, required: ["label", "url"] },
            description: "Reference documents and links",
          },
          afterBlockId: { type: "string" },
        },
        required: ["pageId"],
      },
      requiredScope: "pages.write",
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId")!;
        await assertPageInWorkspace(ctx, pageId);
        const afterBlockId = stringArg(args, "afterBlockId");
        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const block = svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId, type: "guidance",
          content: {
            recipe: (args.recipe as string) ?? "",
            quickNotes: (args.quickNotes as string) ?? "",
            decisionTree: (args.decisionTree as string) ?? "",
            links: ((args.links as unknown[]) ?? []) as object[],
          },
          props: {}, afterBlockId, direction: "auto", keepDirection: true, createdById: ctx.connection.userId,
        }));
        return { blockId: block.id };
      },
    },

    {
      name: "create_scorecard_block",
      description:
        "Add a scoring grid block to a page. Displays items with scores, weights, and auto-calculated weighted totals. Thresholds determine a color-coded verdict (e.g., Pass/Fail/Conditional). Use for assessments, audits, qualification checklists, diagnostic scoring, and readiness reviews.",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "Target page ID" },
          title: { type: "string", description: "Scorecard title (e.g. 'Qualification Scorecard')" },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "Item being scored" },
                score: { type: "number", description: "Current score" },
                maxScore: { type: "number", description: "Maximum possible score" },
                weight: { type: "number", description: "Weight multiplier (1 = normal)" },
              },
              required: ["label", "maxScore"],
            },
          },
          thresholds: {
            type: "array",
            items: {
              type: "object",
              properties: {
                min: { type: "number", description: "Minimum score for this verdict" },
                verdict: { type: "string", description: "Verdict label (e.g. 'Pass', 'Fail')" },
                color: { type: "string", description: "Color: success, warning, or danger" },
              },
              required: ["min", "verdict", "color"],
            },
            description: "Thresholds in descending order of min score",
          },
          afterBlockId: { type: "string" },
        },
        required: ["pageId", "title", "items"],
      },
      requiredScope: "pages.write",
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId")!;
        await assertPageInWorkspace(ctx, pageId);
        const afterBlockId = stringArg(args, "afterBlockId");
        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const block = svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId, type: "scorecard",
          content: {
            title: args.title as string,
            items: ((args.items as unknown[]) ?? []).map((i: any) => ({ label: i.label, score: i.score ?? 0, maxScore: i.maxScore ?? 3, weight: i.weight ?? 1 })),
            thresholds: ((args.thresholds as unknown[]) ?? [{ min: 70, verdict: "Pass", color: "success" }, { min: 50, verdict: "Conditional", color: "warning" }, { min: 0, verdict: "Fail", color: "danger" }]) as object[],
          },
          props: {}, afterBlockId, direction: "auto", keepDirection: true, createdById: ctx.connection.userId,
        }));
        return { blockId: block.id };
      },
    },

    {
      name: "create_gate_block",
      description:
        "Add a gate check block to a page. A gate is a set of mandatory requirements that must ALL be met before proceeding. Displays pass/fail status with a colored border (green when all mandatory items checked, red when any are unchecked). Use for quality gates, launch readiness checks, approval checkpoints, and compliance requirements. Items can be marked as mandatory (must be checked to pass) or optional.",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "Target page ID" },
          title: { type: "string", description: "Gate title (e.g. 'Launch Readiness Gate')" },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "Requirement description" },
                checked: { type: "boolean", description: "Whether this item is checked (default false)" },
                mandatory: { type: "boolean", description: "Whether this item must be checked to pass the gate (default true)" },
              },
              required: ["label"],
            },
          },
          afterBlockId: { type: "string" },
        },
        required: ["pageId", "title", "items"],
      },
      requiredScope: "pages.write",
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId")!;
        await assertPageInWorkspace(ctx, pageId);
        const afterBlockId = stringArg(args, "afterBlockId");
        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const block = svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId, type: "gate",
          content: {
            title: args.title as string,
            items: ((args.items as unknown[]) ?? []).map((i: any) => ({ label: i.label, checked: i.checked ?? false, mandatory: i.mandatory ?? true })),
          },
          props: {}, afterBlockId, direction: "auto", keepDirection: true, createdById: ctx.connection.userId,
        }));
        return { blockId: block.id };
      },
    },

    // ─── EMBED ROUTINE ────────────────────────────────────────

    {
      name: "embed_routine",
      description:
        "Embed a routine into a page as a live interactive view. Three layouts available: 'checklist' shows the current/active run with toggleable task checkboxes; 'table' shows run history with expandable task details and status filters; 'progress' shows completion rate, total runs, task count, and participant list. The embed updates in real-time as routine runs are completed.",
      inputSchema: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "Target page ID" },
          routineId: { type: "string", description: "The routine to embed" },
          layout: { type: "string", enum: ["checklist", "table", "progress"], description: "View layout (default: checklist)" },
          editMode: { type: "string", enum: ["readonly", "editable", "full"], description: "Edit mode — editable allows task completion toggles" },
          afterBlockId: { type: "string", description: "Insert after this block" },
        },
        required: ["pageId", "routineId"],
      },
      requiredScope: "pages.write",
      handler: async (args, ctx) => {
        const pageId = stringArg(args, "pageId")!;
        await assertPageInWorkspace(ctx, pageId);
        const routineId = stringArg(args, "routineId")!;
        const layout = stringArg(args, "layout") ?? "checklist";
        const editMode = stringArg(args, "editMode") ?? "readonly";
        const afterBlockId = stringArg(args, "afterBlockId");
        // Right after the anchor, resolved under the page lock or in the page's live document (R-D9).
        const block = svcUnwrap(await blockService.insertBlock(ctx.prisma, {
          pageId, type: "embed",
          content: {},
          props: { sourceType: "routine", sourceId: routineId, viewConfig: { layout, editMode } },
          afterBlockId, direction: "auto", keepDirection: true, createdById: ctx.connection.userId,
        }));
        return { blockId: block.id };
      },
    },
  ];

  return tools;
}
