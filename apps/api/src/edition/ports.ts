import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { PlanLimits } from "@axon/shared-types";
import type {
  BillingActorType,
  BillingAuditLog,
  PlanSource,
  Prisma,
  BillingState,
  PrismaClient,
  User,
} from "@prisma/client";
import type { DetailedError, ServiceResult } from "../lib/service-result.js";
import type { ManifestEntry } from "../lib/access-manifest.js";
import type { ScheduleDefinition } from "../lib/schedules.js";
import type { EffectivePolicy, PolicyMode } from "../services/policy/policy-resolve.service.js";
import type { AuthClaims } from "../plugins/auth.plugin.js";

/** How a loaded edition module marks a route as anonymously reachable (auth plugin). */
export type PublicPath =
  | { kind: "exact"; method: string; path: string }
  | { kind: "prefix"; path: string }
  | { kind: "pattern"; method: string; pattern: string };

export type EditionPortName = keyof EditionPorts;

export type EditionModuleName = EditionModule["name"];

export type EditionModule = {
  name: "ee" | "cloud" | "community";
  ports: Partial<EditionPorts>;
  /** Edition hooks that must run before routes (e.g. demo sandbox restrictions). */
  registerPlugins?: (app: FastifyInstance) => Promise<void>;
  registerRoutes?: (app: FastifyInstance) => Promise<void>;
  startWorkers?: () => Promise<void>;
  manifest?: Record<string, ManifestEntry>;
  publicPaths?: PublicPath[];
  /** Repeating jobs of this module; registered with the core list before any worker starts. */
  schedules?: readonly ScheduleDefinition[];
};

/** Prisma client or interactive transaction — safe for read/count plan enforcement paths. */
export type BillingDb = Prisma.TransactionClient | PrismaClient;

export type EnforcementMode = "report" | "enforce";

export type EffectivePlanScope =
  | { companyId: string; workspaceId?: never }
  | { workspaceId: string; companyId?: never };

export type EffectivePlanResult = {
  companyId: string;
  planKey: string;
  source: PlanSource;
  billingState: BillingState;
};

export type CompanyCapabilities = {
  recurringTasks: boolean;
  templateComposition: boolean;
  mcp: boolean;
  mcpWrite: boolean;
  customDomains: boolean;
  guestPortals: boolean;
  sso: boolean;
  dataApis: boolean;
  pageAutomations: boolean;
  outboundWebhooks: boolean;
};

export type EntitlementsResult = {
  companyId: string;
  planKey: string;
  source: PlanSource;
  limits: PlanLimits;
  capabilities: CompanyCapabilities;
  seatCap: number | null;
};

export type CompanyUsage = {
  workspaces: number;
  projects: number;
  workflows: number;
  integrations: number;
  pages: number;
  tables: number;
  spaces: number;
  forms: number;
  mcpConnections: number;
  activeWorkflowRules: number;
  workflowRunsThisMonth: number;
};

export type BillingResource =
  | "workspace"
  | "seat"
  | "project"
  | "workflow"
  | "workflowRule"
  | "integration"
  | "page"
  | "table"
  | "space"
  | "form"
  | "company";

export type BillingCapability =
  | "recurringTasks"
  | "templateComposition"
  | "mcp"
  | "mcpWrite"
  | "customDomains"
  | "guestPortals"
  | "sso"
  | "dataApis"
  | "pageAutomations"
  | "outboundWebhooks";

export type AssertScope =
  | { workspaceId: string; companyId?: string; userId?: string }
  | { companyId: string; workspaceId?: string; userId?: string }
  | { userId: string; workspaceId?: string; companyId?: string };

export type AssertOptions = {
  adding?: number;
  actorUserId?: string;
};

export type McpPlanLimits = {
  allowMcpConnections: boolean;
  maxMcpConnections: number | null;
  mcpRateLimitPerMinute: number | null;
  mcpAllowWriteScopes: boolean;
};

export type SeatCounts = {
  billable: number;
  members: number;
  guests: number;
  /** Seats that open invitations hold. */
  pending: number;
};

export type SeatPreviewInput = {
  addUserIds?: string[];
  addEmails?: string[];
  /** They come as guests: free up to the plan's allowance. */
  asGuest?: boolean;
};

export type SeatChargeConfirmationDetails = {
  seatsAdded: number;
  unitAmount: number | null;
  currency: string;
  interval: string;
};

export type RecordBillingAuditInput = {
  companyId: string;
  actorType: BillingActorType;
  actorId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
};

export type RunPauseDecision =
  | { paused: false }
  | { paused: true; planKey: string; reason: string; upgradeUrl: string };

export type VerifiedSessionToken = {
  sub: string;
  fva: [number, number] | null;
  sid: string | null;
};

export type DemoResolveResult = {
  user: User | null;
  workspaceId: string;
  expiresAt: Date;
};

export type PolicyCheckSsoInput = {
  redis: Redis;
  policy: EffectivePolicy;
  claims: AuthClaims;
};

/**
 * Entitlement surface: every function core code (not billing routes, billing
 * workers, admin billing, scripts or tests) imports through edition/entitlements.ts.
 */
export type EntitlementsPort = {
  enforcementMode: () => EnforcementMode;
  getEntitlements: (prisma: BillingDb, scope: EffectivePlanScope) => Promise<EntitlementsResult>;
  getMcpLimits: (prisma: BillingDb, workspaceId: string) => Promise<McpPlanLimits>;
  getEffectivePlan: (prisma: BillingDb, scope: EffectivePlanScope) => Promise<EffectivePlanResult>;
  getCompanyWorkspaceIds: (
    prisma: BillingDb,
    companyId: string,
  ) => Promise<{ allWorkspaceIds: string[]; billableCount: number }>;
  countWorkspaces: (prisma: BillingDb, companyId: string) => Promise<number>;
  countProjects: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countWorkflows: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  turnedOnRuleWhere: (workspaceIds: string[]) => Prisma.WorkflowRuleWhereInput;
  countActiveWorkflowRules: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countWorkflowRunsInPeriod: (prisma: BillingDb, companyId: string, period: string) => Promise<number>;
  countIntegrations: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countPages: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countTables: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countSpaces: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countForms: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countMcpConnections: (prisma: BillingDb, workspaceIds: string[]) => Promise<number>;
  countFreeOwnedCompanies: (prisma: BillingDb, userId: string) => Promise<number>;
  getUsage: (prisma: BillingDb, companyId: string) => Promise<CompanyUsage>;
  assertCanCreate: (
    prisma: BillingDb,
    scope: AssertScope,
    resource: BillingResource,
    opts?: AssertOptions,
  ) => Promise<{ ok: true } | { ok: false; error: DetailedError }>;
  assertCapability: (
    prisma: BillingDb,
    scope: EffectivePlanScope,
    capability: BillingCapability,
    opts?: { actorUserId?: string; dedupeAudit?: boolean },
  ) => Promise<{ ok: true } | { ok: false; error: DetailedError }>;
  countSeats: (prisma: BillingDb, companyId: string) => Promise<SeatCounts>;
  scheduleSeatSync: (companyId: string) => Promise<void>;
  scheduleSeatSyncForUserCompanies: (prisma: BillingDb, userId: string) => Promise<void>;
  countSeatCapAdds: (prisma: BillingDb, companyId: string, input: SeatPreviewInput) => Promise<number>;
  assertSeatChargeConfirmed: (
    prisma: BillingDb,
    companyId: string,
    input: SeatPreviewInput,
    confirmSeatCharge: boolean | undefined,
  ) => Promise<{ ok: true } | { ok: false; error: DetailedError }>;
  recordBillingAudit: (
    prisma: BillingDb,
    input: RecordBillingAuditInput,
  ) => Promise<ServiceResult<BillingAuditLog>>;
  checkCapabilityRunPause: (
    prisma: PrismaClient,
    workspaceId: string,
    capability: BillingCapability,
  ) => Promise<RunPauseDecision>;
  /** One notice to the owners while the pause lasts. */
  notifyAutomationPausedOnce: (prisma: PrismaClient, companyId: string) => Promise<void>;
  /** True when a refused company create may proceed as pending checkout (subscribe intent). */
  allowsPendingCheckoutOnCompanyCap: (error: DetailedError) => boolean;
};

export type AuthProvisionContext = {
  prisma: PrismaClient;
  redis: Redis;
  log: FastifyBaseLogger;
};

/** Thrown from cloud `provisionUser` for refusals that map to HTTP answers in the auth plugin. */
export class AuthProvisionError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "AuthProvisionError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type AuthPort = {
  /** Built-in email/password routes and cookies (community edition only). */
  localAccounts: boolean;
  /** False when this edition cannot verify person session tokens (Clerk secret or AUTH_SECRET). */
  isConfigured: () => boolean;
  verifySessionToken: (token: string) => Promise<VerifiedSessionToken>;
  provisionUser: (sub: string, context: AuthProvisionContext) => Promise<User | null>;
  deleteIdentity: (user: User) => Promise<void>;
  renameIdentity: (user: User, name: string) => Promise<void>;
  /** Cloud only: mint a Clerk sign-in ticket for SSO handoff (ee/sso SAML ACS). */
  createSignInTicket?: (user: User) => Promise<ServiceResult<{ ticket: string }>>;
};

export type CompaniesPort = {
  companyLimit: () => number | null;
  /**
   * Cloud: a person without a company gets one of their own. False in an installation: everybody belongs
   * to its company (services/installation.service.ts), also with an add-on that allows several.
   */
  createsCompanyForNewUser: () => boolean;
};

export type PolicyPort = {
  /** Community treats every stored ssoMode as off so enforcement never blocks. */
  effectiveSsoMode: (mode: PolicyMode) => PolicyMode;
  /** Whether admins may turn the SSO policy on (commercial code is present). */
  ssoPolicyWritable: () => boolean;
  checkSso: (input: PolicyCheckSsoInput) => Promise<boolean | "unknown">;
};

export type DemoPort = {
  resolveToken: (prisma: BillingDb, bearerToken: string) => Promise<DemoResolveResult | null>;
  isDemoUser: (prisma: BillingDb, userId: string) => Promise<boolean>;
  isDemoWorkspace: (prisma: BillingDb, workspaceId: string) => Promise<boolean>;
  /** Whether `demo:` tokens may use the realtime layer (companion / co-editing UAT). */
  demoSocketsEnabled: () => boolean;
  /** Special upload cap for demo sandboxes; `null` = no demo-specific cap (community always null). */
  storageLimitBytes: (isDemoSandbox: boolean) => number | null;
};

export type SitePort = {
  /** First-party acquisition header on sign-in; cloud stores once under UserPreference. */
  onUserSeen: (
    prisma: PrismaClient,
    user: { id: string; createdAt: Date | string },
    headerValue: unknown,
  ) => Promise<void>;
};

/** How the address of an uploaded file is written into content. */
export type FilesPort = {
  /** True: `/uploads/…`. False: the complete address. */
  storesPaths: boolean;
  /** What stands before `/uploads/…`; empty when paths are stored or no address is known. */
  uploadBase: (requestBase?: string) => string;
};

export type EditionPorts = {
  auth: AuthPort;
  companies: CompaniesPort;
  entitlements: EntitlementsPort;
  policy: PolicyPort;
  demo: DemoPort;
  site: SitePort;
  files: FilesPort;
};
