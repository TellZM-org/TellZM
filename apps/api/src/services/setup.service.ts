import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { SETUP_CODE_INVALID } from "@axon/shared-types";
import { generateSlug } from "../lib/slugify.js";
import { registerSetupAttempt } from "./auth/attempt-limit.service.js";
import { createLocalCredentialUser } from "./auth/local-account.service.js";
import { hashPassword, validateNewPassword } from "./auth/password.service.js";
import { passwordRejected, tooManyAttempts, type AuthRefusal } from "./auth/refusals.js";
import { recordSecurityEvent } from "./auth/security-event.service.js";
import { createSession } from "./auth/session.service.js";
import { insertCompany } from "./company-insert.service.js";
import { createPersonalWorkspaceInTransaction } from "./personal-workspace.service.js";
import { codesMatch, hasCompany, INSTALLATION_ROW_ID, isSetupRequired, normalizeSetupCode } from "./setup-code.service.js";
import { createWorkspaceInTransaction } from "./workspace.service.js";

export type SetupServiceError =
  | { error: "NOT_FOUND"; message: string }
  | { error: typeof SETUP_CODE_INVALID; message: string }
  | AuthRefusal;

export type CompleteSetupInput = {
  code: string;
  name: string;
  email: string;
  password: string;
  companyName: string;
  workspaceName: string;
};

export type CompleteSetupResult =
  | { ok: true; /** Of the first workspace: its address in the app. */ slug: string; sessionToken: string }
  | SetupServiceError;

/** Rolls everything back when another request was faster. */
class SetupClaimLost extends Error {}

const CLOSED: SetupServiceError = { error: "NOT_FOUND", message: "This installation is already set up." };
const WRONG_CODE: SetupServiceError = {
  error: SETUP_CODE_INVALID,
  message: "This is not the newest setup code of this installation.",
};

/**
 * Never the bare name: the address of a company stands next to the pages of the app, so a company
 * called "Projects" or "Setup" would hide one of them. A name without Latin letters leaves no base.
 */
function slugFromName(name: string, otherwise: string): string {
  const base = generateSlug(name).slice(0, 40).replace(/-+$/, "") || otherwise;
  return `${base}-${randomBytes(3).toString("hex")}`;
}

export async function completeSetup(
  db: PrismaClient,
  redis: Redis | null,
  input: CompleteSetupInput,
  meta: { ipAddress: string; userAgent: string | null },
): Promise<CompleteSetupResult> {
  if (!(await isSetupRequired(db))) {
    return CLOSED;
  }

  const limit = await registerSetupAttempt(redis, meta.ipAddress);
  if (!limit.allowed) return tooManyAttempts(limit);

  const normalized = normalizeSetupCode(input.code);
  const row = await db.installationState.findUnique({ where: { id: INSTALLATION_ROW_ID } });
  if (!codesMatch(row?.setupCodeHash, normalized)) {
    return WRONG_CODE;
  }

  const passwordReasons = validateNewPassword(input.password, { email: input.email });
  if (passwordReasons.length > 0) return passwordRejected(passwordReasons);

  const passwordHash = await hashPassword(input.password);
  const now = new Date();
  const companySlug = slugFromName(input.companyName, "company");
  const workspaceSlug = slugFromName(input.workspaceName, "workspace");

  let sessionToken: string;
  let slug: string;
  try {
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tellzm:company-limit'))`;

      // Again under the lock: somebody else may have finished, or a restart made a new code.
      const state = await tx.installationState.findUnique({ where: { id: INSTALLATION_ROW_ID } });
      if (!state || state.setupCompletedAt || (await hasCompany(tx)) || !codesMatch(state.setupCodeHash, normalized)) {
        throw new SetupClaimLost();
      }

      const person = await createLocalCredentialUser(tx, {
        name: input.name,
        email: input.email,
        passwordHash,
        now,
      });

      const inserted = await insertCompany(tx, { name: input.companyName, slug: companySlug }, person.id);
      if ("error" in inserted) throw new SetupClaimLost();
      const companyId = inserted.data.id;

      await createWorkspaceInTransaction(tx, person.id, {
        name: input.workspaceName,
        slug: workspaceSlug,
        companyId,
      });

      await createPersonalWorkspaceInTransaction(tx, person.id, companyId);

      await tx.installationState.update({
        where: { id: INSTALLATION_ROW_ID },
        data: { setupCompletedAt: now, setupCodeHash: null },
      });

      await recordSecurityEvent(tx, {
        type: "setup_completed",
        actorId: person.id,
        subjectUserId: person.id,
        ipAddress: meta.ipAddress,
      });

      const session = await createSession(tx, {
        userId: person.id,
        secondFactorAt: null,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        ipAddress: meta.ipAddress,
      });

      return { slug: workspaceSlug, sessionToken: session.token };
    });
    sessionToken = result.sessionToken;
    slug = result.slug;
  } catch (err) {
    if (!(err instanceof SetupClaimLost)) throw err;
    return (await isSetupRequired(db)) ? WRONG_CODE : CLOSED;
  }

  try {
    const { ensurePageGallerySeeded } = await import("./page/page-gallery-bootstrap.js");
    await ensurePageGallerySeeded(db);
  } catch {
    // Non-fatal: the gallery stays empty until the next successful seed attempt.
  }

  return { ok: true, slug, sessionToken };
}
