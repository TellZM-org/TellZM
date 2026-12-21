import type { PlanLimits } from "@axon/shared-types";
import type { BillingAuditLog, Prisma } from "@prisma/client";
import { workflowUsagePeriod } from "../../services/workflow/usage-period.js";
import type {
  AssertOptions,
  AssertScope,
  BillingCapability,
  BillingDb,
  BillingResource,
  CompanyCapabilities,
  EffectivePlanResult,
  EffectivePlanScope,
  EntitlementsPort,
  EntitlementsResult,
  McpPlanLimits,
  RecordBillingAuditInput,
  RunPauseDecision,
  SeatChargeConfirmationDetails,
  SeatCounts,
  SeatPreviewInput,
} from "../ports.js";

const UNLIMITED_LIMITS: PlanLimits = {
  maxWorkspaces: null,
  maxSeats: null,
  maxProjects: null,
  maxWorkflows: null,
  maxIntegrations: null,
  maxPages: null,
  maxTables: null,
  maxSpaces: null,
  maxForms: null,
  maxMcpConnections: null,
  mcpRateLimitPerMinute: null,
  maxFreeCompaniesPerUser: null,
  allowRecurringTasks: true,
  allowTemplateComposition: true,
  allowMcpConnections: true,
  mcpAllowWriteScopes: true,
  allowCustomDomains: true,
  allowGuestPortals: true,
  allowSso: true,
  allowDataApis: true,
  allowPageAutomations: true,
  allowOutboundWebhooks: true,
  maxStorageBytes: null,
  maxActiveWorkflowRules: null,
  maxWorkflowRunsPerMonth: null,
};

const ALL_CAPABILITIES: CompanyCapabilities = {
  recurringTasks: true,
  templateComposition: true,
  mcp: true,
  mcpWrite: true,
  customDomains: true,
  guestPortals: true,
  sso: true,
  dataApis: true,
  pageAutomations: true,
  outboundWebhooks: true,
};

async function resolveCompanyId(prisma: BillingDb, scope: EffectivePlanScope): Promise<string> {
  if ("companyId" in scope && scope.companyId) return scope.companyId;
  const workspaceId = scope.workspaceId;
  const workspace = await prisma.workspace.findFirst({
    where: { id: workspaceId, deletedAt: null },
    select: { companyId: true },
  });
  if (!workspace) {
    throw new Error(`Workspace ${workspaceId} not found`);
  }
  return workspace.companyId;
}

async function readEffectivePlan(prisma: BillingDb, scope: EffectivePlanScope): Promise<EffectivePlanResult> {
  const companyId = await resolveCompanyId(prisma, scope);
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { effectivePlanKey: true, effectivePlanSource: true, billingState: true },
  });
  if (!company) {
    throw new Error(`Company ${companyId} not found`);
  }
  return {
    companyId,
    planKey: company.effectivePlanKey,
    source: company.effectivePlanSource,
    billingState: company.billingState,
  };
}

export async function getCompanyWorkspaceIds(
  prisma: BillingDb,
  companyId: string,
): Promise<{ allWorkspaceIds: string[]; billableCount: number }> {
  const workspaces = await prisma.workspace.findMany({
    where: { companyId, deletedAt: null },
    select: { id: true, isPersonal: true, isDemoSandbox: true },
  });
  const billableWorkspaces = workspaces.filter((w) => !w.isPersonal && !w.isDemoSandbox);
  return {
    allWorkspaceIds: workspaces.map((w) => w.id),
    billableCount: billableWorkspaces.length,
  };
}

export function turnedOnRuleWhere(workspaceIds: string[]): Prisma.WorkflowRuleWhereInput {
  return {
    isActive: true,
    pausedReason: null,
    workflow: { isActive: true, workspaceId: { in: workspaceIds } },
  };
}

async function countProjects(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.project.count({
    where: { workspaceId: { in: workspaceIds }, archivedAt: null, deletedAt: null },
  });
}

async function countWorkflows(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.workflow.count({ where: { workspaceId: { in: workspaceIds } } });
}

async function countActiveWorkflowRules(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.workflowRule.count({ where: turnedOnRuleWhere(workspaceIds) });
}

async function countWorkflowRunsInPeriod(
  prisma: BillingDb,
  companyId: string,
  period: string,
): Promise<number> {
  const row = await prisma.workflowUsage.findUnique({
    where: { companyId_period: { companyId, period } },
    select: { runs: true },
  });
  return row?.runs ?? 0;
}

async function countIntegrations(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.integration.count({
    where: { workspaceId: { in: workspaceIds }, archivedAt: null },
  });
}

async function countPages(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.page.count({ where: { workspaceId: { in: workspaceIds }, deletedAt: null } });
}

async function countTables(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.baseTable.count({
    where: {
      workspaceId: { in: workspaceIds },
      deletedAt: null,
      isSystemGtd: false,
      space: null,
      forms: { none: {} },
      NOT: [{ name: { startsWith: "__system_" } }],
    },
  });
}

async function countSpaces(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.space.count({ where: { workspaceId: { in: workspaceIds }, deletedAt: null } });
}

async function countForms(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.form.count({ where: { workspaceId: { in: workspaceIds }, deletedAt: null } });
}

async function countMcpConnections(prisma: BillingDb, workspaceIds: string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  return prisma.assistantConnection.count({
    where: { workspaceId: { in: workspaceIds }, revokedAt: null },
  });
}

async function countFreeOwnedCompanies(prisma: BillingDb, userId: string): Promise<number> {
  return prisma.companyMember.count({
    where: {
      userId,
      role: "OWNER",
      isActive: true,
      archivedAt: null,
      company: {
        deletedAt: null,
        effectivePlan: { isFree: true },
        OR: [
          { pendingCheckoutUntil: null },
          { subscriptions: { some: { endedAt: null } } },
        ],
      },
    },
  });
}

export const communityEntitlements: EntitlementsPort = {
  enforcementMode() {
    return "enforce";
  },

  async getEffectivePlan(prisma, scope) {
    return readEffectivePlan(prisma, scope);
  },

  async getEntitlements(prisma, scope): Promise<EntitlementsResult> {
    const planInfo = await readEffectivePlan(prisma, scope);
    return {
      companyId: planInfo.companyId,
      planKey: planInfo.planKey,
      source: planInfo.source,
      limits: UNLIMITED_LIMITS,
      capabilities: ALL_CAPABILITIES,
      seatCap: null,
    };
  },

  async getMcpLimits(): Promise<McpPlanLimits> {
    return {
      allowMcpConnections: true,
      maxMcpConnections: null,
      mcpRateLimitPerMinute: null,
      mcpAllowWriteScopes: true,
    };
  },

  getCompanyWorkspaceIds,
  async countWorkspaces(prisma, companyId) {
    const { billableCount } = await getCompanyWorkspaceIds(prisma, companyId);
    return billableCount;
  },
  countProjects,
  countWorkflows,
  turnedOnRuleWhere,
  countActiveWorkflowRules,
  countWorkflowRunsInPeriod,
  countIntegrations,
  countPages,
  countTables,
  countSpaces,
  countForms,
  countMcpConnections,
  countFreeOwnedCompanies,

  async getUsage(prisma, companyId) {
    const { allWorkspaceIds, billableCount } = await getCompanyWorkspaceIds(prisma, companyId);
    if (allWorkspaceIds.length === 0) {
      return {
        workspaces: 0,
        projects: 0,
        workflows: 0,
        integrations: 0,
        pages: 0,
        tables: 0,
        spaces: 0,
        forms: 0,
        mcpConnections: 0,
        activeWorkflowRules: 0,
        workflowRunsThisMonth: 0,
      };
    }
    const period = workflowUsagePeriod();
    const [
      projects,
      workflows,
      integrations,
      pages,
      tables,
      spaces,
      forms,
      mcpConnections,
      activeWorkflowRules,
      workflowRunsThisMonth,
    ] = await Promise.all([
      countProjects(prisma, allWorkspaceIds),
      countWorkflows(prisma, allWorkspaceIds),
      countIntegrations(prisma, allWorkspaceIds),
      countPages(prisma, allWorkspaceIds),
      countTables(prisma, allWorkspaceIds),
      countSpaces(prisma, allWorkspaceIds),
      countForms(prisma, allWorkspaceIds),
      countMcpConnections(prisma, allWorkspaceIds),
      countActiveWorkflowRules(prisma, allWorkspaceIds),
      countWorkflowRunsInPeriod(prisma, companyId, period),
    ]);
    return {
      workspaces: billableCount,
      projects,
      workflows,
      integrations,
      pages,
      tables,
      spaces,
      forms,
      mcpConnections,
      activeWorkflowRules,
      workflowRunsThisMonth,
    };
  },

  async assertCanCreate(
    _prisma: BillingDb,
    _scope: AssertScope,
    _resource: BillingResource,
    _opts?: AssertOptions,
  ) {
    return { ok: true as const };
  },

  async assertCapability(
    _prisma: BillingDb,
    _scope: EffectivePlanScope,
    _capability: BillingCapability,
    _opts?: { actorUserId?: string; dedupeAudit?: boolean },
  ) {
    return { ok: true as const };
  },

  async countSeats(): Promise<SeatCounts> {
    return { billable: 0, members: 0, guests: 0, pending: 0 };
  },

  async scheduleSeatSync(_companyId: string) {},

  async scheduleSeatSyncForUserCompanies(_prisma: BillingDb, _userId: string) {},

  async countSeatCapAdds(_prisma: BillingDb, _companyId: string, _input: SeatPreviewInput) {
    return 0;
  },

  async assertSeatChargeConfirmed(
    _prisma: BillingDb,
    _companyId: string,
    _input: SeatPreviewInput,
    _confirmSeatCharge: boolean | undefined,
  ) {
    return { ok: true as const };
  },

  async recordBillingAudit(_prisma: BillingDb, _input: RecordBillingAuditInput) {
    const stub: BillingAuditLog = {
      id: "community_no_audit",
      companyId: _input.companyId,
      actorType: _input.actorType,
      actorId: _input.actorId ?? null,
      action: _input.action,
      before: null,
      after: null,
      reason: _input.reason ?? null,
      createdAt: new Date(0),
    };
    return { data: stub };
  },

  async checkCapabilityRunPause(): Promise<RunPauseDecision> {
    return { paused: false };
  },

  async notifyAutomationPausedOnce() {},

  allowsPendingCheckoutOnCompanyCap() {
    return false;
  },
};
