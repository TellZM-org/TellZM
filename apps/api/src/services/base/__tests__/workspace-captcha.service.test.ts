// Feature 072 — workspace CAPTCHA settings + provider verification.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma, resetDb } from "../../../__tests__/setup.js";
import { encryptString } from "../../../lib/crypto.js";
import {
  getWorkspaceCaptchaSettings,
  updateWorkspaceCaptchaSettings,
  resolvePublicCaptcha,
  verifyCaptcha,
} from "../workspace-captcha.service.js";

const ENCRYPTION_KEY = "a".repeat(64);
const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedWorkspace() {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "Admin", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  return { workspaceId: ws.id, userId: user.id };
}

describe("workspace-captcha.service", () => {
  const originalFetch = globalThis.fetch;
  const originalEncryptionKey = process.env["ENCRYPTION_KEY"];

  beforeEach(async () => {
    await resetDb();
    process.env["ENCRYPTION_KEY"] = ENCRYPTION_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEncryptionKey === undefined) delete process.env["ENCRYPTION_KEY"];
    else process.env["ENCRYPTION_KEY"] = originalEncryptionKey;
    vi.restoreAllMocks();
  });

  describe("getWorkspaceCaptchaSettings", () => {
    it("returns defaults when no row exists", async () => {
      const { workspaceId } = await seedWorkspace();
      const dto = await getWorkspaceCaptchaSettings(prisma, workspaceId);
      expect(dto).toEqual({
        provider: "none",
        siteKey: null,
        minScore: 0.5,
        enabledForPublicForms: false,
        secretConfigured: false,
      });
    });

    it("never returns the encrypted secret", async () => {
      const { workspaceId } = await seedWorkspace();
      const encrypted = encryptString("super-secret", ENCRYPTION_KEY);
      await prisma.workspaceCaptchaSettings.create({
        data: {
          workspaceId,
          provider: "turnstile",
          siteKey: "site-key-1",
          secretKey: encrypted,
          enabledForPublicForms: true,
        },
      });

      const dto = await getWorkspaceCaptchaSettings(prisma, workspaceId);
      expect(dto.secretConfigured).toBe(true);
      expect(JSON.stringify(dto)).not.toContain("super-secret");
      expect(JSON.stringify(dto)).not.toContain(encrypted);
    });
  });

  describe("updateWorkspaceCaptchaSettings", () => {
    it("encrypts secretKey at rest and exposes secretConfigured", async () => {
      const { workspaceId } = await seedWorkspace();
      const result = await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site",
        secretKey: "sk-secret",
        enabledForPublicForms: true,
      });
      expect("data" in result).toBe(true);
      if (!("data" in result)) return;

      expect(result.data.secretConfigured).toBe(true);
      expect(result.data.provider).toBe("turnstile");
      expect(result.data.siteKey).toBe("pk-site");
      expect(result.data.enabledForPublicForms).toBe(true);

      const row = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });
      expect(row?.secretKey).toMatch(/^enc:/);
      expect(row?.secretKey).not.toBe("sk-secret");
    });

    it("keeps existing secret when secretKey is omitted on update", async () => {
      const { workspaceId } = await seedWorkspace();
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site",
        secretKey: "sk-secret",
        enabledForPublicForms: true,
      });
      const before = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });

      const result = await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site-2",
        enabledForPublicForms: true,
      });
      expect("data" in result).toBe(true);
      const after = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });
      expect(after?.secretKey).toBe(before?.secretKey);
      expect(result).toMatchObject({ data: { secretConfigured: true, siteKey: "pk-site-2" } });
    });

    it("clears secret when secretKey is empty string", async () => {
      const { workspaceId } = await seedWorkspace();
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site",
        secretKey: "sk-secret",
        enabledForPublicForms: true,
      });

      const result = await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site",
        secretKey: "",
        enabledForPublicForms: false,
      });
      expect("data" in result).toBe(true);
      if (!("data" in result)) return;
      expect(result.data.secretConfigured).toBe(false);

      const row = await prisma.workspaceCaptchaSettings.findUnique({ where: { workspaceId } });
      expect(row?.secretKey).toBeNull();
    });

    it("rejects enable without provider keys", async () => {
      const { workspaceId } = await seedWorkspace();
      const result = await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "none",
        enabledForPublicForms: true,
      });
      expect(result).toEqual({
        error: "VALIDATION_ERROR",
        message: "provider keys required to enable",
      });
    });
  });

  describe("resolvePublicCaptcha", () => {
    it("returns null when disabled", async () => {
      const { workspaceId } = await seedWorkspace();
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site",
        secretKey: "sk-secret",
        enabledForPublicForms: false,
      });
      expect(await resolvePublicCaptcha(prisma, workspaceId)).toBeNull();
    });

    it("returns provider + siteKey when fully configured and enabled", async () => {
      const { workspaceId } = await seedWorkspace();
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "hcaptcha",
        siteKey: "hc-site",
        secretKey: "hc-secret",
        enabledForPublicForms: true,
      });
      expect(await resolvePublicCaptcha(prisma, workspaceId)).toEqual({
        provider: "hcaptcha",
        siteKey: "hc-site",
      });
    });
  });

  describe("verifyCaptcha", () => {
    async function enableTurnstile(workspaceId: string) {
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "turnstile",
        siteKey: "pk-site",
        secretKey: "sk-secret",
        enabledForPublicForms: true,
      });
    }

    it("is not required when captcha is disabled", async () => {
      const { workspaceId } = await seedWorkspace();
      const result = await verifyCaptcha(prisma, workspaceId, undefined);
      expect(result).toEqual({ ok: true, required: false });
    });

    it("rejects blank token when required", async () => {
      const { workspaceId } = await seedWorkspace();
      await enableTurnstile(workspaceId);
      const result = await verifyCaptcha(prisma, workspaceId, "  ");
      expect(result).toEqual({ ok: false, required: true });
    });

    it("rejects invalid token from provider", async () => {
      const { workspaceId } = await seedWorkspace();
      await enableTurnstile(workspaceId);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 200 })),
      );

      const result = await verifyCaptcha(prisma, workspaceId, "bad-token", "1.2.3.4");
      expect(result).toEqual({ ok: false, required: true });
    });

    it("accepts valid turnstile token", async () => {
      const { workspaceId } = await seedWorkspace();
      await enableTurnstile(workspaceId);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
      );

      const result = await verifyCaptcha(prisma, workspaceId, "good-token", "1.2.3.4");
      expect(result).toEqual({ ok: true, required: true });
    });

    it("rejects recaptcha when score is below minScore", async () => {
      const { workspaceId } = await seedWorkspace();
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "recaptcha",
        siteKey: "rc-site",
        secretKey: "rc-secret",
        minScore: 0.7,
        enabledForPublicForms: true,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ success: true, score: 0.3 }), { status: 200 })),
      );

      const result = await verifyCaptcha(prisma, workspaceId, "token");
      expect(result).toEqual({ ok: false, required: true });
    });

    it("accepts recaptcha when score meets minScore", async () => {
      const { workspaceId } = await seedWorkspace();
      await updateWorkspaceCaptchaSettings(prisma, workspaceId, {
        provider: "recaptcha",
        siteKey: "rc-site",
        secretKey: "rc-secret",
        minScore: 0.5,
        enabledForPublicForms: true,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ success: true, score: 0.9 }), { status: 200 })),
      );

      const result = await verifyCaptcha(prisma, workspaceId, "token");
      expect(result).toEqual({ ok: true, required: true });
    });

    it("fails open on network error", async () => {
      const { workspaceId } = await seedWorkspace();
      await enableTurnstile(workspaceId);
      vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network down"))));

      const result = await verifyCaptcha(prisma, workspaceId, "token");
      expect(result).toEqual({ ok: true, required: true });
    });

    it("fails open on non-2xx provider response", async () => {
      const { workspaceId } = await seedWorkspace();
      await enableTurnstile(workspaceId);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("error", { status: 503 })),
      );

      const result = await verifyCaptcha(prisma, workspaceId, "token");
      expect(result).toEqual({ ok: true, required: true });
    });
  });
});
