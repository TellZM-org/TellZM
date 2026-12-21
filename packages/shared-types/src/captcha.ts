import { z } from "zod";

export type CaptchaProvider = "none" | "turnstile" | "hcaptcha" | "recaptcha";

export type WorkspaceCaptchaSettingsDTO = {
  provider: CaptchaProvider;
  siteKey: string | null;
  minScore: number;
  enabledForPublicForms: boolean;
  /** True when a secret is stored; the secret itself is never returned. */
  secretConfigured: boolean;
};

export const UpdateWorkspaceCaptchaSchema = z.object({
  provider: z.enum(["none", "turnstile", "hcaptcha", "recaptcha"]),
  siteKey: z.string().nullable().optional(),
  /** Write-only. Omitted keeps the existing secret; empty string clears it. */
  secretKey: z.string().optional(),
  minScore: z.number().min(0).max(1).optional(),
  enabledForPublicForms: z.boolean().optional(),
});

export type UpdateWorkspaceCaptchaInput = z.output<typeof UpdateWorkspaceCaptchaSchema>;
