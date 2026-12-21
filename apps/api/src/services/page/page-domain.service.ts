import type { PrismaClient } from "@prisma/client";
import { Resolver } from "dns/promises";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PublicDomainDTO } from "@axon/shared-types";
import { PublicDomainNameSchema } from "@axon/shared-types";
import { randomBytes } from "crypto";
import { assertCapability } from "../../edition/entitlements.js";

type DomainRow = {
  id: string;
  workspaceId: string;
  domain: string;
  verified: boolean;
  verificationToken: string;
  tlsCertExpiry: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function rowToDTO(row: DomainRow): PublicDomainDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    domain: row.domain,
    verified: row.verified,
    verificationToken: row.verificationToken,
    tlsCertExpiry: row.tlsCertExpiry?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The piece of the DNS resolver the verification needs, injected so tests can
 * fake TXT records without touching real DNS. `cancel` is optional so a test
 * double without one keeps working.
 */
export type TxtResolver = {
  resolveTxt(domain: string): Promise<string[][]>;
  cancel?(): void;
};

const DNS_LOOKUP_TIMEOUT_MS = 5000;

function defaultTxtResolver(): TxtResolver {
  // Spec 078 T168 (review item 7a): the resolver's OWN retries must stay
  // inside the 5-second budget — Node's Resolver multiplies timeout × tries,
  // so timeout 5000 with tries 2 could run ten seconds before our hard bound
  // fired. 2500 × 2 fits the budget.
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  return {
    resolveTxt: (domain) => resolver.resolveTxt(domain),
    cancel: () => resolver.cancel(),
  };
}

/** Hard bound on the lookup so a stuck resolver cannot hang the request. */
function withTimeout<T>(promise: Promise<T>, ms: number, onCancel?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Spec 078 T168 (review item 7a): cancel the in-flight resolver
        // query when the timeout fires, so the socket does not keep the
        // request (and the event loop) waiting behind our back.
        onCancel?.();
        reject(new Error("DNS lookup timed out"));
      }, ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function addDomain(
  prisma: PrismaClient,
  workspaceId: string,
  domain: string,
): Promise<ServiceResult<PublicDomainDTO>> {
  // Spec 078 T168 (review item 7d): the domain is validated by the shared
  // schema — lower-cased, trailing dot stripped, single-label names, IP
  // addresses, localhost, .internal and wildcards rejected — instead of
  // trusting the request body's own normalisation.
  const parsed = PublicDomainNameSchema.safeParse(domain);
  if (!parsed.success) {
    return { error: "VALIDATION_ERROR", message: "Not a valid domain name" };
  }
  const normalized = parsed.data;

  // Spec 078 T168 (review item 7c): the capability gate runs BEFORE the
  // uniqueness lookup, so a refused plan cannot learn whether a domain is
  // already registered (the CONFLICT answer would otherwise leak it).
  const capGate = await assertCapability(prisma, { workspaceId }, "customDomains");
  if (!capGate.ok) return capGate.error;

  const existing = await prisma.publicDomain.findUnique({ where: { domain: normalized } });
  if (existing) return { error: "CONFLICT", message: "Domain already registered" };

  const verificationToken = `axon-verify-${randomBytes(16).toString("hex")}`;

  const row = await prisma.publicDomain.create({
    data: {
      workspaceId,
      domain: normalized,
      verificationToken,
    },
  });

  return { data: rowToDTO(row) };
}

/**
 * Does the apex TXT record of `domain` carry `token`? This is the one real DNS
 * lookup: verifyDomain and the recheck (T247) both call it. Any failure —
 * NXDOMAIN, resolver outage, timeout — answers false, never a throw.
 */
export async function txtRecordHasToken(
  domain: string,
  token: string,
  txtResolver: TxtResolver = defaultTxtResolver(),
  timeoutMs: number = DNS_LOOKUP_TIMEOUT_MS,
): Promise<boolean> {
  // Spec 078 T168: real DNS TXT lookup at the domain apex. Any failure —
  // NXDOMAIN, resolver outage, timeout — means "not verified yet", never a 500.
  let records: string[][];
  try {
    records = await withTimeout(
      txtResolver.resolveTxt(domain),
      timeoutMs,
      () => txtResolver.cancel?.(),
    );
  } catch {
    return false;
  }

  // Spec 078 T168 (review item 7b): a TXT record's strings are CHUNKS of one
  // value — a token longer than 255 bytes (or split by the DNS provider) only
  // matches when the chunks are joined, never chunk by chunk.
  return records.some((chunks) => chunks.join("").trim() === token);
}

export async function verifyDomain(
  prisma: PrismaClient,
  domainId: string,
  txtResolver: TxtResolver = defaultTxtResolver(),
  opts?: { timeoutMs?: number },
): Promise<ServiceResult<PublicDomainDTO>> {
  const timeoutMs = opts?.timeoutMs ?? DNS_LOOKUP_TIMEOUT_MS;
  const row = await prisma.publicDomain.findUnique({ where: { id: domainId } });
  if (!row) return { error: "NOT_FOUND", message: "Domain not found" };

  if (row.verified) return { data: rowToDTO(row) };

  const dnsVerified = await txtRecordHasToken(
    row.domain,
    row.verificationToken,
    txtResolver,
    timeoutMs,
  );

  if (!dnsVerified) {
    return { error: "VERIFICATION_FAILED", message: "DNS TXT record not found" };
  }

  const updated = await prisma.publicDomain.update({
    where: { id: domainId },
    data: { verified: true },
  });

  return { data: rowToDTO(updated) };
}

export async function removeDomain(
  prisma: PrismaClient,
  domainId: string,
  workspaceId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const row = await prisma.publicDomain.findFirst({
    where: { id: domainId, workspaceId },
  });
  if (!row) return { error: "NOT_FOUND", message: "Domain not found" };

  await prisma.publicDomain.delete({ where: { id: domainId } });
  return { data: { deleted: true } };
}

export async function listDomains(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceResult<PublicDomainDTO[]>> {
  const rows = await prisma.publicDomain.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
  });
  return { data: rows.map(rowToDTO) };
}

/** The columns the recheck reads from a verified domain. */
export type VerifiedDomainRow = {
  id: string;
  workspaceId: string;
  domain: string;
  verificationToken: string;
};

/**
 * The only Prisma call the recheck may make is `findMany`. Typing the store
 * this narrowly means the recheck cannot write by accident (spec 078 T247:
 * it changes nothing; the owner decides what happens to a failing domain).
 */
export type VerifiedDomainStore = {
  publicDomain: {
    findMany(args: { where: { verified: true } }): Promise<VerifiedDomainRow[]>;
  };
};

export type VerifiedDomainRecheck = {
  /** How many verified domains were checked. */
  checked: number;
  /** The verified domains whose apex TXT record no longer carries the token. */
  failing: VerifiedDomainRow[];
};

/**
 * Re-checks every verified domain with the same DNS lookup verifyDomain uses
 * (txtRecordHasToken). Domains that fail are returned, not changed: they stay
 * verified. Checks run one after another, so the resolver never has two
 * queries in flight.
 */
export async function recheckVerifiedDomains(
  prisma: VerifiedDomainStore,
  txtResolver: TxtResolver = defaultTxtResolver(),
  opts?: { timeoutMs?: number },
): Promise<VerifiedDomainRecheck> {
  const rows = await prisma.publicDomain.findMany({ where: { verified: true } });
  const failing: VerifiedDomainRow[] = [];
  for (const row of rows) {
    const stillVerified = await txtRecordHasToken(
      row.domain,
      row.verificationToken,
      txtResolver,
      opts?.timeoutMs,
    );
    if (!stillVerified) failing.push(row);
  }
  return { checked: rows.length, failing };
}
