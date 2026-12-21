/**
 * Shared, idempotent test fixtures.
 *
 * The global `beforeEach(resetDb)` in setup.ts TRUNCATEs Workspace, User,
 * WorkspaceMember (and more) with RESTART IDENTITY CASCADE before every test.
 * Several DB-backed suites were originally written against a persistent dev
 * DB and reference a hardcoded baseline Workspace + owner User by id. In the
 * hermetic testcontainer those rows don't exist, so any FK that points at the
 * workspace (SubCalendar, App, Project, …) fails with a foreign-key violation.
 *
 * `seedCanonicalWorkspace()` re-creates that baseline. It is fully idempotent
 * (upserts keyed by id) and safe to call in a `beforeEach` of every suite that
 * needs it. Because setup.ts registers its `beforeEach(resetDb)` first, a
 * suite's own `beforeEach(seedCanonicalWorkspace)` runs AFTER the truncate, so
 * the baseline is present for each test.
 *
 * Note: resetDb truncates Company / Workspace / User / WorkspaceMember before
 * every test, so this helper re-creates the whole chain on each call. (Company
 * must be truncated too — leaving it behind let this seed's company row leak
 * into unrelated suites and pollute their row counts / paging assertions.)
 */
import type { PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";

/** The baseline Workspace id the DB-backed calendar/app suites reference. */
export const CANONICAL_WORKSPACE_ID = "cmfixtureworkspace0000001";
/** The baseline owner User id (referenced as "existing OWNER"). */
export const CANONICAL_OWNER_ID = "cmfixtureuser000000000001";
/** Fixed Company id so the upsert is stable across suites/tests. */
export const CANONICAL_COMPANY_ID = "test_canonical_company";

/**
 * Upsert the canonical Company → Workspace → owner User → OWNER membership.
 * Idempotent; keyed by id. Call from a suite's `beforeEach`.
 */
export async function seedCanonicalWorkspace(prisma: PrismaClient): Promise<void> {
  await prisma.company.upsert({
    where: { id: CANONICAL_COMPANY_ID },
    create: {
      id: CANONICAL_COMPANY_ID,
      name: "Test Canonical Company",
      slug: "test-canonical-company",
    },
    update: {},
  });

  await prisma.workspace.upsert({
    where: { id: CANONICAL_WORKSPACE_ID },
    create: {
      id: CANONICAL_WORKSPACE_ID,
      name: "Test Canonical Workspace",
      slug: "test-canonical-workspace",
      companyId: CANONICAL_COMPANY_ID,
    },
    update: { companyId: CANONICAL_COMPANY_ID },
  });

  await prisma.user.upsert({
    where: { id: CANONICAL_OWNER_ID },
    create: {
      id: CANONICAL_OWNER_ID,
      clerkId: `clerk_${CANONICAL_OWNER_ID}`,
      email: "canonical-owner@local",
      name: "Canonical Owner (test)",
      updatedAt: new Date(),
    },
    update: {},
  });

  // Rights come only from a workspace role (spec 035 gave every real member one), so the owner gets the
  // built-in Owner role, as in production.
  const ownerRole = await prisma.workspaceRole.upsert({
    where: { workspaceId_name: { workspaceId: CANONICAL_WORKSPACE_ID, name: BUILT_IN_ROLE_DEFAULTS.OWNER.name } },
    create: {
      workspaceId: CANONICAL_WORKSPACE_ID,
      name: BUILT_IN_ROLE_DEFAULTS.OWNER.name,
      description: BUILT_IN_ROLE_DEFAULTS.OWNER.description,
      isBuiltIn: true,
      capabilities: BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities,
    },
    update: {},
  });

  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: {
        workspaceId: CANONICAL_WORKSPACE_ID,
        userId: CANONICAL_OWNER_ID,
      },
    },
    create: {
      workspaceId: CANONICAL_WORKSPACE_ID,
      userId: CANONICAL_OWNER_ID,
      role: "OWNER",
      isActive: true,
      roleId: ownerRole.id,
    },
    update: { role: "OWNER", isActive: true, roleId: ownerRole.id },
  });
}
