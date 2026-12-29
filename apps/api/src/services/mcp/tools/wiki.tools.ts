/**
 * MCP tools for Wikis (feature 049 — pages publish/wiki/portal layer).
 *
 * Wikis are curated, verified collections of pages with a review cadence.
 * They sit on top of the pages feature, so we reuse the `pages.read` /
 * `pages.write` scopes rather than mint a new wiki-specific one.
 *
 * Read:  list_wikis, get_wiki, get_wiki_staleness
 * Write: create_wiki, update_wiki, delete_wiki,
 *        add_wiki_page, remove_wiki_page,
 *        verify_wiki_page, unverify_wiki_page
 */
import * as wikiService from "../../page/page-wiki.service.js";
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg } from "./types.js";
import { assertNotGuest, assertPageOpens, assertWikiInWorkspace, assertWikiPageInWorkspace, assertWorkspaceMemberUser } from "./tenancy.js";
import { toolError } from "../errors.js";

function svcUnwrap<T>(result: { data: T } | { error: string; message: string }): T {
  if ("error" in result) throw toolError(result);
  return result.data;
}

export function getWikiTools(): ToolDefinition[] {
  return [
    // ─── READ ─────────────────────────────────────────────────

    {
      name: "list_wikis",
      description:
        "List every wiki in the connected workspace, with page counts. Returns lightweight metadata; use get_wiki to fetch the page list.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, ctx) => {
        return svcUnwrap(
          await wikiService.listWikis(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId),
        );
      },
    },

    {
      name: "get_wiki",
      description:
        "Fetch a wiki with its page list ordered by sortOrder. Each page entry includes its title, expert owner, verification state, last review date, and a server-computed isStale flag based on the wiki's review cadence.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          wikiId: { type: "string", description: "The wiki ID" },
        },
        required: ["wikiId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const wikiId = stringArg(args, "wikiId");
        if (!wikiId) throw new Error("wikiId is required");
        await assertWikiInWorkspace(ctx, wikiId);
        return svcUnwrap(await wikiService.getWiki(ctx.prisma, wikiId, ctx.connection.userId));
      },
    },

    {
      name: "get_wiki_staleness",
      description:
        "List wiki pages whose last review is older than the wiki's review cadence (or per-page override). Use this to drive a 'pages needing review' dashboard or to nudge expert owners.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          wikiId: { type: "string", description: "The wiki ID" },
        },
        required: ["wikiId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const wikiId = stringArg(args, "wikiId");
        if (!wikiId) throw new Error("wikiId is required");
        await assertWikiInWorkspace(ctx, wikiId);
        return svcUnwrap(await wikiService.getStaleness(ctx.prisma, wikiId, ctx.connection.userId));
      },
    },

    // ─── WRITE: wiki CRUD ────────────────────────────────────

    {
      name: "create_wiki",
      description:
        "Create a new wiki anchored to a home page. The home page must already exist in the connected workspace. reviewCadenceDays sets the default staleness threshold (e.g. 90 = pages need re-verification every 90 days).",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Wiki display name" },
          description: { type: "string", description: "Optional summary shown on the wiki overview" },
          homePageId: {
            type: "string",
            description: "Page ID for the wiki's landing page — must be a workspace page",
          },
          reviewCadenceDays: {
            type: "number",
            description: "Default review cadence in days (e.g. 90). Pages older than this become stale.",
          },
        },
        required: ["name", "homePageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const name = stringArg(args, "name");
        const homePageId = stringArg(args, "homePageId");
        if (!name) throw new Error("name is required");
        if (!homePageId) throw new Error("homePageId is required");
        return svcUnwrap(
          await wikiService.createWiki(
            ctx.prisma,
            ctx.connection.workspaceId,
            ctx.connection.userId,
            {
              name,
              description: stringArg(args, "description"),
              homePageId,
              reviewCadenceDays: numberArg(args, "reviewCadenceDays"),
            } as Parameters<typeof wikiService.createWiki>[3],
          ),
        );
      },
    },

    {
      name: "update_wiki",
      description:
        "Update a wiki's name, description, or review cadence. Pass only the fields you want to change. Cannot reassign the home page through this tool — recreate the wiki for that.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          wikiId: { type: "string", description: "The wiki ID" },
          name: { type: "string" },
          description: { type: "string" },
          reviewCadenceDays: { type: "number" },
        },
        required: ["wikiId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const wikiId = stringArg(args, "wikiId");
        if (!wikiId) throw new Error("wikiId is required");
        const patch: Parameters<typeof wikiService.updateWiki>[3] = {};
        const name = stringArg(args, "name");
        if (name !== undefined) patch.name = name;
        const description = stringArg(args, "description");
        if (description !== undefined) patch.description = description;
        const cadence = numberArg(args, "reviewCadenceDays");
        if (cadence !== undefined) patch.reviewCadenceDays = cadence;
        await assertWikiInWorkspace(ctx, wikiId);
        return svcUnwrap(await wikiService.updateWiki(ctx.prisma, wikiId, ctx.connection.userId, patch));
      },
    },

    {
      name: "delete_wiki",
      description:
        "Permanently delete a wiki. Pages linked into the wiki are not deleted — only the wiki container and its WikiPage rows.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          wikiId: { type: "string", description: "The wiki ID" },
        },
        required: ["wikiId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const wikiId = stringArg(args, "wikiId");
        if (!wikiId) throw new Error("wikiId is required");
        await assertWikiInWorkspace(ctx, wikiId);
        return svcUnwrap(await wikiService.deleteWiki(ctx.prisma, wikiId, ctx.connection.userId));
      },
    },

    // ─── WRITE: wiki pages ────────────────────────────────────

    {
      name: "add_wiki_page",
      description:
        "Link an existing page into a wiki, optionally pinning an expert owner who is responsible for keeping it fresh. The page must belong to the same workspace as the wiki and must not already be linked.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          wikiId: { type: "string", description: "Target wiki ID" },
          pageId: { type: "string", description: "Page ID to add" },
          expertOwnerId: {
            type: "string",
            description: "Optional user ID — the expert who should periodically re-verify this page",
          },
          sortOrder: {
            type: "number",
            description: "Optional explicit position. Defaults to end of list.",
          },
        },
        required: ["wikiId", "pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const wikiId = stringArg(args, "wikiId");
        const pageId = stringArg(args, "pageId");
        if (!wikiId) throw new Error("wikiId is required");
        if (!pageId) throw new Error("pageId is required");
        await assertWikiInWorkspace(ctx, wikiId);
        const expertOwnerId = stringArg(args, "expertOwnerId");
        if (expertOwnerId) await assertWorkspaceMemberUser(ctx, expertOwnerId);
        return svcUnwrap(
          await wikiService.addPage(ctx.prisma, wikiId, ctx.connection.userId, {
            pageId,
            expertOwnerId: stringArg(args, "expertOwnerId"),
            sortOrder: numberArg(args, "sortOrder"),
          } as Parameters<typeof wikiService.addPage>[3]),
        );
      },
    },

    {
      name: "remove_wiki_page",
      description:
        "Unlink a page from a wiki. The underlying Page is left intact — only the WikiPage join row is removed.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          wikiId: { type: "string", description: "The wiki ID" },
          pageId: {
            type: "string",
            description: "The Page ID (NOT the WikiPage join id) to unlink",
          },
        },
        required: ["wikiId", "pageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const wikiId = stringArg(args, "wikiId");
        const pageId = stringArg(args, "pageId");
        if (!wikiId) throw new Error("wikiId is required");
        if (!pageId) throw new Error("pageId is required");
        await assertWikiInWorkspace(ctx, wikiId);
        await assertPageOpens(ctx, pageId, "Wiki page not found", { allowDeleted: true });
        return svcUnwrap(await wikiService.removePage(ctx.prisma, wikiId, pageId, ctx.connection.userId));
      },
    },

    {
      name: "verify_wiki_page",
      description:
        "Mark a wiki page as verified by the connected user. Stamps verifiedAt and lastReviewedAt to now, which clears the stale flag until the next cadence interval elapses.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          wikiPageId: {
            type: "string",
            description: "The WikiPage join row ID (returned by get_wiki / add_wiki_page as the `id` field)",
          },
        },
        required: ["wikiPageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const wikiPageId = stringArg(args, "wikiPageId");
        if (!wikiPageId) throw new Error("wikiPageId is required");
        await assertWikiPageInWorkspace(ctx, wikiPageId);
        return svcUnwrap(
          await wikiService.verifyPage(ctx.prisma, wikiPageId, ctx.connection.userId),
        );
      },
    },

    {
      name: "unverify_wiki_page",
      description:
        "Clear the verified flag on a wiki page (e.g. after the underlying page's content changed substantially and needs re-review).",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          wikiPageId: {
            type: "string",
            description: "The WikiPage join row ID",
          },
        },
        required: ["wikiPageId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertNotGuest(ctx);
        const wikiPageId = stringArg(args, "wikiPageId");
        if (!wikiPageId) throw new Error("wikiPageId is required");
        await assertWikiPageInWorkspace(ctx, wikiPageId);
        return svcUnwrap(await wikiService.unverifyPage(ctx.prisma, wikiPageId, ctx.connection.userId));
      },
    },
  ];
}
