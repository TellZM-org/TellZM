/**
 * Per-workspace CAPTCHA policy for public form submissions (feature 072).
 * Secrets are AES-256-GCM encrypted at rest via lib/crypto; only
 * `secretConfigured` is ever returned to clients.
 */

import type { PrismaClient } from "@prisma/client";
import type {
  CaptchaProvider,
  UpdateWorkspaceCaptchaInput,
  WorkspaceCaptchaSettingsDTO,
} from "@axon/shared-types";
import { decryptString, encryptString } from "../../lib/crypto.js";

const DEFAULTS: WorkspaceCaptchaSettingsDTO = {
  provider: "none",
  siteKey: null,
  minScore: 0.5,
  enabledForPublicForms: false,
  secretConfigured: false,
};

const PROVIDER_VERIFY_URL: Record<Exclude<CaptchaProvider, "none">, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  hcaptcha: "https://hcaptcha.com/siteverify",
  recaptcha: "https://www.google.com/recaptcha/api/siteverify",
};

export { PROVIDER_VERIFY_URL };

const FETCH_TIMEOUT_MS = 5000;

type CaptchaRow = {
  provider: string;
  siteKey: string | null;
  secretKey: string | null;
  minScore: number;
  enabledForPublicForms: boolean;
};

function rowToDto(row: CaptchaRow): WorkspaceCaptchaSettingsDTO {
  return {
    provider: row.provider as CaptchaProvider,
    siteKey: row.siteKey,
    minScore: row.minScore,
    enabledForPublicForms: row.enabledForPublicForms,
    secretConfigured: row.secretKey != null,
  };
}

function isCaptchaProvider(value: string): value is CaptchaProvider {
  return value === "none" || value === "turnstile" || value === "hcaptcha" || value === "recaptcha";
}

function isEnabledCaptcha(row: CaptchaRow | null): row is CaptchaRow & {
  provider: Exclude<CaptchaProvider, "none">;
  siteKey: string;
  secretKey: string;
} {
  return (
    !!row &&
    row.enabledForPublicForms &&
    row.provider !== "none" &&
    isCaptchaProvider(row.provider) &&
    !!row.siteKey &&
    !!row.secretKey
  );
}

export async function getWorkspaceCaptchaSettings(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<WorkspaceCaptchaSettingsDTO> {
  const row = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });
  if (!row) return { ...DEFAULTS };
  return rowToDto(row);
}

export async function updateWorkspaceCaptchaSettings(
  prisma: PrismaClient,
  workspaceId: string,
  input: UpdateWorkspaceCaptchaInput,
): Promise<{ data: WorkspaceCaptchaSettingsDTO } | { error: string; message: string }> {
  const encryptionKey = process.env["ENCRYPTION_KEY"];
  if (!encryptionKey) {
    return { error: "CONFIG_ERROR", message: "ENCRYPTION_KEY not configured" };
  }

  const existing = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });

  const provider = input.provider ?? (existing?.provider as CaptchaProvider | undefined) ?? "none";
  const siteKey =
    input.siteKey !== undefined ? input.siteKey : (existing?.siteKey ?? null);
  const minScore = input.minScore ?? existing?.minScore ?? DEFAULTS.minScore;
  const enabledForPublicForms =
    input.enabledForPublicForms ?? existing?.enabledForPublicForms ?? false;

  let secretKey: string | null;
  if (input.secretKey !== undefined) {
    if (input.secretKey === "") {
      secretKey = null;
    } else {
      secretKey = encryptString(input.secretKey, encryptionKey);
    }
  } else {
    secretKey = existing?.secretKey ?? null;
  }

  if (enabledForPublicForms) {
    if (provider === "none" || !siteKey || !secretKey) {
      return { error: "VALIDATION_ERROR", message: "provider keys required to enable" };
    }
  }

  const data = {
    workspaceId,
    provider,
    siteKey,
    secretKey,
    minScore,
    enabledForPublicForms,
  };

  const row = existing
    ? await prisma.workspaceCaptchaSettings.update({ where: { workspaceId }, data })
    : await prisma.workspaceCaptchaSettings.create({ data });

  return { data: rowToDto(row) };
}

export async function resolvePublicCaptcha(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<{ provider: CaptchaProvider; siteKey: string } | null> {
  const row = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });
  if (!isEnabledCaptcha(row)) return null;
  return { provider: row.provider, siteKey: row.siteKey };
}

type SiteverifyResponse = {
  success?: boolean;
  score?: number;
};

/**
 * Shared provider siteverify call (also used by the platform-level contact
 * captcha, spec 078 T178): POSTs the secret + token (+ optional visitor ip)
 * with a hard timeout, returning the parsed response or "network_error".
 */
export async function callSiteverify(
  url: string,
  secret: string,
  token: string,
  ip?: string,
): Promise<SiteverifyResponse | "network_error"> {
  const body = new URLSearchParams({
    secret,
    response: token,
    ...(ip ? { remoteip: ip } : {}),
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: controller.signal,
    });
    if (!response.ok) return "network_error";
    return (await response.json()) as SiteverifyResponse;
  } catch {
    return "network_error";
  } finally {
    clearTimeout(timeout);
  }
}

export async function verifyCaptcha(
  prisma: PrismaClient,
  workspaceId: string,
  token: string | undefined,
  ip?: string,
): Promise<{ ok: boolean; required: boolean }> {
  const row = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });
  if (!isEnabledCaptcha(row)) {
    return { ok: true, required: false };
  }

  const trimmed = token?.trim();
  if (!trimmed) {
    return { ok: false, required: true };
  }

  const encryptionKey = process.env["ENCRYPTION_KEY"];
  if (!encryptionKey) {
    console.warn("[captcha] ENCRYPTION_KEY not configured — failing open");
    return { ok: true, required: true };
  }

  let secret: string;
  try {
    secret = decryptString(row.secretKey, encryptionKey);
  } catch (err) {
    console.warn("[captcha] failed to decrypt secret — rejecting submission", err);
    return { ok: false, required: true };
  }

  const url = PROVIDER_VERIFY_URL[row.provider];
  const result = await callSiteverify(url, secret, trimmed, ip);
  if (result === "network_error") {
    console.warn(`[captcha] provider ${row.provider} unreachable — failing open`);
    return { ok: true, required: true };
  }

  if (row.provider === "recaptcha") {
    const score = typeof result.score === "number" ? result.score : 0;
    const ok = result.success === true && score >= row.minScore;
    return { ok, required: true };
  }

  return { ok: result.success === true, required: true };
}
