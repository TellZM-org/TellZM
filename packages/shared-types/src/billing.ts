import { z } from "zod";
import type { CompanyBillingDiscount, PublicPlanOffer } from "./billing-offers.js";

// ─── ENUMS (matching Prisma schema) ───────────────────────────

export const BillingIntervalSchema = z.enum(["MONTH", "YEAR"]);
export type BillingInterval = z.infer<typeof BillingIntervalSchema>;

export const BillingCurrencySchema = z.enum(["USD", "SAR"]);
export type BillingCurrency = z.infer<typeof BillingCurrencySchema>;

export const PlanSourceSchema = z.enum(["SUBSCRIPTION", "GRANT", "FREE"]);
export type PlanSource = z.infer<typeof PlanSourceSchema>;

// RESTRICTED (feature 078): a live subscription without paid access — payment
// overdue and the grace period ended.
export const BillingStateSchema = z.enum(["OK", "GRACE", "CANCELLING", "RESTRICTED"]);
export type BillingState = z.infer<typeof BillingStateSchema>;

export const SubscriptionStatusSchema = z.enum([
  "INCOMPLETE",
  "ACTIVE",
  "TRIALING",
  "PAST_DUE",
  "CANCELED",
  "UNPAID",
  "INCOMPLETE_EXPIRED",
  "PAUSED",
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const GrantSourceSchema = z.enum(["ADMIN", "LEGACY_MIGRATION"]);
export type GrantSource = z.infer<typeof GrantSourceSchema>;

export const BillingEventOutcomeSchema = z.enum([
  "PENDING",
  "APPLIED",
  "IGNORED",
  "NEEDS_ATTENTION",
  "FAILED",
]);
export type BillingEventOutcome = z.infer<typeof BillingEventOutcomeSchema>;

export const BillingActorTypeSchema = z.enum(["USER", "SYSTEM", "STRIPE"]);
export type BillingActorType = z.infer<typeof BillingActorTypeSchema>;

// ─── LIMITS & CAPABILITIES ─────────────────────────────────────

export const PLAN_LIMIT_KEYS = [
  "maxWorkspaces",
  "maxSeats",
  "maxProjects",
  "maxWorkflows",
  "maxIntegrations",
  "maxPages",
  "maxTables",
  "maxSpaces",
  "maxForms",
  "maxMcpConnections",
  "mcpRateLimitPerMinute",
  "maxFreeCompaniesPerUser",
  "maxStorageBytes",
  // Spec 080 R11: turned-on workflow rules and workflow runs per UTC month. Optional; null = unlimited.
  "maxActiveWorkflowRules",
  "maxWorkflowRunsPerMonth",
] as const;

export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];

export const PLAN_CAPABILITY_KEYS = [
  "allowRecurringTasks",
  "allowTemplateComposition",
  "allowMcpConnections",
  "mcpAllowWriteScopes",
  "allowCustomDomains",
  "allowGuestPortals",
  "allowSso",
  "allowDataApis",
  "allowPageAutomations",
  "allowOutboundWebhooks",
] as const;

export type PlanCapabilityKey = (typeof PLAN_CAPABILITY_KEYS)[number];

export const PlanLimitsSchema = z
  .object({
    maxWorkspaces: z.number().int().min(0).nullable(),
    maxSeats: z.number().int().min(0).nullable(),
    maxProjects: z.number().int().min(0).nullable(),
    maxWorkflows: z.number().int().min(0).nullable(),
    maxIntegrations: z.number().int().min(0).nullable(),
    maxPages: z.number().int().min(0).nullable(),
    maxTables: z.number().int().min(0).nullable(),
    maxSpaces: z.number().int().min(0).nullable(),
    maxForms: z.number().int().min(0).nullable(),
    maxMcpConnections: z.number().int().min(0).nullable(),
    mcpRateLimitPerMinute: z.number().int().min(0).nullable(),
    maxFreeCompaniesPerUser: z.number().int().min(0).nullable(),
    allowRecurringTasks: z.boolean(),
    allowTemplateComposition: z.boolean(),
    allowMcpConnections: z.boolean(),
    mcpAllowWriteScopes: z.boolean(),
    // Spec 078 T160 (data-model.md "Plan-limit keys"): the seven R25 keys are
    // OPTIONAL with a permissive read-side default — capabilities true,
    // storage unlimited. A stored row without them parses unchanged and gates
    // nothing (consumers read `?? true` / `?? null` / `!== false`) until the
    // backfill script writes the owner-confirmed values (R25). Kept optional
    // rather than z.default() on purpose: parsing a legacy row must not
    // sprout keys that stored rows and fixtures do not carry.
    allowCustomDomains: z.boolean().optional(),
    allowGuestPortals: z.boolean().optional(),
    allowSso: z.boolean().optional(),
    allowDataApis: z.boolean().optional(),
    allowPageAutomations: z.boolean().optional(),
    allowOutboundWebhooks: z.boolean().optional(),
    maxStorageBytes: z.number().int().min(0).nullable().optional(),
    // Spec 080 R11: optional with no default. A stored row without them is unlimited
    // until the backfill writes the owner-confirmed values (plan-limit-backfill.service.ts).
    maxActiveWorkflowRules: z.number().int().min(0).nullable().optional(),
    maxWorkflowRunsPerMonth: z.number().int().min(0).nullable().optional(),
  })
  .strict();

export type PlanLimits = z.infer<typeof PlanLimitsSchema>;

// ─── INPUT / MUTATION SCHEMAS ──────────────────────────────────

const PriceIdSchema = z
  .string()
  .regex(/^price_[a-zA-Z0-9_]+$/, "Price ID must start with price_");

export const BillingPlanInputSchema = z
  .object({
    key: z
      .string()
      .regex(
        /^[A-Z][A-Z0-9_]{1,31}$/,
        "Key must match ^[A-Z][A-Z0-9_]{1,31}$"
      ),
    name: z.string().trim().min(1).max(60),
    description: z.string().max(500).optional().nullable(),
    displayOrder: z.number().int().default(0),
    offered: z.boolean().default(false),
    guestAllowancePerSeat: z.number().int().min(0).default(2),
    priceMonthlyUsd: PriceIdSchema.optional().nullable(),
    priceYearlyUsd: PriceIdSchema.optional().nullable(),
    priceMonthlySar: PriceIdSchema.optional().nullable(),
    priceYearlySar: PriceIdSchema.optional().nullable(),
    limits: PlanLimitsSchema,
  })
  .superRefine((val, ctx) => {
    if (val.offered === true) {
      const priceFields = [
        "priceMonthlyUsd",
        "priceYearlyUsd",
        "priceMonthlySar",
        "priceYearlySar",
      ] as const;
      for (const field of priceFields) {
        if (!val[field]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} is required when plan is offered`,
          });
        }
      }
    }
  });

export type BillingPlanInput = z.infer<typeof BillingPlanInputSchema>;

export const BillingPlanUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(500).optional().nullable(),
  displayOrder: z.number().int().optional(),
  offered: z.boolean().optional(),
  guestAllowancePerSeat: z.number().int().min(0).optional(),
  priceMonthlyUsd: PriceIdSchema.optional().nullable(),
  priceYearlyUsd: PriceIdSchema.optional().nullable(),
  priceMonthlySar: PriceIdSchema.optional().nullable(),
  priceYearlySar: PriceIdSchema.optional().nullable(),
  limits: PlanLimitsSchema.optional(),
});

export type BillingPlanUpdate = z.infer<typeof BillingPlanUpdateSchema>;

export const CheckoutInputSchema = z.object({
  planKey: z.string().min(1),
  interval: BillingIntervalSchema,
  currency: BillingCurrencySchema,
  // Spec 085: the entered code, and the first payment the owner was shown.
  code: z.string().trim().min(1).max(80).optional(),
  expectedFirstPayment: z.number().int().min(0).optional(),
});

export type CompanyCheckoutInput = z.infer<typeof CheckoutInputSchema>;
export type CheckoutSessionInput = z.infer<typeof CheckoutInputSchema>;

export const SeatPreviewInputSchema = z
  .object({
    addUserIds: z.array(z.string().min(1)).optional(),
    addEmails: z.array(z.string().email()).optional(),
    workspaceId: z.string().min(1).optional(),
  })
  .refine(
    (data) =>
      (data.addUserIds !== undefined && data.addUserIds.length > 0) ||
      (data.addEmails !== undefined && data.addEmails.length > 0),
    {
      message: "At least one of addUserIds or addEmails must be non-empty",
    }
  );

export type SeatPreviewInput = z.infer<typeof SeatPreviewInputSchema>;

export const GrantInputSchema = z
  .object({
    companyId: z.string().min(1),
    planKey: z.string().min(1),
    seatAllowance: z.number().int().min(1),
    expiresAt: z.string().datetime(),
    reason: z.string().trim().min(5).max(500),
  })
  .refine(
    (data) => {
      const expiry = new Date(data.expiresAt).getTime();
      const now = Date.now();
      const maxFuture = now + 366 * 24 * 60 * 60 * 1000;
      return expiry > now && expiry <= maxFuture;
    },
    {
      message: "expiresAt must be in the future and at most 12 months (366 days) ahead",
      path: ["expiresAt"],
    }
  );

export type GrantInput = z.infer<typeof GrantInputSchema>;

export const GrantUpdateSchema = z
  .object({
    expiresAt: z.string().datetime(),
    seatAllowance: z.number().int().min(1).optional(),
    reason: z.string().trim().min(5).max(500),
  })
  .refine(
    (data) => {
      const expiry = new Date(data.expiresAt).getTime();
      const now = Date.now();
      const maxFuture = now + 366 * 24 * 60 * 60 * 1000;
      return expiry > now && expiry <= maxFuture;
    },
    {
      message: "expiresAt must be in the future and at most 12 months (366 days) ahead",
      path: ["expiresAt"],
    }
  );

export type GrantUpdate = z.infer<typeof GrantUpdateSchema>;

export const GrantRevokeSchema = z.object({
  reason: z.string().trim().min(5).max(500),
});

export type GrantRevoke = z.infer<typeof GrantRevokeSchema>;

export const LegacyRunSchema = z
  .object({
    expiresAt: z.string().datetime(),
    companyIds: z.array(z.string().min(1)).optional(),
    // Per-company edited seat allowance from the preview (companyId → allowance).
    allowances: z.record(z.string().min(1), z.number().int().min(1)).optional(),
  })
  .refine(
    (data) => {
      const expiry = new Date(data.expiresAt).getTime();
      const now = Date.now();
      const maxFuture = now + 366 * 24 * 60 * 60 * 1000;
      return expiry > now && expiry <= maxFuture;
    },
    {
      message: "expiresAt must be in the future and at most 12 months (366 days) ahead",
      path: ["expiresAt"],
    }
  );

export type LegacyRunInput = z.infer<typeof LegacyRunSchema>;

// ─── ERROR CODES & DETAILS ─────────────────────────────────────

export const PLAN_LIMIT_EXCEEDED = "PLAN_LIMIT_EXCEEDED" as const;
export const PLAN_CAPABILITY_REQUIRED = "PLAN_CAPABILITY_REQUIRED" as const;
export const SUBSCRIPTION_EXISTS = "SUBSCRIPTION_EXISTS" as const;
export const PLAN_NOT_OFFERED = "PLAN_NOT_OFFERED" as const;
export const PRICE_NOT_CONFIGURED = "PRICE_NOT_CONFIGURED" as const;
export const PRICE_INVALID = "PRICE_INVALID" as const;
export const GRANT_EXISTS = "GRANT_EXISTS" as const;
export const NO_STRIPE_CUSTOMER = "NO_STRIPE_CUSTOMER" as const;

export const BILLING_ERROR_CODES = {
  PLAN_LIMIT_EXCEEDED,
  PLAN_CAPABILITY_REQUIRED,
  SUBSCRIPTION_EXISTS,
  PLAN_NOT_OFFERED,
  PRICE_NOT_CONFIGURED,
  PRICE_INVALID,
  GRANT_EXISTS,
  NO_STRIPE_CUSTOMER,
} as const;

export type BillingErrorCode =
  | typeof PLAN_LIMIT_EXCEEDED
  | typeof PLAN_CAPABILITY_REQUIRED
  | typeof SUBSCRIPTION_EXISTS
  | typeof PLAN_NOT_OFFERED
  | typeof PRICE_NOT_CONFIGURED
  | typeof PRICE_INVALID
  | typeof GRANT_EXISTS
  | typeof NO_STRIPE_CUSTOMER;

export type PlanLimitExceededDetails = {
  resource: string;
  current: number;
  limit: number;
  planKey: string;
  companyId: string;
  upgradeUrl: string;
};

export type PlanCapabilityRequiredDetails = {
  capability: string;
  planKey: string;
  upgradeUrl: string;
};

// ─── DTO TYPES ─────────────────────────────────────────────────

export type ResourceUsage = {
  current: number;
  limit: number | null;
};

export type CompanyBillingUsage = {
  workspaces: ResourceUsage;
  /** For people who manage the plan: the total would tell others about projects closed to them (spec 086). */
  projects?: ResourceUsage;
  workflows: ResourceUsage;
  integrations: ResourceUsage;
  /** As `projects`. */
  pages?: ResourceUsage;
  tables: ResourceUsage;
  spaces: ResourceUsage;
  forms: ResourceUsage;
  mcpConnections: ResourceUsage;
  /** Turned-on workflow rules against maxActiveWorkflowRules (spec 080 R11). Optional until the web reads it. */
  activeWorkflowRules?: ResourceUsage;
  /** Workflow runs this UTC month against maxWorkflowRunsPerMonth (spec 080 R11). Optional until the web reads it. */
  workflowRunsThisMonth?: ResourceUsage;
};

export type CompanyBillingPlanInfo = {
  key: string;
  name: string;
  source: PlanSource;
};

export type CompanyBillingSubscriptionInfo = {
  interval: BillingInterval;
  currency: BillingCurrency;
  quantity: number;
  unitAmount: number | null;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
  /** The running discount (spec 085). Every member who may read the page gets it. */
  discount?: CompanyBillingDiscount | null;
};

export type CompanyBillingGrantInfo = {
  planKey: string;
  seatAllowance: number;
  expiresAt: string;
};

export type CompanyBillingSeatsInfo = {
  billable: number;
  members: number;
  guests: number;
  guestAllowance: number;
  cap: number | null;
};

export type CompanyBillingCapabilities = {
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

/** Storage usage against the plan's maxStorageBytes (null = unlimited). */
export type CompanyBillingStorageUsage = {
  usedBytes: number;
  limitBytes: number | null;
};

export type CompanyBillingSummary = {
  plan: CompanyBillingPlanInfo;
  billingState: BillingState;
  subscription: CompanyBillingSubscriptionInfo | null;
  grant: CompanyBillingGrantInfo | null;
  seats: CompanyBillingSeatsInfo;
  usage: CompanyBillingUsage;
  /** As `usage.projects`: files of closed projects count too. */
  storage: CompanyBillingStorageUsage | null;
  capabilities: CompanyBillingCapabilities;
  canManage: boolean;
};

export type OfferedPlanPrices = {
  MONTH: {
    USD: number | null;
    SAR: number | null;
  };
  YEAR: {
    USD: number | null;
    SAR: number | null;
  };
};

export type OfferedPlan = {
  key: string;
  name: string;
  description: string | null;
  displayOrder: number;
  limits: PlanLimits;
  guestAllowancePerSeat: number;
  prices: OfferedPlanPrices;
  /** Offers that apply by themselves now, only on GET /public/plans (spec 085). */
  offers?: PublicPlanOffer[];
};

// ─── PUBLIC PLANS (spec 078 T122, GET /public/plans) ──────────

/** The free plan as the pricing page renders it — name + limits, nothing else. */
export type PublicFreePlan = {
  name: string;
  limits: PlanLimits;
};

/**
 * Body of GET /public/plans (contracts/api-changes.md). Carries only what a
 * price list needs: no Stripe price ids, no database ids.
 */
export type PublicPlans = {
  plans: OfferedPlan[];
  free: PublicFreePlan | null;
};

// Spec 078 US8 (T173/T174): `restricted` counts companies in the RESTRICTED
// billing state (payment overdue, grace ended) SEPARATELY from free ones.
// `mrr` is recurring revenue per currency in minor units — USD and SAR are
// never summed together; each is `Subscription.unitAmount × quantity`, with
// YEAR subscriptions divided by twelve.
export type AdminBillingOverview = {
  paying: {
    byPlan: Record<string, number>;
  };
  grace: number;
  granted: {
    byPlan: Record<string, number>;
    expiringIn30d: number;
  };
  free: number;
  restricted: number;
  needsAttentionEvents: number;
  failedEvents: number;
  mrr: {
    USD: number;
    SAR: number;
  };
};

export type SeatPreviewResponse = {
  seatsAdded: number;
  newQuantity: number;
  cap: number | null;
  overCap: boolean;
  upcomingInvoiceDelta: {
    amount: number;
    currency: BillingCurrency;
  } | null;
};
