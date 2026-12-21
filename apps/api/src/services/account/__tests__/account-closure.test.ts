/**
 * T119 — account-closure.service (spec 078 US4, research R30).
 *
 * Accounts are closed by anonymising, not deleting: the identity is removed
 * at the provider (mocked here — never the real one), the email becomes a
 * non-routable placeholder, name and avatar are cleared, memberships are
 * deactivated, seats are re-synced and the personal workspace plus any
 * sole-member company are queued for purge (deletedAt marks them; the purge
 * worker is T-other).
 *
 * Refusals: SOLE_OWNER while the caller is the only owner of a company that
 * other people still belong to or that carries a live subscription;
 * SUBSCRIPTION_ACTIVE for owner company deletion; a mismatched confirmEmail
 * or confirmSlug is refused before anything changes.
 *
 * Idempotence: a second close call, or the provider's own `user.deleted`
 * event arriving afterwards, changes nothing.
 *
 * Harness: real Prisma on the test Postgres (global-setup), real test Redis
 * for the seat-sync queue assertion, @clerk/backend mocked wholesale.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  deleteIdentityMock,
  installAuthPortSessionStub,
  verifySessionTokenMock,
} from "../../../__tests__/auth-test-port.js";
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence.js";


vi.hoisted(() => {
  process.env["CLERK_SECRET_KEY"] ??= "sk_test_account_closure";
});

import { prisma } from "../../../__tests__/setup.js";
import { Queue } from "bullmq";
import { redisConnection } from "../../../lib/queues.js";

const billingSeatSyncQueue = new Queue("billing-seat-sync", { connection: redisConnection });
import {
  closeAccount,
  applyProviderAccountClosure,
  deleteCompany,
} from "../account-closure.service.js";

let seq = 0;
function uid(): string {
  seq += 1;
  return `${Date.now().toString(36)}${seq.toString(36)}`;
}

async function makeUser(email: string, name: string | null = "Test User") {
  return prisma.user.create({
    data: { clerkId: `clerk_${uid()}`, email, name },
  });
}

async function makeCompany(name: string, ownerId: string, role: "OWNER" | "ADMIN" | "MEMBER" = "OWNER") {
  const company = await prisma.company.create({ data: { name, slug: `co-${uid()}` } });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: ownerId, role, isActive: true },
  });
  return company;
}

async function makeWorkspace(companyId: string, ownerId: string) {
  return prisma.workspace.create({
    data: {
      name: `ws-${uid()}`,
      slug: `ws-${uid()}`,
      companyId,
      members: { create: { userId: ownerId, role: "OWNER", isActive: true } },
    },
  });
}

async function makeLiveSubscription(companyId: string) {
  const n = uid();
  return prisma.subscription.create({
    data: {
      companyId,
      planKey: "PRO",
      interval: "MONTH",
      currency: "USD",
      quantity: 3,
      status: "ACTIVE",
      stripeCustomerId: `cus_${n}`,
      stripeSubscriptionId: `sub_${n}`,
      stripeSubscriptionItemId: `si_${n}`,
      stripePriceId: `price_${n}`,
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
  });
}

async function delayedSeatSyncCompanyIds(): Promise<Set<string>> {
  const jobs = await billingSeatSyncQueue.getDelayed(0, -1);
  return new Set(jobs.map((j) => j.data?.companyId as string));
}

beforeEach(() => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

});

// The company of an own installation stays, or nobody could use the installation again.
const companyGoesToo = HAS_CLOUD_TREE;

describe("closeAccount (T119, R30)", () => {
  it("closes the account: removes the identity at the provider and anonymises the user", async () => {
    const user = await makeUser(`close-${uid()}@example.com`, "Close Me");
    await prisma.user.update({
      where: { id: user.id },
      data: { avatarUrl: "https://example.com/a.png", phone: "+966500000000" },
    });

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });

    expect("data" in r && r.data.anonymised).toBe(true);
    expect(deleteIdentityMock).toHaveBeenCalledTimes(1);
    expect(deleteIdentityMock).toHaveBeenCalledWith(expect.objectContaining({ clerkId: user.clerkId }));

    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.email).toBe(`closed+${user.id}@accounts.invalid`);
    expect(row?.name).toBeNull();
    expect(row?.avatarUrl).toBeNull();
    expect(row?.anonymisedAt).not.toBeNull();
    expect(row?.deletedAt).not.toBeNull();
  });

  it("refuses the last installation administrator (community)", async () => {
    const user = await makeUser(`last-admin-${uid()}@example.com`);
    await prisma.user.update({ where: { id: user.id }, data: { isSystemAdmin: true } });
    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("error" in r && r.error).toBe("LAST_ADMIN");
  });

  it("deactivates company and workspace memberships", async () => {
    const user = await makeUser(`deact-${uid()}@example.com`);
    const owner = await makeUser(`owner-${uid()}@example.com`);
    const company = await makeCompany("Deact Co", owner.id);
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, role: "MEMBER", isActive: true },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: "deact-ws",
        slug: `deact-ws-${uid()}`,
        companyId: company.id,
        members: { create: { userId: user.id, role: "MEMBER", isActive: true } },
      },
    });

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("data" in r).toBe(true);

    const cm = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: user.id } },
    });
    expect(cm?.isActive).toBe(false);
    const wm = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: ws.id, userId: user.id } },
    });
    expect(wm?.isActive).toBe(false);
  });

  it.skipIf(!HAS_CLOUD_TREE)("syncs seats for the companies the user belonged to", async () => {
    const user = await makeUser(`seats-${uid()}@example.com`);
    const company = await makeCompany("Seat Co", user.id);

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("data" in r).toBe(true);

    const ids = await delayedSeatSyncCompanyIds();
    expect(ids.has(company.id)).toBe(true);
  });

  it("queues the personal workspace and the sole-member company for purge", async () => {
    const user = await makeUser(`purge-${uid()}@example.com`);
    const company = await makeCompany("Personal Co", user.id);
    const ws = await prisma.workspace.create({
      data: {
        name: "My Workspace",
        slug: `personal-${user.id}`,
        isPersonal: true,
        companyId: company.id,
        members: { create: { userId: user.id, role: "OWNER", isActive: true } },
      },
    });

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("data" in r).toBe(true);

    const wsRow = await prisma.workspace.findUnique({ where: { id: ws.id } });
    expect(wsRow?.deletedAt).not.toBeNull();
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt !== null).toBe(companyGoesToo);
  });

  it("refuses with SOLE_OWNER when the user is the only owner and the company has other members", async () => {
    const user = await makeUser(`sole-${uid()}@example.com`);
    const other = await makeUser(`other-${uid()}@example.com`);
    const company = await makeCompany("Busy Co", user.id);
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: other.id, role: "MEMBER", isActive: true },
    });

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });

    expect("error" in r && r.error).toBe("SOLE_OWNER");
    if (!("error" in r)) return;
    const details = r.details as { companies?: { companyId: string }[] } | undefined;
    expect(details?.companies?.map((c) => c.companyId)).toContain(company.id);

    // Refused before anything changed.
    expect(deleteIdentityMock).not.toHaveBeenCalled();
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.anonymisedAt).toBeNull();
    const cm = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: user.id } },
    });
    expect(cm?.isActive).toBe(true);
  });

  it("refuses with SOLE_OWNER when the only owner of a sole-member company with a live subscription", async () => {
    const user = await makeUser(`sub-${uid()}@example.com`);
    const company = await makeCompany("Subbed Co", user.id);
    await makeLiveSubscription(company.id);

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });

    expect("error" in r && r.error).toBe("SOLE_OWNER");
    expect(deleteIdentityMock).not.toHaveBeenCalled();
  });

  it("allows closure when the subscription has ended (only live ones block)", async () => {
    const user = await makeUser(`ended-${uid()}@example.com`);
    const company = await makeCompany("Ended Co", user.id);
    const sub = await makeLiveSubscription(company.id);
    await prisma.subscription.update({
      where: { id: sub.id },
      data: { endedAt: new Date() },
    });

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("data" in r && r.data.anonymised).toBe(true);
  });

  it("refuses a mismatched confirmEmail with VALIDATION and changes nothing", async () => {
    const user = await makeUser(`mism-${uid()}@example.com`);

    const r = await closeAccount(prisma, user.id, { confirmEmail: "someone-else@example.com" });

    expect("error" in r && r.error).toBe("VALIDATION");
    expect(deleteIdentityMock).not.toHaveBeenCalled();
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.anonymisedAt).toBeNull();
    expect(row?.email).toBe(user.email);
  });

  it("a second close call changes nothing", async () => {
    const user = await makeUser(`twice-${uid()}@example.com`);
    const company = await makeCompany("Twice Co", user.id);

    const first = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("data" in first && first.data.anonymised).toBe(true);
    const afterFirst = await prisma.user.findUnique({ where: { id: user.id } });
    expect(afterFirst?.anonymisedAt).not.toBeNull();

    const second = await closeAccount(prisma, user.id, { confirmEmail: user.email });
    expect("data" in second && second.data.anonymised).toBe(false);

    expect(deleteIdentityMock).toHaveBeenCalledTimes(1);
    const afterSecond = await prisma.user.findUnique({ where: { id: user.id } });
    expect(afterSecond?.anonymisedAt?.getTime()).toBe(afterFirst?.anonymisedAt?.getTime());
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt !== null).toBe(companyGoesToo);
  });

  it("the provider's own deletion event arriving afterwards changes nothing", async () => {
    const user = await makeUser(`evt-${uid()}@example.com`);
    const company = await makeCompany("Event Co", user.id);

    await closeAccount(prisma, user.id, { confirmEmail: user.email });
    const afterClose = await prisma.user.findUnique({ where: { id: user.id } });

    const r = await applyProviderAccountClosure(prisma, user.id);

    expect("data" in r && r.data.anonymised).toBe(false);
    expect(deleteIdentityMock).toHaveBeenCalledTimes(1); // only the original close
    const afterEvent = await prisma.user.findUnique({ where: { id: user.id } });
    expect(afterEvent?.anonymisedAt?.getTime()).toBe(afterClose?.anonymisedAt?.getTime());
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt !== null).toBe(companyGoesToo);
  });

  it("the provider deletion event alone anonymises, deactivates memberships and never calls the provider", async () => {
    const user = await makeUser(`evtfirst-${uid()}@example.com`);
    const owner = await makeUser(`own-${uid()}@example.com`);
    const company = await makeCompany("Event First Co", owner.id);
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, role: "MEMBER", isActive: true },
    });

    const r = await applyProviderAccountClosure(prisma, user.id);

    expect("data" in r && r.data.anonymised).toBe(true);
    expect(deleteIdentityMock).not.toHaveBeenCalled();
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.anonymisedAt).not.toBeNull();
    expect(row?.email).toBe(`closed+${user.id}@accounts.invalid`);
    const cm = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: user.id } },
    });
    expect(cm?.isActive).toBe(false);
  });

  it("closes without touching the provider for a placeholder invitee (no identity there)", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `placeholder_pending-${uid()}@example.com`, email: `pending-${uid()}@example.com` },
    });

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });

    expect("data" in r && r.data.anonymised).toBe(true);
    expect(deleteIdentityMock).not.toHaveBeenCalled();
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.anonymisedAt).not.toBeNull();
  });
});

describe("deleteCompany (T119/T129, R30)", () => {
  it.skipIf(!HAS_CLOUD_TREE)("an owner with no live subscription soft-deletes the company and its workspaces", async () => {
    const owner = await makeUser(`del-${uid()}@example.com`);
    const company = await makeCompany("Doomed Co", owner.id);
    const ws = await makeWorkspace(company.id, owner.id);

    const r = await deleteCompany(prisma, company.id, owner.id, { confirmSlug: company.slug });

    expect("data" in r && r.data.deleted).toBe(true);
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).not.toBeNull();
    const wsRow = await prisma.workspace.findUnique({ where: { id: ws.id } });
    expect(wsRow?.deletedAt).not.toBeNull();
  });

  it.skipIf(!HAS_CLOUD_TREE)("is refused with SUBSCRIPTION_ACTIVE while a subscription is live", async () => {
    const owner = await makeUser(`delsub-${uid()}@example.com`);
    const company = await makeCompany("Subbed Delete Co", owner.id);
    const ws = await makeWorkspace(company.id, owner.id);
    await makeLiveSubscription(company.id);

    const r = await deleteCompany(prisma, company.id, owner.id, { confirmSlug: company.slug });

    expect("error" in r && r.error).toBe("SUBSCRIPTION_ACTIVE");
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).toBeNull();
    const wsRow = await prisma.workspace.findUnique({ where: { id: ws.id } });
    expect(wsRow?.deletedAt).toBeNull();
  });

  it.skipIf(!HAS_CLOUD_TREE)("refuses a mismatched confirmSlug and a non-owner", async () => {
    const owner = await makeUser(`delown-${uid()}@example.com`);
    const member = await makeUser(`delmem-${uid()}@example.com`);
    const company = await makeCompany("Guard Co", owner.id);
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: member.id, role: "MEMBER", isActive: true },
    });

    const badSlug = await deleteCompany(prisma, company.id, owner.id, {
      confirmSlug: "not-the-slug",
    });
    expect("error" in badSlug && badSlug.error).toBe("VALIDATION");

    const notOwner = await deleteCompany(prisma, company.id, member.id, {
      confirmSlug: company.slug,
    });
    expect("error" in notOwner && notOwner.error).toBe("FORBIDDEN");

    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).toBeNull();
  });
});

// ─── Review additions (orchestrator, 2026-12-12) ─────────────────────────────
// Each case below failed against the first version of the service.
describe("account closure — what it must not touch, and what it must also close", () => {
  afterEach(() => {
    delete process.env["ACCOUNT_CLOSURE_KEEP_IDENTITY"];
  });

  it("leaves another person's personal workspace alone when the closing user is only a member of it", async () => {
    const owner = await makeUser(`pw-owner-${uid()}@example.com`);
    const leaver = await makeUser(`pw-leaver-${uid()}@example.com`);
    const ownerCompany = await makeCompany("Owner Co", owner.id);
    const ownersPersonal = await prisma.workspace.create({
      data: {
        name: "Owner's space",
        slug: `personal-${owner.id}`,
        isPersonal: true,
        companyId: ownerCompany.id,
        members: {
          create: [
            { userId: owner.id, role: "OWNER", isActive: true },
            { userId: leaver.id, role: "MEMBER", isActive: true },
          ],
        },
      },
    });

    const r = await closeAccount(prisma, leaver.id, { confirmEmail: leaver.email });
    expect("data" in r && r.data.anonymised).toBe(true);

    const row = await prisma.workspace.findUnique({ where: { id: ownersPersonal.id } });
    expect(row?.deletedAt).toBeNull();
    const coRow = await prisma.company.findUnique({ where: { id: ownerCompany.id } });
    expect(coRow?.deletedAt).toBeNull();
  });

  it("the provider's deletion event does not delete a sole-member company that still has a live subscription", async () => {
    const user = await makeUser(`paying-${uid()}@example.com`);
    const company = await makeCompany("Paying Solo Co", user.id);
    const ws = await makeWorkspace(company.id, user.id);
    await makeLiveSubscription(company.id);

    const r = await applyProviderAccountClosure(prisma, user.id);
    expect(r.data.anonymised).toBe(true);

    // Deleting it would hide a subscription that keeps charging the card.
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).toBeNull();
    const wsRow = await prisma.workspace.findUnique({ where: { id: ws.id } });
    expect(wsRow?.deletedAt).toBeNull();
  });

  it("revokes the user's assistant connections", async () => {
    const user = await makeUser(`conn-${uid()}@example.com`);
    const company = await makeCompany("Conn Co", user.id);
    const ws = await makeWorkspace(company.id, user.id);
    const client = await prisma.oAuthClient.create({
      data: { name: "Claude", vendor: "anthropic", clientId: `client_${uid()}`, redirectUris: ["https://example.com/cb"] },
    });
    const connection = await prisma.assistantConnection.create({
      data: {
        userId: user.id,
        workspaceId: ws.id,
        oauthClientId: client.id,
        scopes: ["tasks.read"],
        accessTokenHash: `access_${uid()}`,
        refreshTokenHash: `refresh_${uid()}`,
        accessTokenExpiresAt: new Date(Date.now() + 3600_000),
        refreshTokenExpiresAt: new Date(Date.now() + 90 * 24 * 3600_000),
      },
    });

    await closeAccount(prisma, user.id, { confirmEmail: user.email });

    const row = await prisma.assistantConnection.findUnique({ where: { id: connection.id } });
    expect(row?.revokedAt).not.toBeNull();
  });

  it("clears the phone number with the other personal fields", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `clerk_${uid()}`, email: `phone-${uid()}@example.com`, name: "Has Phone", phone: "+15550100" },
    });

    await closeAccount(prisma, user.id, { confirmEmail: user.email });

    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.phone).toBeNull();
    expect(row?.name).toBeNull();
  });

  it("ACCOUNT_CLOSURE_KEEP_IDENTITY=1 closes the account here and never deletes the identity at the provider", async () => {
    process.env["ACCOUNT_CLOSURE_KEEP_IDENTITY"] = "1";
    const user = await makeUser(`keep-${uid()}@example.com`);

    const r = await closeAccount(prisma, user.id, { confirmEmail: user.email });

    expect("data" in r && r.data.anonymised).toBe(true);
    expect(deleteIdentityMock).toHaveBeenCalledTimes(1);
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.anonymisedAt).not.toBeNull();
  });

  it("deleteCompany answers NOT_FOUND to someone who is not a member of the company", async () => {
    const owner = await makeUser(`dc-owner-${uid()}@example.com`);
    const stranger = await makeUser(`dc-stranger-${uid()}@example.com`);
    const company = await makeCompany("Private Co", owner.id);

    const r = await deleteCompany(prisma, company.id, stranger.id, { confirmSlug: company.slug });

    expect("error" in r && r.error).toBe("NOT_FOUND");
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).toBeNull();
  });
});
