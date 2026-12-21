import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { listReassignmentCandidates } from "../reassignment-candidates.service.js";

let sara: string, mona: string, outsider: string, archived: string;
let wsA: string, wsB: string, wsC: string;

beforeEach(async () => {
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  const mk = async (tag: string, extra: Record<string, unknown> = {}) =>
    (await prisma.user.create({
      data: { clerkId: `user_rc_${tag}`, email: `${tag}@rc.local`, name: tag.toUpperCase(), ...extra },
    })).id;

  sara = await mk("sara");
  mona = await mk("mona");
  outsider = await mk("outsider");
  archived = await mk("archived", { deletedAt: new Date() });

  wsA = (await prisma.workspace.create({
    data: { name: "A", slug: "ws-rc-a", company: { create: { name: "CoA", slug: "co-rc-a" } } },
  })).id;
  wsB = (await prisma.workspace.create({
    data: { name: "B", slug: "ws-rc-b", company: { create: { name: "CoB", slug: "co-rc-b" } } },
  })).id;
  // A third workspace the departing user is NOT in — gives the outsider
  // fixture a real membership so "shares no workspace" actually exercises
  // the intersection instead of being vacuously true (outsider having zero
  // membership rows anywhere would pass even with the intersection removed).
  wsC = (await prisma.workspace.create({
    data: { name: "C", slug: "ws-rc-c", company: { create: { name: "CoC", slug: "co-rc-c" } } },
  })).id;

  // Sara is active in BOTH workspaces A and B.
  for (const w of [wsA, wsB])
    await prisma.workspaceMember.create({ data: { workspaceId: w, userId: sara, isActive: true } });
  // Mona shares only wsA -> partial overlap.
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: mona, isActive: true } });
  // Archived user shares wsA too, but must never be offered.
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: archived, isActive: true } });
  // Outsider is active in wsC only — a real workspace, just not one of Sara's.
  await prisma.workspaceMember.create({ data: { workspaceId: wsC, userId: outsider, isActive: true } });
});

describe("listReassignmentCandidates", () => {
  it("excludes a user who shares no workspace — the whole point of the feature", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    const ids = r.candidates.map((c) => c.id);
    expect(ids).toContain(mona);
    expect(ids).not.toContain(outsider);
  });

  it("excludes archived users even when they share a workspace", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.candidates.map((c) => c.id)).not.toContain(archived);
  });

  it("excludes the departing user from their own list", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.candidates.map((c) => c.id)).not.toContain(sara);
  });

  it("reports partial overlap against the departing user's total", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaceCount).toBe(2);
    expect(r.candidates.find((c) => c.id === mona)?.sharedWorkspaceCount).toBe(1);
  });

  it("an inactive membership on the CANDIDATE side does not count as shared", async () => {
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: wsA, userId: mona }, data: { isActive: false },
    });
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.candidates.map((c) => c.id)).not.toContain(mona);
  });

  it("an inactive membership on the DEPARTING side does not count as shared", async () => {
    // Sara was deliberately removed from wsA beforehand; Mona is only in wsA.
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: wsA, userId: sara }, data: { isActive: false },
    });
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaceCount).toBe(1);          // only wsB now
    expect(r.candidates.map((c) => c.id)).not.toContain(mona);
  });

  it("searches name and email case-insensitively", async () => {
    const byName = await listReassignmentCandidates(prisma, sara, { search: "mon", limit: 20 });
    expect(byName.candidates.map((c) => c.id)).toEqual([mona]);
    const byEmail = await listReassignmentCandidates(prisma, sara, { search: "MONA@RC", limit: 20 });
    expect(byEmail.candidates.map((c) => c.id)).toEqual([mona]);
  });

  it("orders the highest-overlap candidate first", async () => {
    const both = (await prisma.user.create({
      data: { clerkId: "user_rc_both", email: "both@rc.local", name: "BOTH" },
    })).id;
    for (const w of [wsA, wsB])
      await prisma.workspaceMember.create({ data: { workspaceId: w, userId: both, isActive: true } });

    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.candidates[0]?.id).toBe(both);           // shares 2
    expect(r.candidates[0]?.sharedWorkspaceCount).toBe(2);
  });

  it("respects limit, keeping the highest-overlap candidate after sorting", async () => {
    // Without this second, higher-overlap candidate, the base fixture yields
    // exactly one result and `toHaveLength(1)` would pass even if `.slice()`
    // were removed entirely — vacuous. `both` shares 2 workspaces vs Mona's
    // 1, so limit: 1 only proves something if it keeps `both` and drops
    // Mona, which requires slicing to happen after sorting, not before.
    const both = (await prisma.user.create({
      data: { clerkId: "user_rc_both2", email: "both2@rc.local", name: "BOTH2" },
    })).id;
    for (const w of [wsA, wsB])
      await prisma.workspaceMember.create({ data: { workspaceId: w, userId: both, isActive: true } });

    const r = await listReassignmentCandidates(prisma, sara, { limit: 1 });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]?.id).toBe(both);
  });

  it("excludes a candidate whose only shared workspace is soft-deleted, and it doesn't count toward the departing user's total", async () => {
    const wsDeleted = (await prisma.workspace.create({
      data: {
        name: "Deleted",
        slug: "ws-rc-deleted",
        deletedAt: new Date(),
        company: { create: { name: "CoDeleted", slug: "co-rc-deleted" } },
      },
    })).id;
    await prisma.workspaceMember.create({ data: { workspaceId: wsDeleted, userId: sara, isActive: true } });
    const wendy = (await prisma.user.create({
      data: { clerkId: "user_rc_wendy", email: "wendy@rc.local", name: "WENDY" },
    })).id;
    await prisma.workspaceMember.create({ data: { workspaceId: wsDeleted, userId: wendy, isActive: true } });

    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.candidates.map((c) => c.id)).not.toContain(wendy);
    // wsA + wsB only — the soft-deleted workspace must not inflate the total.
    expect(r.departingUserWorkspaceCount).toBe(2);
  });
});

describe("workspace guidance", () => {
  it("names exactly the workspace a partial-coverage candidate is missing", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    const monaRow = r.candidates.find((c) => c.id === mona);
    // Mona is in wsA only; Sara is in wsA + wsB. The gap is exactly wsB.
    expect(monaRow?.missingWorkspaces.map((w) => w.id)).toEqual([wsB]);
  });

  it("reports an empty gap for a full-coverage candidate", async () => {
    const both = (await prisma.user.create({
      data: { clerkId: "user_rc_gap_both", email: "gapboth@rc.local", name: "GAPBOTH" },
    })).id;
    for (const w of [wsA, wsB])
      await prisma.workspaceMember.create({ data: { workspaceId: w, userId: both, isActive: true } });

    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.candidates.find((c) => c.id === both)?.missingWorkspaces).toEqual([]);
  });

  it("returns the departing user's workspaces with usable slugs", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaces.map((w) => w.id).sort()).toEqual([wsA, wsB].sort());
    for (const w of r.departingUserWorkspaces) {
      expect(w.slug).toBeTruthy();
      expect(w.name).toBeTruthy();
    }
  });

  it("keeps the count and the array in step", async () => {
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaceCount).toBe(r.departingUserWorkspaces.length);
  });

  it("excludes a soft-deleted workspace from both fields", async () => {
    const dead = await prisma.workspace.create({
      data: { name: "Dead", slug: "ws-rc-dead", companyId: (await prisma.company.findFirstOrThrow()).id,
              deletedAt: new Date() },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: dead.id, userId: sara, isActive: true } });

    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaces.map((w) => w.id)).not.toContain(dead.id);
    for (const c of r.candidates) {
      expect(c.missingWorkspaces.map((w) => w.id)).not.toContain(dead.id);
    }
  });

  it("excludes a workspace where the DEPARTING user's own membership is inactive", async () => {
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: wsB, userId: sara }, data: { isActive: false },
    });
    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaces.map((w) => w.id)).toEqual([wsA]);
    // wsB is not reachable, so it is not part of anyone's gap either.
    for (const c of r.candidates) {
      expect(c.missingWorkspaces.map((w) => w.id)).not.toContain(wsB);
    }
  });
});

describe("personal workspace exclusion", () => {
  // A personal workspace is the one place no candidate can ever be added —
  // ensurePersonalWorkspace gives every non-demo user a solo OWNER
  // membership in their own isPersonal workspace, and POST
  // /workspaces/:id/invite refuses it with 403 regardless of role. Naming
  // it in missingWorkspaces would promise a fix the product cannot deliver.
  async function givePersonalWorkspace(userId: string): Promise<string> {
    const company = await prisma.company.create({
      data: { name: `Personal Co ${userId}`, slug: `co-personal-${userId}` },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: "My Workspace",
        slug: `personal-${userId}`,
        isPersonal: true,
        companyId: company.id,
        members: { create: { userId, role: "OWNER", isActive: true } },
      },
    });
    return ws.id;
  }

  it("excludes the departing user's personal workspace from departingUserWorkspaces and every candidate's missingWorkspaces", async () => {
    const personalId = await givePersonalWorkspace(sara);

    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    expect(r.departingUserWorkspaces.map((w) => w.id)).not.toContain(personalId);
    for (const c of r.candidates) {
      expect(c.missingWorkspaces.map((w) => w.id)).not.toContain(personalId);
    }
  });

  it("reports an empty gap and no shortfall for a candidate sharing every non-personal workspace, even though the departing user also has a personal workspace", async () => {
    await givePersonalWorkspace(sara);
    const both = (await prisma.user.create({
      data: { clerkId: "user_rc_personal_both", email: "personalboth@rc.local", name: "PERSONALBOTH" },
    })).id;
    for (const w of [wsA, wsB])
      await prisma.workspaceMember.create({ data: { workspaceId: w, userId: both, isActive: true } });

    const r = await listReassignmentCandidates(prisma, sara, { limit: 20 });
    // Personal workspace is uncoverable by construction, so it must not
    // inflate the total: only wsA + wsB count, not wsA + wsB + personal.
    expect(r.departingUserWorkspaceCount).toBe(2);
    expect(r.departingUserWorkspaceCount).toBe(r.departingUserWorkspaces.length);
    expect(r.candidates.find((c) => c.id === both)?.missingWorkspaces).toEqual([]);
  });
});
