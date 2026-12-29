import type { PrismaClient, MemberRole } from "@prisma/client";
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import { isAdministrator } from "../services/administrators.js";
import { hasCapability, reachesAnyOf } from "../services/permission-resolver.service.js";
import type { PlainCapability, ReachCapability } from "@axon/shared-types";
import { error } from "./response.js";

/**
 * Router-level workspace-membership guard (spec 078, contracts/access-control.md §2).
 *
 * Authenticating the caller is not authorising the request: route plugins look
 * rows up by URL id and the services underneath are also called by assistant
 * tools, workers and bulk operations where the caller is already scoped, so
 * threading a userId through every service is not viable (the reasoning
 * recorded in require-record-access.ts applies to ~34 route files).
 *
 * One `preHandler` per route plugin resolves the owning workspace from the URL
 * ids, requires an ACTIVE membership (isActive = true, workspace not deleted,
 * user not deleted — R5), verifies that other URL ids belong to the resolved
 * parent, and then checks the route's right (a capability or a minimum role,
 * §2a). Every refusal before the right check is the SAME 404 body as a
 * genuinely missing id, so a probe learns nothing about what exists
 * (require-record-access.ts:86-88).
 *
 * A workspace or company id in the request BODY is never used to authorise —
 * only URL params are (R4). When a body id names a destination, the handler
 * membership-checks it separately.
 *
 * Restore routes (POST /base-tables/:tableId/restore, /base-fields/:fieldId/restore)
 * cannot use the plain resolver — it 404s soft-deleted rows, so a legitimate
 * member could never reach them. List the restore route in the plugin-level
 * guard's `except` and give that one route its own
 * `preHandler: workspaceGuard({ resolvers: { tableId: resolveBaseTableAnyState }, rights })`,
 * using the *AnyState resolver, which ignores the row's own deletedAt.
 *
 * Demo-session users hold an ordinary WorkspaceMember row in their own sandbox
 * and nothing anywhere else, so the plain membership check already treats them
 * as strangers outside the sandbox (R10) — no special case here.
 *
 * Query budget: at most TWO database queries per request when no `belongs` and
 * no capability right is involved — one resolver query + one membership query.
 * The membership query is shared with isActiveWorkspaceMember and also fetches
 * the member's role in the same round trip, so minRole routes stay within the
 * budget too.
 */

declare module "fastify" {
  // Interface (not type) — module augmentation requires it; the one allowed
  // exception to the "prefer type" rule.
  interface FastifyRequest {
    /** Set by workspaceGuard after a successful check; the owning workspace. */
    guardedWorkspaceId?: string;
  }
}

/**
 * How to find the owning workspace for one kind of URL id. ONE query per call,
 * via a nested select through relations. Returns null when the row is missing
 * or soft-deleted (deletedAt set where the model has the column), so the guard
 * 404s a deleted row exactly like a missing one. `ownerId` is the person a
 * right with `ofOwner` is measured against; `anyOwnerIds` when it belongs to
 * several people and one of them is enough.
 */
export type WorkspaceResolver = (
  prisma: PrismaClient,
  id: string,
) => Promise<{ workspaceId: string; parentId?: string; ownerId?: string; anyOwnerIds?: string[] } | null>;

export type MinRole = "MEMBER" | "OWNER";

/**
 * What a member needs beyond membership on one route (§2a). With `ofOwner` the
 * scope of the right counts too: "own" reaches what the caller made, "team"
 * what a teammate made. Where any scope but "none" is enough, `anyReach` says
 * why: something new is made, or it is work other people are invited to (the
 * steps of a running routine). `administrator` is for things without a right of
 * their own: the owner and whoever holds the built-in role Admin (spec 088).
 */
export type RouteRight =
  | { capability: ReachCapability; ofOwner: true }
  | { capability: ReachCapability; anyReach: string }
  | { capability: PlainCapability }
  | { administrator: true }
  | { minRole: MinRole };

/** Extra URL ids that must belong to the resolved parent (contract §2 item 4). */
export type BelongsFn = (
  prisma: PrismaClient,
  scope: { workspaceId: string; parentId?: string },
  params: Record<string, string | undefined>,
) => Promise<boolean>;

export type WorkspaceGuardOptions = {
  /** URL param name → resolver for that id. Checked in insertion order. */
  resolvers: Record<string, WorkspaceResolver>;
  /** "METHOD route-pattern" (request.routeOptions.url) → the right it needs. */
  rights?: Record<string, RouteRight>;
  belongs?: BelongsFn;
  /**
   * Whether the thing in the URL is open to this member, when membership alone does not say so: a page of a project
   * they cannot see. False answers like a missing id.
   */
  opens?: (prisma: PrismaClient, params: Record<string, string | undefined>, userId: string) => Promise<boolean>;
  /** "METHOD route-pattern" entries the guard skips entirely (public/self routes). */
  except?: string[];
};

const NOT_FOUND_BODY = error("NOT_FOUND", "Not found");
const FORBIDDEN_BODY = error("FORBIDDEN", "You do not have permission to do this");

const ROLE_RANK: Record<MemberRole, number> = { GUEST: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

type MembershipSnapshot = {
  isActive: boolean;
  role: MemberRole;
  workspace: { deletedAt: Date | null };
  user: { deletedAt: Date | null };
} | null;

/**
 * One query: the membership row with its workspace's and user's soft-delete
 * state and the role, so the guard can right-check without a second round trip.
 */
async function fetchMembership(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<MembershipSnapshot> {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: {
      isActive: true,
      role: true,
      workspace: { select: { deletedAt: true } },
      user: { select: { deletedAt: true } },
    },
  });
}

function isFullyActive(member: NonNullable<MembershipSnapshot>): boolean;
function isFullyActive(member: MembershipSnapshot): member is NonNullable<MembershipSnapshot>;
function isFullyActive(member: MembershipSnapshot): boolean {
  return (
    member !== null &&
    member.isActive &&
    member.workspace.deletedAt === null &&
    member.user.deletedAt === null
  );
}

/**
 * True only for a WorkspaceMember row with isActive true, in a workspace whose
 * deletedAt is null, for a user whose deletedAt is null (R5). One query.
 */
export async function isActiveWorkspaceMember(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  return isFullyActive(await fetchMembership(prisma, workspaceId, userId));
}

/** The answer to a guest who wants to make or change something of the workspace (spec 086 FR-015). */
export const GUEST_REFUSED = { error: "FORBIDDEN", message: "Insufficient permissions" } as const;

/**
 * True for an active member who is not a guest: the answer of `minRole: "MEMBER"` for services that are also called
 * without a route, by an assistant tool for example. One query.
 */
export async function mayChangeWorkspace(prisma: PrismaClient, workspaceId: string, userId: string): Promise<boolean> {
  return hasMinRole(prisma, workspaceId, userId, "MEMBER");
}

/** `minRole` of a route, for whoever does not come through one: the assistant's tools. */
export async function hasMinRole(prisma: PrismaClient, workspaceId: string, userId: string, minRole: MinRole): Promise<boolean> {
  const member = await fetchMembership(prisma, workspaceId, userId);
  return isFullyActive(member) && ROLE_RANK[member.role] >= ROLE_RANK[minRole];
}

function routeKey(method: string, pattern: string | undefined): string {
  return `${method} ${pattern ?? ""}`;
}

export function workspaceGuard(options: WorkspaceGuardOptions): preHandlerHookHandler {
  const except = new Set(options.except ?? []);
  return async function workspaceGuardHook(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> {
    // `except` routes are not member-class (public or self) — skip everything,
    // including the sign-in check, so a public route stays reachable anonymously.
    const key = routeKey(request.method, request.routeOptions?.url);
    if (except.has(key)) return undefined;

    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const params = request.params as Record<string, string | undefined>;
    const prisma = request.server.prisma;

    // (2) Owning workspace from the FIRST URL param that has a resolver, in the
    // plugin's declared order. Resource ids win over a :workspaceId param: on
    // /workspaces/:workspaceId/forms/:formId the form decides, so an attacker
    // pairing their own workspace id with someone else's form resolves the
    // VICTIM's workspace and is refused as its stranger. A failing resolution
    // is terminal (never falls back to :workspaceId), and an agreeing
    // :workspaceId param is verified by string compare right after.
    let scope: Awaited<ReturnType<WorkspaceResolver>> = null;
    let resolverParamMatched = false;
    for (const [paramName, resolver] of Object.entries(options.resolvers)) {
      const id = params[paramName];
      if (!id) continue;
      resolverParamMatched = true;
      scope = await resolver(prisma, id);
      break;
    }
    if (resolverParamMatched) {
      // (2) The id the URL names MUST resolve — a missing OR soft-deleted row
      // answers the same 404 right here. Never fall back to :workspaceId:
      // that would let a member pair their own workspace id with a dead id
      // and act on it (e.g. restore another workspace's deleted table).
      if (!scope) return reply.status(404).send(NOT_FOUND_BODY);
      // A :workspaceId param must AGREE with the resolved workspace — plain
      // string compare, no extra query. The handler may read params.workspaceId
      // as the destination, so a disagreeing pair is refused.
      const urlWorkspaceId = params["workspaceId"];
      if (urlWorkspaceId && urlWorkspaceId !== scope.workspaceId) {
        return reply.status(404).send(NOT_FOUND_BODY);
      }
    } else {
      // Identity fallback ONLY when the URL contains no param with a resolver.
      const wsId = params["workspaceId"];
      if (wsId) scope = { workspaceId: wsId };
    }
    if (!scope) return reply.status(404).send(NOT_FOUND_BODY);

    // (3) Not an active member → the SAME 404 body as a missing id, so a probe
    // cannot distinguish "no such row" from "row in a workspace you cannot see".
    const member = await fetchMembership(prisma, scope.workspaceId, request.user.id);
    if (!isFullyActive(member)) return reply.status(404).send(NOT_FOUND_BODY);

    // (4) Every other id in the URL must belong to the resolved parent.
    if (options.belongs) {
      const ok = await options.belongs(prisma, scope, params);
      if (!ok) return reply.status(404).send(NOT_FOUND_BODY);
    }

    // (4) Closed to this member: the same answer as a missing id.
    if (options.opens && !(await options.opens(prisma, params, request.user.id))) {
      return reply.status(404).send(NOT_FOUND_BODY);
    }

    // (4a) A member knows the workspace exists, so a lacking right is a 403 —
    // nothing is disclosed beyond what membership already showed.
    const right = options.rights?.[key];
    if (right) {
      if ("capability" in right) {
        const allowed = "ofOwner" in right
          ? await reachesAnyOf(prisma, request.user.id, scope.workspaceId, right.capability, scope.anyOwnerIds ?? [scope.ownerId])
          : await hasCapability(prisma, request.user.id, scope.workspaceId, right.capability);
        if (!allowed) return reply.status(403).send(FORBIDDEN_BODY);
      } else if ("administrator" in right) {
        if (!(await isAdministrator(prisma, { workspaceId: scope.workspaceId, userId: request.user.id }))) return reply.status(403).send(FORBIDDEN_BODY);
      } else if (ROLE_RANK[member.role] < ROLE_RANK[right.minRole]) {
        return reply.status(403).send(FORBIDDEN_BODY);
      }
    }

    request.guardedWorkspaceId = scope.workspaceId;
    return undefined;
  };
}

// ─── Resolvers (research R2 id kinds) ────────────────────────────────────────
//
// One exported resolver per model, named for the model so ambiguous kinds
// ("template", "view", "automation", "instance") stay unambiguous. Each is
// ONE query with a nested select. Rows are null on missing OR soft-deleted
// (deletedAt) where the model carries the column.

/** :tableId → BaseTable (direct workspaceId; deletedAt). */
export const resolveBaseTable: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.baseTable.findUnique({ where: { id }, select: { workspaceId: true, deletedAt: true } });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId } : null;
};

/**
 * Restore-route variant: same single query, but the row's own deletedAt is
 * IGNORED so a soft-deleted table still resolves for its members. Missing
 * rows still return null. See the header comment for how a plugin uses it.
 */
export const resolveBaseTableAnyState: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.baseTable.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
};

/** :fieldId → BaseField → table → workspace (BaseField.deletedAt). parentId: tableId. */
export const resolveBaseField: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.baseField.findUnique({
    where: { id },
    select: { tableId: true, deletedAt: true, table: { select: { workspaceId: true } } },
  });
  if (!row || row.deletedAt !== null) return null;
  return { workspaceId: row.table.workspaceId, parentId: row.tableId };
};

/** Restore-route variant of resolveBaseField: ignores the field's deletedAt. */
export const resolveBaseFieldAnyState: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.baseField.findUnique({
    where: { id },
    select: { tableId: true, table: { select: { workspaceId: true } } },
  });
  if (!row) return null;
  return { workspaceId: row.table.workspaceId, parentId: row.tableId };
};

/** :ruleId → BaseTableRule (direct workspaceId + tableId; deletedAt). parentId: tableId. */
export const resolveBaseTableRule: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.baseTableRule.findUnique({
    where: { id },
    select: { workspaceId: true, tableId: true, deletedAt: true },
  });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId, parentId: row.tableId } : null;
};

/** :viewId → BaseView (direct workspaceId; deletedAt). */
export const resolveBaseView: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.baseView.findUnique({ where: { id }, select: { workspaceId: true, deletedAt: true } });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId } : null;
};

/** :viewId → ProjectView → project → workspace (ProjectView has no deletedAt). parentId: projectId. */
export const resolveProjectView: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.projectView.findUnique({
    where: { id },
    select: { projectId: true, project: { select: { workspaceId: true } } },
  });
  return row ? { workspaceId: row.project.workspaceId, parentId: row.projectId } : null;
};

/** :formId → Form (direct workspaceId; deletedAt). */
export const resolveForm: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.form.findUnique({ where: { id }, select: { workspaceId: true, createdById: true, deletedAt: true } });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId, ownerId: row.createdById } : null;
};

/**
 * :submissionId → FormSubmission → form (or page for page-block submissions) →
 * workspace. One query selecting both parents. parentId: formId ?? pageId.
 */
export const resolveFormSubmission: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.formSubmission.findUnique({
    where: { id },
    select: {
      formId: true,
      pageId: true,
      form: { select: { workspaceId: true, createdById: true } },
      page: { select: { workspaceId: true, ownerId: true } },
    },
  });
  if (!row) return null;
  const workspaceId = row.form?.workspaceId ?? row.page?.workspaceId;
  if (!workspaceId) return null;
  return { workspaceId, parentId: row.formId ?? row.pageId ?? undefined, ownerId: row.form?.createdById ?? row.page?.ownerId };
};

/** :automationId → PageAutomation → page → workspace. parentId: pageId. */
export const resolvePageAutomation: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.pageAutomation.findUnique({
    where: { id },
    select: { pageId: true, page: { select: { workspaceId: true } } },
  });
  return row ? { workspaceId: row.page.workspaceId, parentId: row.pageId } : null;
};

/** :automationId → FormAutomation → form → workspace. parentId: formId. */
export const resolveFormAutomation: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.formAutomation.findUnique({
    where: { id },
    select: { formId: true, form: { select: { workspaceId: true, createdById: true } } },
  });
  return row ? { workspaceId: row.form.workspaceId, parentId: row.formId, ownerId: row.form.createdById } : null;
};

/** :templateId → Template — the PROJECT template model (direct workspaceId; no deletedAt). */
export const resolveTemplate: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.template.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
};

/**
 * :templateId → PageTemplate (direct workspaceId, NULLABLE — null for global
 * library templates, which no workspace owns; deletedAt). parentId: none.
 */
export const resolvePageTemplate: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.pageTemplate.findUnique({
    where: { id },
    select: { workspaceId: true, deletedAt: true },
  });
  return row && row.workspaceId !== null && row.deletedAt === null ? { workspaceId: row.workspaceId } : null;
};

/** :templateId → FormProcessTemplate (direct workspaceId; archivedAt is not a delete). */
export const resolveFormProcessTemplate: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.formProcessTemplate.findUnique({ where: { id }, select: { workspaceId: true, createdById: true } });
  return row ? { workspaceId: row.workspaceId, ownerId: row.createdById } : null;
};

/** :templateId → ProcessTemplate — feature-031 project process (direct workspaceId; archivedAt). */
export const resolveProcessTemplate: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.processTemplate.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
};

/** :instanceId → TemplateInstance (page-template instance) → page → workspace. parentId: templateId. */
export const resolveTemplateInstance: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.templateInstance.findUnique({
    where: { id },
    select: { templateId: true, page: { select: { workspaceId: true } } },
  });
  return row ? { workspaceId: row.page.workspaceId, parentId: row.templateId } : null;
};

/** :instanceId → FormProcessInstance (direct workspaceId). parentId: templateId. */
export const resolveFormProcessInstance: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.formProcessInstance.findUnique({
    where: { id },
    select: { workspaceId: true, templateId: true },
  });
  return row ? { workspaceId: row.workspaceId, parentId: row.templateId } : null;
};

/** :wikiId → Wiki (direct workspaceId; no deletedAt). */
export const resolveWiki: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.wiki.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
};

/** :portalId → GuestPortal (direct workspaceId; no deletedAt). */
export const resolveGuestPortal: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.guestPortal.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
};

/** :pageId → Page (direct workspaceId; deletedAt). */
export const resolvePage: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.page.findUnique({ where: { id }, select: { workspaceId: true, deletedAt: true } });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId } : null;
};

/** :scheduleId → PageSchedule (direct workspaceId; no deletedAt). parentId: templateId. */
export const resolvePageSchedule: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.pageSchedule.findUnique({
    where: { id },
    select: { workspaceId: true, templateId: true },
  });
  return row ? { workspaceId: row.workspaceId, parentId: row.templateId } : null;
};

/** :mappingId → IntegrationMapping → integration → workspace. parentId: integrationId. */
export const resolveIntegrationMapping: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.integrationMapping.findUnique({
    where: { id },
    select: { integrationId: true, integration: { select: { workspaceId: true } } },
  });
  return row ? { workspaceId: row.integration.workspaceId, parentId: row.integrationId } : null;
};

/** :reportId → Report (direct workspaceId; deletedAt). */
export const resolveReport: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.report.findUnique({ where: { id }, select: { workspaceId: true, createdById: true, deletedAt: true } });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId, ownerId: row.createdById } : null;
};

/** A widget of a report (widget → report); parentId: reportId. It belongs to the maker of the report. */
export const resolveReportWidget: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.reportWidget.findFirst({ where: { id, deletedAt: null }, select: { reportId: true } });
  const report = row && (await resolveReport(prisma, row.reportId));
  return report && { ...report, parentId: row.reportId };
};

/** :domainId → PublicDomain (direct workspaceId; no deletedAt). */
export const resolvePublicDomain: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.publicDomain.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
};

/** :publishedPageId → PublishedPage (direct workspaceId; no deletedAt). parentId: pageId. */
export const resolvePublishedPage: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.publishedPage.findUnique({
    where: { id },
    select: { workspaceId: true, pageId: true },
  });
  return row ? { workspaceId: row.workspaceId, parentId: row.pageId } : null;
};
