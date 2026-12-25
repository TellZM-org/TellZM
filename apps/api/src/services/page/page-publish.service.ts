import { PrismaClient, Prisma } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import type { ServiceResult, DetailedResult } from "../../lib/service-result.js";
import { resolvePage, resolvePublishedPage } from "../../lib/workspace-guard.js";
import { absoluteFileUrl } from "../../lib/public-urls.js";
import type { WorkspaceResolver } from "../../lib/workspace-guard.js";
import { clientAddress } from "../../lib/client-address.js";
import { randomUUID } from "node:crypto";
import { publishWorkflowEvents } from "../workflow/events.js";
import { getPageAccess, pageWhere } from "../project-access/index.js";
import { checkPageAccess } from "./page-permission.service.js";
import type {
  PublishedPageDTO,
  PublishedPageStatus,
  PublicPublishedPageDTO,
  CreatePublishedPageInput,
  UpdatePublishedPageInput,
} from "@axon/shared-types";
import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { createHash } from "node:crypto";
import { promisify } from "util";
import type { Redis } from "ioredis";
import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { TEXT_BLOCK_TYPES, canonicalBlockType, inspectForReading, nodeNameFor, pageDocSchema } from "@axon/page-doc";

const scryptAsync = promisify(scrypt);

/**
 * workspaceGuard resolver for /published-pages/:id. The URL id may be the
 * PublishedPage ROW id (what the web app's Unpublish / publish-config UI
 * sends — an item of GET /workspaces/:id/published-pages) or the Page id
 * (what assistant tools and the authz tests send). Try the published row
 * first, fall back to the Page row; both carry the owning workspaceId.
 * Written here rather than workspace-guard.ts so the publish family keeps its
 * dual-id contract next to the service that defines it.
 */
export const resolvePublishedPageOrPage: WorkspaceResolver = async (prisma, id) =>
  (await resolvePublishedPage(prisma, id)) ?? resolvePage(prisma, id);

/** `opens` of the guard, for the same two kinds of id: a publication belongs to people who may read its page. */
export async function publicationInUrlOpens(prisma: PrismaClient, params: Record<string, string | undefined>, userId: string): Promise<boolean> {
  const id = params["id"];
  if (id === undefined) return true;
  const row = await prisma.publishedPage.findUnique({ where: { id }, select: { pageId: true } });
  return checkPageAccess(prisma, row?.pageId ?? id, userId, "view", { allowDeleted: true });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${buf.toString("hex")}`;
}

async function comparePassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  const keyBuf = Buffer.from(key, "hex");
  return buf.length === keyBuf.length && timingSafeEqual(buf, keyBuf);
}

function toKebab(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 200);
}

/** A publication with the title of its page (every DTO carries it, spec 078 T215). */
const PUBLISHED_WITH_PAGE = { page: { select: { title: true } } } as const;
type PublishedRow = Prisma.PublishedPageGetPayload<{ include: typeof PUBLISHED_WITH_PAGE }>;

/** expired beats draft, draft (switched off) beats active. */
function publishedStatus(row: { isActive: boolean; expiresAt: Date | null }): PublishedPageStatus {
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) return "expired";
  return row.isActive ? "active" : "draft";
}

function rowToDTO(row: PublishedRow): PublishedPageDTO {
  return {
    id: row.id,
    pageId: row.pageId,
    workspaceId: row.workspaceId,
    pageTitle: row.page.title,
    status: publishedStatus(row),
    slug: row.slug,
    mode: row.mode as "live" | "snapshot",
    snapshotBlocks: row.snapshotBlocks as unknown[] | null,
    snapshotAt: row.snapshotAt?.toISOString() ?? null,
    hasPassword: !!row.password,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    socialImageUrl: row.socialImageUrl,
    denyIndexing: row.denyIndexing,
    watermark: row.watermark,
    customDomainId: row.customDomainId,
    isActive: row.isActive,
    publishedById: row.publishedById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function publishPage(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
  workspaceId: string,
  input: CreatePublishedPageInput,
): Promise<ServiceResult<PublishedPageDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, workspaceId, deletedAt: null },
    include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
  });
  if (!page || !(await checkPageAccess(prisma, pageId, userId, "view"))) return { error: "NOT_FOUND", message: "Page not found" };

  const existing = await prisma.publishedPage.findUnique({ where: { pageId } });
  if (existing) return { error: "CONFLICT", message: "Page is already published" };

  const slug = input.slug ?? toKebab(page.title ?? "untitled");

  const slugTaken = await prisma.publishedPage.findUnique({
    where: { workspaceId_slug: { workspaceId, slug } },
  });
  if (slugTaken) return { error: "CONFLICT", message: "Slug already in use" };

  const passwordHash = input.password ? await hashPassword(input.password) : undefined;

  const snapshotBlocks =
    input.mode === "snapshot" ? (page.blocks as unknown[]) : undefined;
  const snapshotAt =
    input.mode === "snapshot" ? new Date() : undefined;

  const row = await prisma.publishedPage.create({
    data: {
      pageId,
      workspaceId,
      slug,
      mode: input.mode ?? "live",
      snapshotBlocks: snapshotBlocks ? (snapshotBlocks as Prisma.InputJsonValue) : Prisma.JsonNull,
      snapshotAt,
      password: passwordHash,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined,
      seoTitle: input.seoTitle,
      seoDescription: input.seoDescription,
      socialImageUrl: input.socialImageUrl,
      denyIndexing: input.denyIndexing,
      watermark: input.watermark,
      customDomainId: input.customDomainId,
      publishedById: userId,
    },
    include: PUBLISHED_WITH_PAGE,
  });

  // page.published (spec 080, T116): the publication is committed. Publishing is the only path that fires it.
  await publishWorkflowEvents(prisma, [{
    eventId: randomUUID(),
    type: "page.published",
    workspaceId,
    projectId: null,
    actorId: userId,
    item: { kind: "page", id: pageId },
    data: { publishedPageId: row.id, slug },
  }]);

  return { data: rowToDTO(row) };
}

export async function unpublishPage(
  prisma: PrismaClient,
  pageOrRowId: string,
  workspaceId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  // The URL id may be the PublishedPage ROW id (what the web app's Unpublish
  // button sends, from the GET /published-pages list) or the Page id (what
  // assistant tools and the authz tests send): the published row of THIS
  // workspace whose id OR pageId equals it.
  const existing = await prisma.publishedPage.findFirst({
    where: { workspaceId, OR: [{ id: pageOrRowId }, { pageId: pageOrRowId }] },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Published page not found" };

  await prisma.publishedPage.delete({ where: { id: existing.id } });
  return { data: { deleted: true } };
}

export async function updatePublishConfig(
  prisma: PrismaClient,
  pageOrRowId: string,
  workspaceId: string,
  input: UpdatePublishedPageInput,
): Promise<ServiceResult<PublishedPageDTO>> {
  // Same dual-id contract as unpublishPage (see there).
  const existing = await prisma.publishedPage.findFirst({
    where: { workspaceId, OR: [{ id: pageOrRowId }, { pageId: pageOrRowId }] },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Published page not found" };

  if (input.slug && input.slug !== existing.slug) {
    const slugTaken = await prisma.publishedPage.findUnique({
      where: { workspaceId_slug: { workspaceId, slug: input.slug } },
    });
    if (slugTaken) return { error: "CONFLICT", message: "Slug already in use" };
  }

  let passwordHash: string | null | undefined;
  if (input.password === null) {
    passwordHash = null;
  } else if (input.password) {
    passwordHash = await hashPassword(input.password);
  }

  let snapshotBlocks: unknown | undefined;
  let snapshotAt: Date | undefined;
  if (input.mode === "snapshot" && existing.mode !== "snapshot") {
    // pageOrRowId may be the ROW id — the snapshot must come from the row's
    // actual page.
    const page = await prisma.page.findUnique({
      where: { id: existing.pageId },
      include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
    });
    if (page) {
      snapshotBlocks = page.blocks;
      snapshotAt = new Date();
    }
  }

  const updateData: Prisma.PublishedPageUncheckedUpdateInput = {
    slug: input.slug,
    mode: input.mode,
    ...(passwordHash !== undefined ? { password: passwordHash } : {}),
    expiresAt: input.expiresAt === null ? null : input.expiresAt ? new Date(input.expiresAt) : undefined,
    seoTitle: input.seoTitle,
    seoDescription: input.seoDescription,
    socialImageUrl: input.socialImageUrl,
    denyIndexing: input.denyIndexing,
    watermark: input.watermark,
    isActive: input.isActive,
    ...(snapshotBlocks !== undefined ? { snapshotBlocks: snapshotBlocks as Prisma.InputJsonValue, snapshotAt } : {}),
  };
  if (input.customDomainId !== undefined) {
    updateData.customDomainId = input.customDomainId;
  }

  const row = await prisma.publishedPage.update({
    where: { id: existing.id },
    data: updateData,
    include: PUBLISHED_WITH_PAGE,
  });

  return { data: rowToDTO(row) };
}

// ─── Anonymous public read (spec 078 T069) ───────────────────────────────────
//
// GET / POST /public/:workspaceSlug/:pageSlug. The reader is anonymous, so:
//   - everything "not there" (unknown workspace slug, soft-deleted workspace,
//     unknown page slug, inactive publication, soft-deleted page) is ONE
//     404 body — a probe must not learn which slugs exist;
//   - expired stays 410 (the publisher set that deadline deliberately);
//   - the password travels only in the POST body. GET on a protected page
//     answers 401 PASSWORD_REQUIRED whatever is in the query string, so the
//     password never lands in logs or browser history;
//   - wrong POST passwords are capped per client address AND page: 10 in
//     10 minutes, then 429 + Retry-After (Redis INCR/EXPIRE, same mechanics
//     as the /register and demo limiters; on Redis errors the cap FAILS
//     OPEN with a warn log — a limiter outage must not take the reader
//     down). A correct password is never counted, and the limit is checked
//     BEFORE comparing so a capped client cannot use 200-vs-401 as an
//     oracle until the window expires.

const PASSWORD_ATTEMPT_LIMIT = 10;
const PASSWORD_ATTEMPT_WINDOW_SECONDS = 10 * 60;
const passwordAttemptKey = (addressHash: string, publishedPageId: string) =>
  `pubpage:pw:${addressHash}:${publishedPageId}`;

// Same privacy treatment as the demo (/register limiters: demo-session.service.ts,
// oauth.route.ts) — key the counter on a truncated sha256 of the address,
// never the raw address.
function hashPasswordAttemptAddress(address: string): string {
  return createHash("sha256").update(address).digest("hex").slice(0, 24);
}

/** Everything the POST password path needs to cap wrong guesses. */
export type PublicPasswordAttemptContext = {
  redis: Redis;
  address: string;
  log: FastifyBaseLogger;
};

type PasswordAttemptCheck = { limited: false } | { limited: true; retryAfterSeconds: number };

async function checkPasswordAttemptAllowed(
  ctx: PublicPasswordAttemptContext,
  publishedPageId: string,
): Promise<PasswordAttemptCheck> {
  const key = passwordAttemptKey(hashPasswordAttemptAddress(ctx.address), publishedPageId);
  try {
    const raw = await ctx.redis.get(key);
    const count = raw === null ? 0 : parseInt(raw, 10) || 0;
    if (count >= PASSWORD_ATTEMPT_LIMIT) {
      let retryAfterSeconds = PASSWORD_ATTEMPT_WINDOW_SECONDS;
      try {
        const ttl = await ctx.redis.ttl(key);
        if (ttl > 0) retryAfterSeconds = ttl;
      } catch {
        // Keep the full window as the default Retry-After.
      }
      return { limited: true, retryAfterSeconds };
    }
    return { limited: false };
  } catch (err) {
    ctx.log.warn(
      { evt: "publish.public.rate_limit", outcome: "fail_open", err },
      "public page password rate-limit check failed open",
    );
    return { limited: false };
  }
}

/** Counts ONE wrong attempt. Correct passwords never reach this. */
async function recordPasswordAttempt(
  ctx: PublicPasswordAttemptContext,
  publishedPageId: string,
): Promise<void> {
  const key = passwordAttemptKey(hashPasswordAttemptAddress(ctx.address), publishedPageId);
  try {
    const count = await ctx.redis.incr(key);
    if (count === 1) {
      await ctx.redis.expire(key, PASSWORD_ATTEMPT_WINDOW_SECONDS);
    }
  } catch (err) {
    ctx.log.warn(
      { evt: "publish.public.rate_limit", outcome: "record_failed", err },
      "public page wrong-password attempt could not be recorded",
    );
  }
}

/** The address a public reader is keyed on for the wrong-password cap. */
export function publicReaderAddress(request: FastifyRequest): string {
  return clientAddress(request);
}

type PublicPageRow = Prisma.PublishedPageGetPayload<{
  include: { page: { include: { blocks: true } } };
}>;

// ─── Public block allow-list (spec 078 T215, spec 079 task 8) ─────────────────
//
// A public reader gets, for each block, only the fields the reader's renderer
// draws (apps/web/src/components/pages/PublicBlockRenderer.tsx). Every other
// field is dropped: the ids of the page, its authors and timestamps, and any
// content the publisher did not publish — a synced copy's source, a mention's
// page or task title, a form's fields, a whiteboard or embed id. A block type
// that is not on the list (or a synced copy) comes back as an empty placeholder:
// the same id, type, parent and order, with content null and props {}.
// Where the documents did not say what a reader may see, the narrower answer
// was chosen (see the T215 run log).
//
// Spec 079: rows (live rows and stored snapshots alike) are reduced and then
// read through `normalizeBlock` (see "Reducing a stored block" below), so a row
// in any stored shape comes out as the canonical block: `content` is one
// document node, the attributes that live in `props` are there. Then:
//   - the gate is decided on the CANONICAL type, at the top level and in every
//     nested child at any depth: a row under a legacy name (`bulletList`,
//     `numberedList`, `taskList`, `blockquote`, `horizontalRule` ...) is public
//     exactly when its canonical type is on the list below, and is published
//     under that canonical type; a type whose canonical name is not on the
//     list stays a placeholder (nested: an empty island);
//   - a document node is published only when the reader draws it, with only the
//     attributes the reader reads; a mention keeps its type and its label (the
//     text the reader shows, trimmed, at most 200 characters) and nothing else,
//     so an id, a kind or a link does not travel; every other node is dropped.

type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The block types the reader draws. Anything else is a placeholder. */
const PUBLIC_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "callout",
  "codeBlock",
  "divider",
  "image",
  "table",
  "toggle",
  "equation",
  "bookmark",
  "tableOfContents",
  "columnList",
]);

/** The props the reader reads, per block type. */
// A Map, not an object: a stored type such as "constructor" must not find an
// inherited property.
const PUBLIC_PROP_KEYS: ReadonlyMap<string, readonly string[]> = new Map([
  ["heading", ["level"]],
  ["callout", ["icon", "emoji", "color"]],
  ["codeBlock", ["language"]],
  ["image", ["url", "alt", "width"]],
  ["bookmark", ["url", "title"]],
  ["columnList", ["ratio"]],
]);

function publicProps(type: string, props: unknown): JsonRecord {
  const source = isJsonRecord(props) ? props : {};
  const out: JsonRecord = {};
  for (const key of PUBLIC_PROP_KEYS.get(type) ?? []) {
    const value = source[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
}

/** The document nodes the reader draws, and the attributes it reads on each. */
const PUBLIC_NODE_ATTRS: ReadonlyMap<string, readonly string[]> = new Map([
  ["doc", []],
  ["paragraph", []],
  ["heading", ["level"]],
  ["bulletList", []],
  ["orderedList", []],
  ["taskList", []],
  ["listItem", []],
  ["taskItem", ["checked"]],
  ["blockquote", []],
  ["callout", ["icon", "color"]],
  ["codeBlock", ["language"]],
  ["horizontalRule", []],
  ["table", []],
  ["tableRow", []],
  ["tableCell", []],
  ["tableHeader", []],
  ["toggle", []],
  ["toggleSummary", []],
  ["toggleBody", []],
  ["columnList", []],
  ["column", []],
  ["image", ["url", "alt", "width"]],
  ["equation", ["expression"]],
  ["text", []],
  ["hardBreak", []],
  // Inline references: only the label is published (see publicNode), never the attributes.
  ["mention", []],
  ["pageMention", []],
]);

const MAX_PUBLIC_DEPTH = 64;
const MAX_MENTION_LABEL = 200;

/** An island's tag as the reader sees it: a short plain word, else nothing. */
function publicTypeTag(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : "";
}

/** Marks the reader draws: the type, and a link's href. A mark the page schema does not have is not published, nor its type. */
function publicMarks(marks: unknown): JsonRecord[] {
  if (!Array.isArray(marks)) return [];
  const known = (mark: JsonRecord): boolean => typeof mark["type"] === "string" && Object.hasOwn(pageDocSchema.marks, mark["type"]);
  return marks.filter(isJsonRecord).filter(known).map((mark) => {
    const attrs = mark["attrs"];
    const href = isJsonRecord(attrs) ? attrs["href"] : undefined;
    return mark["type"] === "link" && typeof href === "string"
      ? { type: "link", attrs: { href } }
      : { type: mark["type"] };
  });
}

/** An island nested in a toggle or a column: the same allow-list as a block of its own. */
function publicNestedIsland(node: JsonRecord): JsonRecord {
  const attrs = isJsonRecord(node["attrs"]) ? node["attrs"] : {};
  const blockType = canonicalBlockType(publicTypeTag(attrs["blockType"]));
  const synced = isJsonRecord(attrs["props"]) && "_syncedFrom" in attrs["props"];
  const shown = PUBLIC_BLOCK_TYPES.has(blockType) && !synced;
  const bookmark = shown && blockType === "bookmark";
  return {
    type: "island",
    attrs: {
      blockType,
      content: bookmark ? publicBookmarkContent(attrs["content"]) : null,
      props: bookmark ? publicProps(blockType, attrs["props"]) : {},
    },
  };
}

/**
 * A document node with only what the reader uses. A node the reader does not
 * draw is dropped with everything under it.
 */
function publicNode(value: unknown, depth: number): JsonRecord | null {
  if (!isJsonRecord(value) || typeof value["type"] !== "string" || depth > MAX_PUBLIC_DEPTH) return null;
  const type = value["type"];
  if (type === "island") return publicNestedIsland(value);
  const attrKeys = PUBLIC_NODE_ATTRS.get(type);
  if (attrKeys === undefined) return null;

  const out: JsonRecord = { type };
  if (type === "mention" || type === "pageMention") {
    // The label a reader sees, as text only; no id, kind, link or other attribute, and no children.
    const source = isJsonRecord(value["attrs"]) ? value["attrs"]["label"] : undefined;
    const label = typeof source === "string" ? source.trim().slice(0, MAX_MENTION_LABEL) : "";
    if (label !== "") out["attrs"] = { label };
    return out;
  }
  if (type === "text") {
    out["text"] = typeof value["text"] === "string" ? value["text"] : "";
    const marks = publicMarks(value["marks"]);
    if (marks.length > 0) out["marks"] = marks;
    return out;
  }
  const source = isJsonRecord(value["attrs"]) ? value["attrs"] : {};
  const attrs: JsonRecord = {};
  for (const key of attrKeys) {
    const attr = source[key];
    if (typeof attr === "string" || typeof attr === "number" || typeof attr === "boolean") attrs[key] = attr;
  }
  if (Object.keys(attrs).length > 0) out["attrs"] = attrs;
  const children = value["content"];
  if (Array.isArray(children)) {
    out["content"] = children.map((child) => publicNode(child, depth + 1)).filter((n): n is JsonRecord => n !== null);
  }
  return out;
}

function publicBookmarkContent(content: unknown): unknown {
  if (typeof content === "string") return content;
  if (!isJsonRecord(content)) return null;
  const out: JsonRecord = {};
  if (typeof content["url"] === "string") out["url"] = content["url"];
  if (typeof content["text"] === "string") out["text"] = content["text"];
  return out;
}

/**
 * A synced copy carries the source block's content, which lives on another
 * page. It is a placeholder here whatever its type.
 */
function isSyncedCopy(block: JsonRecord): boolean {
  return isJsonRecord(block["props"]) && "_syncedFrom" in block["props"];
}

// ─── Reducing a stored block to what a public reader may be given ────────────
//
// `normalizeBlock` accepts every shape and keeps content it does not recognise
// as visible literal JSON text, which is right for the editor and wrong here.
// So the RAW row is reduced first, to the shapes the public read accepted before
// spec 079 (a string; a document node of the block's own kind; an object with a
// `text` string; list entries that are a string or an object with `text`; table
// rows; a toggle's or a column's `blocks`) and to nothing else. The visibility
// rules (type gate on the canonical type, synced copy, the image content rule)
// are applied to the raw entries of every container, at every depth, BEFORE
// normalising. What is left is normalised, and a block that still reports
// unrecognised content is not published.

/**
 * A reduced block read as the public read reads it: normalised WITHOUT fitting
 * to the page schema (`inspectForReading`), so a node the schema does not have
 * stays where it was and `publicNode` drops it with everything under it, as
 * before fitting existed. Withheld when content was kept as literal JSON text or
 * carried keys nothing reads.
 */
function inspectPublic(block: { id: string; type: string; content: unknown; props: JsonRecord }): {
  block: { content: unknown; props: unknown };
  withheld: boolean;
} {
  const inspected = inspectForReading(block);
  return { block: inspected.block, withheld: inspected.unrecognised };
}

/** The plain text of any content shape, as the reader's text extraction reads it. */
function plainTextOf(node: unknown): string {
  if (typeof node === "string") return node;
  if (isJsonRecord(node)) {
    if (typeof node["text"] === "string") return node["text"];
    const children = node["content"];
    if (Array.isArray(children)) return children.map(plainTextOf).join("");
  }
  return "";
}

function isNodeOf(value: unknown, names: readonly string[]): value is JsonRecord {
  return isJsonRecord(value) && typeof value["type"] === "string" && names.includes(value["type"]);
}

/** Text the reader shows: a string, a document node of the block's own kind (or a `doc`), or `{text}`. */
function reducedText(content: unknown, names: readonly string[]): unknown {
  if (typeof content === "string") return content;
  if (isNodeOf(content, [...names, "doc"])) return content;
  if (isJsonRecord(content) && typeof content["text"] === "string") return { text: content["text"] };
  return null;
}

function reducedListContent(content: unknown, nodeName: string): unknown {
  if (!Array.isArray(content)) return reducedText(content, [nodeName]);
  const items: JsonRecord[] = [];
  for (const entry of content) {
    if (typeof entry === "string") {
      items.push({ text: entry });
    } else if (isJsonRecord(entry) && typeof entry["text"] === "string") {
      items.push(
        typeof entry["checked"] === "boolean"
          ? { text: entry["text"], checked: entry["checked"] }
          : { text: entry["text"] },
      );
    }
  }
  return items;
}

function reducedCellText(cell: unknown): string {
  if (typeof cell === "string") return cell;
  if (Array.isArray(cell)) {
    return cell
      .map((item) => (typeof item === "string" ? item : isJsonRecord(item) && typeof item["text"] === "string" ? item["text"] : ""))
      .join("");
  }
  if (isJsonRecord(cell) && typeof cell["text"] === "string") return cell["text"];
  return "";
}

/**
 * Table rows as plain cell text, the only part of a table the reader draws. A
 * table stored as `{headers, rows}` publishes its headers as row 0, the header
 * row, as the package reads it (phase 8 fix round 1); an empty `headers` adds
 * no row.
 */
function reducedTable(content: unknown): unknown {
  if (isNodeOf(content, ["table"])) return content;
  if (!isJsonRecord(content)) return null;
  const headers = content["headers"];
  const headerRows: unknown[] = Array.isArray(headers) && headers.length > 0 ? [headers] : [];
  const bodyRows = content["rows"];
  if (!Array.isArray(bodyRows) && headerRows.length === 0) return null;
  const rows: string[][] = [];
  for (const row of [...headerRows, ...(Array.isArray(bodyRows) ? bodyRows : [])]) {
    const cells: unknown[] = Array.isArray(row) ? row : isJsonRecord(row) && Array.isArray(row["cells"]) ? row["cells"] : [];
    const texts = cells.map(reducedCellText);
    if (texts.length > 0) rows.push(texts);
  }
  return { rows };
}

/** Block types whose content, once reduced to nothing, leaves nothing to publish. */
const NEEDS_CONTENT: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "quote",
  "callout",
  "codeBlock",
  "equation",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "table",
]);

type ReducedBlock = { type: string; content: unknown; props: JsonRecord };

// ─── One value for one thing ─────────────────────────────────────────────────
//
// The normaliser flags a block whose row holds two different values for one
// output slot (the second would be lost). Ordinary rows do: an image re-pointed
// in the editor changes `props.url` and leaves `content` alone. Before
// normalising, each pair is resolved to the value the public read and reader
// displayed before spec 079, which is the prop first (the old reader drew
// `props.url ?? content`, `props.icon ?? props.emoji`, `props.level`,
// `props.language`, `props.alt`, `props.width`); a node attribute is the
// fallback. Pairs (all `conflict()` sites of packages/page-doc normalize.ts):
//   heading   props.level          > node attrs.level
//   codeBlock props.language       > node attrs.language
//   callout   props.icon > props.emoji > attrs.icon > attrs.emoji  (one `icon`)
//             props.color          > attrs.color
//   image     props.url > string content > node attrs.url
//             props.alt            > node attrs.alt
//             props.width          > node attrs.width
//   equation  content / attrs.expression / props.expression: not reachable, the
//             public props of an equation are empty and its content is one shape.

function present(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function withoutAttrs(node: JsonRecord, keys: readonly string[]): JsonRecord {
  const attrs = isJsonRecord(node["attrs"]) ? { ...node["attrs"] } : {};
  for (const key of keys) delete attrs[key];
  return { ...node, attrs };
}

/** The content and props with every competing value resolved to one. */
function resolveConflicts(type: string, content: unknown, props: JsonRecord): { content: unknown; props: JsonRecord } {
  const attrsOfContent = (name: string): JsonRecord =>
    isNodeOf(content, [name]) && isJsonRecord(content["attrs"]) ? content["attrs"] : {};
  switch (type) {
    case "heading":
      if (isNodeOf(content, ["heading"]) && props["level"] !== undefined) return { content: withoutAttrs(content, ["level"]), props };
      return { content, props };
    case "codeBlock":
      if (isNodeOf(content, ["codeBlock"]) && present(props["language"])) return { content: withoutAttrs(content, ["language"]), props };
      return { content, props };
    case "callout": {
      const attrs = attrsOfContent("callout");
      const icon = [props["icon"], props["emoji"], attrs["icon"], attrs["emoji"]].find(present);
      const { emoji: _emoji, icon: _icon, ...rest } = props;
      const resolved: JsonRecord = icon === undefined ? rest : { ...rest, icon };
      let node = content;
      if (isNodeOf(content, ["callout"])) {
        node = withoutAttrs(content, present(props["color"]) ? ["icon", "emoji", "color"] : ["icon", "emoji"]);
      }
      return { content: node, props: resolved };
    }
    case "image": {
      if (typeof content === "string") return { content: present(props["url"]) ? null : content, props };
      if (isNodeOf(content, ["image"])) {
        const drop = ["url", "alt", "width"].filter((key) => present(props[key]));
        return { content: withoutAttrs(content, drop), props };
      }
      return { content, props };
    }
    default:
      return { content, props };
  }
}

/**
 * One stored block (or one entry nested in a toggle or a column) reduced to
 * what may be published, or null when it must not be (a type that is not
 * shown, decided on the canonical type, or a synced copy).
 */
function reduceBlock(storedType: string, block: JsonRecord): ReducedBlock | null {
  const type = canonicalBlockType(storedType);
  if (!PUBLIC_BLOCK_TYPES.has(type) || isSyncedCopy(block)) return null;
  const resolved = resolveConflicts(type, block["content"], publicProps(type, block["props"]));
  const content = resolved.content;
  const props = resolved.props;
  switch (type) {
    case "paragraph":
    case "quote":
    case "equation":
    case "heading":
    case "callout":
    case "codeBlock":
      return { type, content: reducedText(content, [nodeNameFor(type)]), props };
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem":
      return { type, content: reducedListContent(content, nodeNameFor(type)), props };
    case "table":
      return { type, content: reducedTable(content), props };
    case "toggle":
      return {
        type,
        content: isNodeOf(content, ["toggle"])
          ? content
          : { text: plainTextOf(content), blocks: reducedNested(isJsonRecord(content) ? content["blocks"] : undefined) },
        props,
      };
    case "columnList":
      return { type, content: isNodeOf(content, ["columnList"]) ? content : { columns: reducedColumns(content) }, props };
    case "image":
      return { type, content: typeof content === "string" || isNodeOf(content, ["image"]) ? content : null, props };
    case "bookmark":
      return { type, content: publicBookmarkContent(content), props };
    default:
      return { type, content: null, props: {} };
  }
}

function reducedColumns(content: unknown): JsonRecord[] {
  if (!isJsonRecord(content) || !Array.isArray(content["columns"])) return [];
  const columns: JsonRecord[] = [];
  for (const col of content["columns"]) {
    if (!isJsonRecord(col)) continue;
    if (Array.isArray(col["blocks"])) columns.push({ blocks: reducedNested(col["blocks"]) });
    else if (typeof col["text"] === "string") columns.push({ text: col["text"] });
  }
  return columns;
}

/** A nested entry the reader may not see, in the form `buildNested` keeps as it is. */
function nestedPlaceholder(type: string): JsonRecord {
  return { type: "island", attrs: { blockType: publicTypeTag(type), content: null, props: {} } };
}

/** The raw `blocks` of a toggle or a column, each reduced; the old walk skipped entries without a string `type`. */
function reducedNested(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  const out: unknown[] = [];
  for (const entry of raw) {
    if (!isJsonRecord(entry) || typeof entry["type"] !== "string") continue;
    const reduced = reduceBlock(entry["type"], entry);
    if (reduced === null || (reduced.content === null && NEEDS_CONTENT.has(reduced.type))) {
      out.push(nestedPlaceholder(canonicalBlockType(entry["type"])));
      continue;
    }
    // Nested, only the props that become attributes of the node are kept.
    const child = { type: reduced.type, content: reduced.content, props: reduced.type === "columnList" ? {} : reduced.props };
    // Decided for this child alone: a child whose content is still unrecognised is left out, its siblings and its container stay.
    if (TEXT_BLOCK_TYPES.has(child.type) && inspectPublic({ id: "", ...child }).withheld) {
      out.push(nestedPlaceholder(child.type));
    } else {
      out.push(child);
    }
  }
  return out;
}

/**
 * One stored block as the reader receives it: the six reader fields, `parent`
 * and `order` named as the web reader reads them. The stored row's bookkeeping
 * (page id, authors, timestamps, direction) is not sent. A block that is not
 * shown keeps its stored type and is empty; a shown block carries its canonical
 * type (a legacy name is renamed) and canonical content.
 */
function toPublicBlock(block: JsonRecord, storedType: string): JsonRecord {
  const shell = {
    id: block["id"],
    parent: typeof block["parentBlockId"] === "string" ? block["parentBlockId"] : null,
    order: typeof block["position"] === "number" ? block["position"] : null,
  };
  const hidden = { ...shell, type: storedType, content: null, props: {} };
  const reduced = reduceBlock(storedType, block);
  if (reduced === null) return hidden;
  const { type } = reduced;
  switch (type) {
    case "divider":
    case "tableOfContents":
      return { ...shell, type, content: null, props: {} };
    case "bookmark":
      return { ...shell, type, content: reduced.content, props: reduced.props };
    default:
      break;
  }
  // Nothing publishable is left of this content: the block as the old read gave it.
  if (reduced.content === null && NEEDS_CONTENT.has(type)) return { ...shell, type, content: null, props: reduced.props };
  const inspected = inspectPublic({
    id: typeof block["id"] === "string" ? block["id"] : "",
    type,
    content: reduced.content,
    props: reduced.props,
  });
  if (inspected.withheld) return { ...shell, type, content: null, props: {} };
  return { ...shell, type, content: publicNode(inspected.block.content, 0), props: publicProps(type, inspected.block.props) };
}

function toPublicBlocks(blocks: unknown[]): JsonRecord[] {
  const out: JsonRecord[] = [];
  for (const block of blocks) {
    if (isJsonRecord(block) && typeof block["type"] === "string") out.push(toPublicBlock(block, block["type"]));
  }
  return out;
}

function rowToPublicDTO(row: PublicPageRow, blocks: unknown[]): PublicPublishedPageDTO {
  return {
    slug: row.slug,
    mode: row.mode as "live" | "snapshot",
    pageTitle: row.page.title ?? "Untitled",
    blocks: toPublicBlocks(blocks),
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    socialImageUrl: row.socialImageUrl ? absoluteFileUrl(row.socialImageUrl) : row.socialImageUrl,
    denyIndexing: row.denyIndexing,
    watermark: row.watermark,
    snapshotAt: row.snapshotAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

/** ServiceResult shape of the anonymous public read, as the route consumes it. */
export type DetailedPublicPageResult = DetailedResult<
  PublicPublishedPageDTO & { hasPassword: boolean }
>;

export type GetPublishedPageOptions = {
  /** The page password from the POST body. Omitted on GET. */
  password?: string;
  /** Present on POST: caps wrong guesses per client address + page. */
  attempt?: PublicPasswordAttemptContext;
};

/**
 * The anonymous reader's view of a published page. Without `options.password`
 * (GET) a protected page answers PASSWORD_REQUIRED so the client knows to ask
 * and POST; with it (POST) the password is verified and wrong guesses counted.
 * The returned `hasPassword` drives the route's Cache-Control header and is
 * stripped before the body is sent.
 */
export async function getPublishedPage(
  prisma: PrismaClient,
  workspaceSlug: string,
  pageSlug: string,
  options?: GetPublishedPageOptions,
): Promise<DetailedPublicPageResult> {
  // Soft-deleted workspaces are as "not there" as unknown slugs.
  const workspace = await prisma.workspace.findFirst({
    where: { slug: workspaceSlug, deletedAt: null },
  });
  if (!workspace) return { error: "NOT_FOUND", message: "Not found" };

  const row = await prisma.publishedPage.findUnique({
    where: { workspaceId_slug: { workspaceId: workspace.id, slug: pageSlug } },
    include: {
      page: {
        include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
      },
    },
  });
  // Unknown page slug, inactive publication and soft-deleted page are all the
  // SAME refusal — previously three different 404 messages told a stranger
  // exactly which workspace/page slugs exist.
  if (!row || !row.isActive) return { error: "NOT_FOUND", message: "Not found" };
  if (row.page.deletedAt !== null) return { error: "NOT_FOUND", message: "Not found" };

  if (row.expiresAt && row.expiresAt < new Date()) {
    return { error: "GONE", message: "Published page has expired" };
  }

  const blocks =
    row.mode === "snapshot" && row.snapshotBlocks
      ? (row.snapshotBlocks as unknown[])
      : (row.page.blocks as unknown[]);

  if (row.password) {
    const password = options?.password;
    if (!password) return { error: "PASSWORD_REQUIRED", message: "Password required" };
    const attempt = options?.attempt;
    if (attempt) {
      // The cap is checked BEFORE comparing so a capped client cannot tell a
      // correct guess (200) from a wrong one (429) until the window expires.
      const check = await checkPasswordAttemptAllowed(attempt, row.id);
      if (check.limited) {
        return {
          error: "RATE_LIMITED",
          message: "Too many password attempts. Try again later.",
          details: { retryAfterSeconds: check.retryAfterSeconds },
        };
      }
    }
    const valid = await comparePassword(password, row.password);
    if (!valid) {
      if (attempt) await recordPasswordAttempt(attempt, row.id);
      return { error: "INVALID_PASSWORD", message: "Invalid password" };
    }
  }

  return { data: { ...rowToPublicDTO(row, blocks), hasPassword: !!row.password } };
}

export async function listPublishedPages(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<PublishedPageDTO[]>> {
  const rows = await prisma.publishedPage.findMany({
    where: { workspaceId, page: pageWhere(await getPageAccess(prisma, userId, workspaceId)) },
    orderBy: { createdAt: "desc" },
    include: PUBLISHED_WITH_PAGE,
  });
  return { data: rows.map(rowToDTO) };
}
