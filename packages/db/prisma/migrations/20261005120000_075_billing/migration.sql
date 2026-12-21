-- CreateEnum
CREATE TYPE "BillingInterval" AS ENUM ('MONTH', 'YEAR');

-- CreateEnum
CREATE TYPE "BillingCurrency" AS ENUM ('USD', 'SAR');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('INCOMPLETE', 'ACTIVE', 'TRIALING', 'PAST_DUE', 'CANCELED', 'UNPAID', 'INCOMPLETE_EXPIRED', 'PAUSED');

-- CreateEnum
CREATE TYPE "GrantSource" AS ENUM ('ADMIN', 'LEGACY_MIGRATION');

-- CreateEnum
CREATE TYPE "BillingEventOutcome" AS ENUM ('PENDING', 'APPLIED', 'IGNORED', 'NEEDS_ATTENTION', 'FAILED');

-- CreateEnum
CREATE TYPE "BillingActorType" AS ENUM ('USER', 'SYSTEM', 'STRIPE');

-- CreateEnum
CREATE TYPE "PlanSource" AS ENUM ('SUBSCRIPTION', 'GRANT', 'FREE');

-- CreateEnum
CREATE TYPE "BillingState" AS ENUM ('OK', 'GRACE', 'CANCELLING');

-- CreateTable: BillingPlan
CREATE TABLE "BillingPlan" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "offered" BOOLEAN NOT NULL DEFAULT false,
    "isFree" BOOLEAN NOT NULL DEFAULT false,
    "priceMonthlyUsd" TEXT,
    "priceYearlyUsd" TEXT,
    "priceMonthlySar" TEXT,
    "priceYearlySar" TEXT,
    "guestAllowancePerSeat" INTEGER NOT NULL DEFAULT 2,
    "limits" JSONB NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "BillingPlan_pkey" PRIMARY KEY ("key")
);

-- CreateIndex: BillingPlan price IDs
CREATE UNIQUE INDEX "BillingPlan_priceMonthlyUsd_key" ON "BillingPlan"("priceMonthlyUsd");
CREATE UNIQUE INDEX "BillingPlan_priceYearlyUsd_key" ON "BillingPlan"("priceYearlyUsd");
CREATE UNIQUE INDEX "BillingPlan_priceMonthlySar_key" ON "BillingPlan"("priceMonthlySar");
CREATE UNIQUE INDEX "BillingPlan_priceYearlySar_key" ON "BillingPlan"("priceYearlySar");

-- Seed initial catalog plans so FK from Company(effectivePlanKey) will not fail on existing rows
INSERT INTO "BillingPlan" ("key", "name", "description", "displayOrder", "offered", "isFree", "priceMonthlyUsd", "priceYearlyUsd", "priceMonthlySar", "priceYearlySar", "guestAllowancePerSeat", "limits", "archivedAt", "createdAt", "updatedAt", "updatedById")
VALUES
('FREE', 'Free', NULL, 0, false, true, NULL, NULL, NULL, NULL, 2, '{"maxWorkspaces":1,"maxSeats":5,"maxProjects":3,"maxWorkflows":0,"maxIntegrations":0,"maxPages":null,"maxTables":null,"maxSpaces":null,"maxForms":null,"maxMcpConnections":0,"mcpRateLimitPerMinute":0,"maxFreeCompaniesPerUser":1,"allowRecurringTasks":false,"allowTemplateComposition":false,"allowMcpConnections":false,"mcpAllowWriteScopes":false}'::jsonb, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL),
('STARTER', 'Starter', NULL, 1, false, false, NULL, NULL, NULL, NULL, 2, '{"maxWorkspaces":null,"maxSeats":null,"maxProjects":10,"maxWorkflows":5,"maxIntegrations":2,"maxPages":null,"maxTables":null,"maxSpaces":null,"maxForms":null,"maxMcpConnections":2,"mcpRateLimitPerMinute":30,"maxFreeCompaniesPerUser":null,"allowRecurringTasks":true,"allowTemplateComposition":false,"allowMcpConnections":true,"mcpAllowWriteScopes":false}'::jsonb, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL),
('PRO', 'Pro', NULL, 2, false, false, NULL, NULL, NULL, NULL, 2, '{"maxWorkspaces":null,"maxSeats":null,"maxProjects":null,"maxWorkflows":null,"maxIntegrations":null,"maxPages":null,"maxTables":null,"maxSpaces":null,"maxForms":null,"maxMcpConnections":10,"mcpRateLimitPerMinute":60,"maxFreeCompaniesPerUser":null,"allowRecurringTasks":true,"allowTemplateComposition":true,"allowMcpConnections":true,"mcpAllowWriteScopes":true}'::jsonb, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL),
('ENTERPRISE', 'Enterprise', NULL, 3, false, false, NULL, NULL, NULL, NULL, 2, '{"maxWorkspaces":null,"maxSeats":null,"maxProjects":null,"maxWorkflows":null,"maxIntegrations":null,"maxPages":null,"maxTables":null,"maxSpaces":null,"maxForms":null,"maxMcpConnections":null,"mcpRateLimitPerMinute":120,"maxFreeCompaniesPerUser":null,"allowRecurringTasks":true,"allowTemplateComposition":true,"allowMcpConnections":true,"mcpAllowWriteScopes":true}'::jsonb, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL)
ON CONFLICT ("key") DO NOTHING;

-- AlterTable: Company
ALTER TABLE "Company" ADD COLUMN "billingState" "BillingState" NOT NULL DEFAULT 'OK',
ADD COLUMN "effectivePlanComputedAt" TIMESTAMP(3),
ADD COLUMN "effectivePlanKey" TEXT NOT NULL DEFAULT 'FREE',
ADD COLUMN "effectivePlanSource" "PlanSource" NOT NULL DEFAULT 'FREE',
ADD COLUMN "pendingCheckoutUntil" TIMESTAMP(3),
ADD COLUMN "stripeCustomerId" TEXT;

-- CreateTable: Subscription
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "currency" "BillingCurrency" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "stripeCustomerId" TEXT NOT NULL,
    "stripeSubscriptionId" TEXT NOT NULL,
    "stripeSubscriptionItemId" TEXT NOT NULL,
    "stripePriceId" TEXT NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "graceEndsAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PlanGrant
CREATE TABLE "PlanGrant" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "seatAllowance" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "grantedById" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revokeReason" TEXT,
    "source" "GrantSource" NOT NULL,
    "noticesSent" JSONB NOT NULL DEFAULT '{}',
    "expiredProcessedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable: BillingEvent
CREATE TABLE "BillingEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "outcome" "BillingEventOutcome" NOT NULL DEFAULT 'PENDING',
    "companyId" TEXT,
    "detail" JSONB,

    CONSTRAINT "BillingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable: BillingAuditLog
CREATE TABLE "BillingAuditLog" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "actorType" "BillingActorType" NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripeSubscriptionId_key" ON "Subscription"("stripeSubscriptionId");

-- CreateIndex
CREATE INDEX "BillingAuditLog_companyId_createdAt_idx" ON "BillingAuditLog"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Company_stripeCustomerId_key" ON "Company"("stripeCustomerId");

-- CreateIndex
CREATE INDEX "Company_effectivePlanKey_idx" ON "Company"("effectivePlanKey");

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_effectivePlanKey_fkey" FOREIGN KEY ("effectivePlanKey") REFERENCES "BillingPlan"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planKey_fkey" FOREIGN KEY ("planKey") REFERENCES "BillingPlan"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanGrant" ADD CONSTRAINT "PlanGrant_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanGrant" ADD CONSTRAINT "PlanGrant_planKey_fkey" FOREIGN KEY ("planKey") REFERENCES "BillingPlan"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanGrant" ADD CONSTRAINT "PlanGrant_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanGrant" ADD CONSTRAINT "PlanGrant_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingAuditLog" ADD CONSTRAINT "BillingAuditLog_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial unique index: at most one live (endedAt IS NULL) subscription per Company
CREATE UNIQUE INDEX "Subscription_companyId_live_key" ON "Subscription"("companyId") WHERE "endedAt" IS NULL;
