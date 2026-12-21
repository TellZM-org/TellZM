/**
 * Shared harness for cross-workspace access-control tests (spec 078, T019).
 *
 * Extracted from `spaces.authz.route.test.ts` and `hotfix-078.authz.route.test.ts`
 * so every family test (access-control.md §6) seeds the same world and asserts
 * the same three things about an attacker's request:
 *
 *   1. refused            — `expectRefused` (404 + the standard not-found envelope)
 *   2. no leak            — `expectNoLeak` (no secret marker, no victim ids in the body)
 *   3. no change          — `snapshotRows` before the attack, `expectUnchanged` after
 *
 * and proves the guard does not over-reject with `runControls` (§6: A's owner
 * and a plain member of A keep their access; a run in which a control fails is
 * void, not red — the assertions are labelled CONTROL FAILED so the void run is
 * obvious in the output).
 *
 * Typical family test:
 *
 *   const world = await seedTwoWorkspaces({ lacksCapability: "edit_forms" });
 *   const app = await buildAuthzApp([myFamilyRoute]);
 *   try {
 *     setActingUser(world.b.owner);                       // attacker: owner of B only
 *     const snap = await snapshotRows({ table: () => prisma.baseTable.findUniqueOrThrow(...) });
 *     const res = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/tables` });
 *     expectRefused(res);
 *     expectNoLeak(res, world.secret, [world.a.workspace.id]);
 *     await expectUnchanged(snap);
 *     await runControls("list tables", world, (actor) => { ... return app.inject(...); });
 *   } finally {
 *     await app.close();
 *   }
 *
 * Seeding shape:
 *   - A (victim) and B (attacker): distinct companies, each with a workspace
 *     created through `createWorkspace` so the built-in WorkspaceRoles exist.
 *     A gets, besides its owner: a plain active MEMBER, a GUEST-role member,
 *     and `limited` — an active MEMBER whose custom role lacks the capability
 *     named in `lacksCapability` (omitted → the built-in Member role).
 *   - `demo`: an `isDemoUser` attacker owning an `isDemoSandbox` workspace in
 *     its own throwaway company — the DB shape `provisionSandbox` produces
 *     (no DemoSession row is needed; the acting-user hook resolves the user).
 *   - `secret`: a unique marker string tests plant into A's rows so any leak
 *     is detectable.
 */
import Fastify from "fastify";
import type {
  FastifyInstance,
  FastifyPluginAsync,
  FastifyPluginCallback,
  FastifyRequest,
} from "fastify";
import { Redis } from "ioredis";
import { expect } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import type { Capability, Capabilities } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { createWorkspace } from "../../services/workspace.service.js";
import { isServiceError } from "../../lib/service-result.js";
import adminAuthPlugin from "../../plugins/admin-auth.plugin.js";
import type { AuthClaims, AuthKind } from "../../plugins/auth.plugin.js";

// Seeding goes through createWorkspace, whose billing gate must never be the
// failure reason in an authorisation test. Pin report mode so a test file that
// ran earlier in the same worker cannot leak "enforce" into here (same pin as
// hotfix-078.authz.route.test.ts).
process.env["BILLING_ENFORCEMENT"] = "report";

// ─── Row types ───────────────────────────────────────────────────────────────

export type UserRow = Awaited<ReturnType<typeof prisma.user.create>>;
export type CompanyRow = Awaited<ReturnType<typeof prisma.company.create>>;
export type WorkspaceRow = Awaited<ReturnType<typeof prisma.workspace.create>>;
export type WorkspaceRoleRow = Awaited<ReturnType<typeof prisma.workspaceRole.create>>;

// ─── Seeding ─────────────────────────────────────────────────────────────────

const sfx = (): string => Math.random().toString(36).slice(2, 9);

export type VictimWorkspace = {
  company: CompanyRow;
  workspace: WorkspaceRow;
  owner: UserRow;
  /** A plain active MEMBER on the built-in Member role. */
  member: UserRow;
  /** An active member whose membership role is GUEST (built-in Guest role). */
  guest: UserRow;
  /**
   * An active MEMBER whose role lacks `lacksCapability` (custom WorkspaceRole),
   * or — when no capability was named — a second plain built-in Member.
   */
  limited: UserRow;
  /** The WorkspaceRole id behind `limited`. */
  limitedRoleId: string;
};

export type AttackerWorkspace = {
  company: CompanyRow;
  workspace: WorkspaceRow;
  owner: UserRow;
};

export type DemoAttacker = {
  user: UserRow;
  company: CompanyRow;
  workspace: WorkspaceRow;
};

export type TwoWorkspaceWorld = {
  /** Victim side: plant `secret` (and any row you want guarded) here. */
  a: VictimWorkspace;
  /** Attacker side: an unrelated company/workspace owned by a stranger to A. */
  b: AttackerWorkspace;
  /** A demo-session attacker, member of their own sandbox only. */
  demo: DemoAttacker;
  /** Unique marker — put it in A's rows so expectNoLeak can detect a leak. */
  secret: string;
};

export type SeedTwoWorkspacesOptions = {
  /** The capability A's `limited` member must NOT hold. Omitted → built-in Member. */
  lacksCapability?: Capability;
};

async function seedOwnerSide(label: string): Promise<AttackerWorkspace> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}-owner-${s}@local`, name: `${label} Owner` },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${s}` } });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: user.id, role: "OWNER", isActive: true },
  });
  // Through the service, the way production creates workspaces: the creator
  // gets the built-in "Owner" WorkspaceRole on their membership.
  const created = await createWorkspace(prisma, user.id, {
    name: `WS ${label}`,
    slug: `ws-${s}`,
    companyId: company.id,
  });
  if (isServiceError(created)) throw new Error(`seed failed: ${created.error}`);
  return { company, workspace: created.data, owner: user };
}

async function addMemberWithRole(
  workspaceId: string,
  label: string,
  role: "MEMBER" | "GUEST",
  roleId: string,
): Promise<UserRow> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `m_${s}`, email: `${label}-${s}@local`, name: label },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, role, isActive: true, roleId },
  });
  return user;
}

async function seedVictimSide(
  label: string,
  lacksCapability: Capability | undefined,
): Promise<VictimWorkspace> {
  const side = await seedOwnerSide(label);
  const wsId = side.workspace.id;

  const memberRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId: wsId, name: BUILT_IN_ROLE_DEFAULTS.MEMBER.name } },
  });
  const guestRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId: wsId, name: BUILT_IN_ROLE_DEFAULTS.GUEST.name } },
  });

  const member = await addMemberWithRole(wsId, `${label}-member`, "MEMBER", memberRole.id);
  const guest = await addMemberWithRole(wsId, `${label}-guest`, "GUEST", guestRole.id);

  let limitedRoleId: string;
  if (lacksCapability === undefined) {
    limitedRoleId = memberRole.id;
  } else {
    // Built-in Member capabilities minus the named capability. `false` makes
    // hasCapability false for both boolean and scoped capabilities.
    const caps: Capabilities = { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities };
    caps[lacksCapability] = false;
    const customRole = await prisma.workspaceRole.create({
      data: {
        workspaceId: wsId,
        name: `Limited ${sfx()}`,
        description: `Member minus "${lacksCapability}" (authz-harness)`,
        isBuiltIn: false,
        capabilities: caps,
      },
    });
    limitedRoleId = customRole.id;
  }
  const limited = await addMemberWithRole(wsId, `${label}-limited`, "MEMBER", limitedRoleId);

  return { ...side, member, guest, limited, limitedRoleId };
}

async function seedDemoAttacker(): Promise<DemoAttacker> {
  const s = sfx();
  // Same user shape provisionSandbox mints (demo-session.service.ts).
  const user = await prisma.user.create({
    data: {
      clerkId: `demo:${s}-${Date.now()}`,
      email: `demo-${s}@demo.tellzm.com`,
      name: "Demo Visitor",
      isDemoUser: true,
    },
  });
  const wsSlug = `demo-sandbox-${s}`;
  const company = await prisma.company.create({
    data: {
      name: "Demo Sandbox",
      slug: `demo-${wsSlug}-${user.id.slice(-6)}`,
      effectivePlanKey: "PRO",
      members: { create: { userId: user.id, role: "OWNER", isActive: true } },
    },
  });
  const companyId = company.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: "Acme Inc — Demo",
      slug: wsSlug,
      plan: "PRO",
      isDemoSandbox: true,
      companyId,
      members: { create: { userId: user.id, role: "OWNER" } },
    },
  });
  const companyRow = await prisma.company.findUniqueOrThrow({ where: { id: companyId } });
  return { user, company: companyRow, workspace };
}

export async function seedTwoWorkspaces(
  opts: SeedTwoWorkspacesOptions = {},
): Promise<TwoWorkspaceWorld> {
  const secret = `SECRET-${sfx()}${sfx()}`;
  const a = await seedVictimSide("a", opts.lacksCapability);
  const b = await seedOwnerSide("b");
  const demo = await seedDemoAttacker();
  return { a, b, demo, secret };
}

/**
 * Gives an existing member one capability the built-in Member role lacks. The member
 * moves to a custom WorkspaceRole: built-in Member capabilities with `capability` set
 * true (the mirror image of `lacksCapability`). Other members and roles are untouched.
 */
export async function grantCapability(workspaceId: string, userId: string, capability: Capability): Promise<void> {
  // Fails loudly if the workspace has no built-in Member role to copy from.
  await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId, name: BUILT_IN_ROLE_DEFAULTS.MEMBER.name } },
  });
  const caps: Capabilities = { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities };
  caps[capability] = true;
  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId,
      name: `Granted ${sfx()}`,
      description: `Member plus "${capability}" (authz-harness)`,
      isBuiltIn: false,
      capabilities: caps,
    },
  });
  await prisma.workspaceMember.updateMany({ where: { workspaceId, userId }, data: { roleId: role.id } });
}

// ─── Acting user ─────────────────────────────────────────────────────────────

let actingUserId = "";
let actingAuthKind: AuthKind = "clerk";

/**
 * Switch who the app's onRequest hook authenticates. `null` → anonymous
 * (request.user = null, the 401 case). Pass any seeded user row.
 */
export function setActingUser(user: { id: string } | null): void {
  actingUserId = user?.id ?? "";
}

/** Switch between an interactive ("clerk") and a machine-token caller. */
export function setActingAuthKind(kind: AuthKind): void {
  actingAuthKind = kind;
}

let actingPageFormat: string | null = PAGE_FORMAT;

/**
 * The page format the caller declares (spec 079 T106). The current web client
 * sends `PAGE_FORMAT_HEADER` on every request, so the harness adds it to a
 * request that carries none; `null` plays a tab running the previous web code.
 */
export function setActingPageFormat(value: string | null): void {
  actingPageFormat = value;
}

let harnessRedis: Redis | null = null;

function getHarnessRedis(): Redis {
  if (!harnessRedis) {
    harnessRedis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");
  }
  return harnessRedis;
}

/** Quit the harness's shared Redis connection. Call in the file's afterAll. */
export async function teardownAuthzHarness(): Promise<void> {
  if (harnessRedis) {
    const redis = harnessRedis;
    harnessRedis = null;
    await redis.quit().catch(() => undefined);
  }
}

export type AuthzAppOptions = {
  /**
   * Register the admin-auth plugin before the routes, so routes that call
   * `fastify.requireAdmin` work (H6-style families).
   */
  withAdminAuth?: boolean;
};

/**
 * A Fastify app wired the way the existing authz tests build theirs:
 * prisma + redis decorated, the acting-user hook reading the module-level
 * state set by setActingUser/setActingAuthKind, and the caller's route
 * plugins registered in order. Call `app.close()` when done.
 */
export async function buildAuthzApp(
  routes: Array<FastifyPluginAsync | FastifyPluginCallback>,
  opts: AuthzAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", getHarnessRedis());
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.decorateRequest("authClaims", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
    request.authKind = actingAuthKind;
    const claims: AuthClaims | null =
      actingUserId && actingAuthKind === "clerk" ? { fva: [0, -1], sid: "authz-harness-session" } : null;
    (request as FastifyRequest & { authClaims: AuthClaims | null }).authClaims = claims;
    if (actingPageFormat !== null && request.headers[PAGE_FORMAT_HEADER] === undefined) request.headers[PAGE_FORMAT_HEADER] = actingPageFormat;
  });
  if (opts.withAdminAuth) {
    await app.register(adminAuthPlugin);
  }
  for (const route of routes) {
    await app.register(route);
  }
  await app.ready();
  return app;
}

// ─── Response assertions ─────────────────────────────────────────────────────

/** Structural type satisfied by `app.inject()` responses. */
export type HarnessResponse = {
  statusCode: number;
  body: string;
  json(): unknown;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/**
 * Parse the standard error envelope produced by lib/response.ts `error()` —
 * `{ success: false, error: { code, message, details? } }`. Returns null for
 * anything else (success bodies, Fastify's default error body, non-JSON).
 */
function readErrorEnvelope(
  res: HarnessResponse,
): { code: unknown; message: unknown; errorKeys: string[]; topKeys: string[] } | null {
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["success"] !== false) return null;
  const err = parsed["error"];
  if (!isRecord(err)) return null;
  return {
    code: err["code"],
    message: err["message"],
    errorKeys: Object.keys(err),
    topKeys: Object.keys(parsed),
  };
}

const resCtx = (res: HarnessResponse): string =>
  `${res.statusCode} ${res.body.slice(0, 200)}`;

/**
 * The §2/§6 refusal: 404 — the same status and body a missing id gets, so a
 * probe learns nothing. Passes ONLY on a 404 carrying the standard
 * not-found envelope; fails on 200 (leak), 403 (over-rejection) and 500.
 */
export function expectRefused(res: HarnessResponse): void {
  expect(res.statusCode, `expected 404, got ${resCtx(res)}`).toBe(404);
  const env = readErrorEnvelope(res);
  expect(
    env,
    `expected the standard not-found envelope { success: false, error: { code: "NOT_FOUND", message } }, got ${resCtx(res)}`,
  ).not.toBeNull();
  if (!env) return;
  const extraTop = env.topKeys.filter((k) => k !== "success" && k !== "error");
  expect(
    extraTop,
    `not-found envelope carried unexpected top-level keys, got ${resCtx(res)}`,
  ).toEqual([]);
  expect(env.code, `expected error.code "NOT_FOUND", got ${resCtx(res)}`).toBe("NOT_FOUND");
  expect(
    env.message,
    `expected error.message to be a string, got ${resCtx(res)}`,
  ).toBeTypeOf("string");
  const extraErr = env.errorKeys.filter((k) => k !== "code" && k !== "message" && k !== "details");
  expect(
    extraErr,
    `envelope.error carried unexpected keys, got ${resCtx(res)}`,
  ).toEqual([]);
}

/** The §2a/§6 refusal for a member who lacks the route's right: 403 FORBIDDEN. */
export function expectForbidden(res: HarnessResponse): void {
  expect(res.statusCode, `expected 403, got ${resCtx(res)}`).toBe(403);
  const env = readErrorEnvelope(res);
  expect(env, `expected an error envelope, got ${resCtx(res)}`).not.toBeNull();
  if (!env) return;
  expect(env.code, `expected error.code "FORBIDDEN", got ${resCtx(res)}`).toBe("FORBIDDEN");
}

/**
 * Nothing of A's came back: the raw body must not contain the secret marker
 * nor any of the victim ids passed in `victimIds`.
 */
export function expectNoLeak(
  res: HarnessResponse,
  secret: string,
  victimIds: readonly string[] = [],
): void {
  const markers = [secret, ...victimIds];
  for (const marker of markers) {
    expect(
      res.body,
      `response leaked ${marker === secret ? "the secret marker" : "a victim id"} (${marker}): ${res.body.slice(0, 200)}`,
    ).not.toContain(marker);
  }
}

// ─── Tamper detection ────────────────────────────────────────────────────────

export type RowSnapshot = {
  readonly rows: Record<string, unknown>;
  readonly rerun: () => Promise<Record<string, unknown>>;
};

/**
 * Snapshot named rows before an attack. `queries` maps a name to an async
 * read of that row (or count / aggregate — anything deep-comparable).
 */
export async function snapshotRows(
  queries: Record<string, () => Promise<unknown>>,
): Promise<RowSnapshot> {
  const rows: Record<string, unknown> = {};
  for (const [name, read] of Object.entries(queries)) {
    rows[name] = await read();
  }
  return {
    rows,
    rerun: async () => {
      const again: Record<string, unknown> = {};
      for (const [name, read] of Object.entries(queries)) {
        again[name] = await read();
      }
      return again;
    },
  };
}

/** A's rows are exactly as before the attack. Fails, listing nothing silently. */
export async function expectUnchanged(snapshot: RowSnapshot): Promise<void> {
  const now = await snapshot.rerun();
  expect(now, "victim rows changed during the attack — the refusal was not clean").toEqual(
    snapshot.rows,
  );
}

// ─── Controls (access-control.md §6) ────────────────────────────────────────

/**
 * The two controls every family test must include, in one call: the SAME
 * request fired as A's OWNER and as A's plain MEMBER of A must succeed (2xx)
 * both times — proving the guard does not over-reject. Per §6, a run in
 * which a control fails is void, not red: failures are labelled CONTROL
 * FAILED so the void run is obvious. Returns both responses so the caller
 * can assert deeper success properties (e.g. the body really contains A's
 * data for the owner).
 */
export async function runControls(
  name: string,
  world: TwoWorkspaceWorld,
  fire: (actor: UserRow) => Promise<HarnessResponse>,
): Promise<{ owner: HarnessResponse; member: HarnessResponse }> {
  setActingUser(world.a.owner);
  const owner = await fire(world.a.owner);
  expect(
    owner.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${resCtx(owner)}`,
  ).toBeGreaterThanOrEqual(200);
  expect(
    owner.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${owner.statusCode}`,
  ).toBeLessThan(300);

  setActingUser(world.a.member);
  const member = await fire(world.a.member);
  expect(
    member.statusCode,
    `CONTROL FAILED — "${name}": A's plain MEMBER must keep access, got ${resCtx(member)}`,
  ).toBeGreaterThanOrEqual(200);
  expect(
    member.statusCode,
    `CONTROL FAILED — "${name}": A's plain MEMBER must keep access, got ${member.statusCode}`,
  ).toBeLessThan(300);

  return { owner, member };
}
