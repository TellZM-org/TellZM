import { z } from "zod";
import { EMAIL_OPT_OUT_PREFERENCE_KEY, EmailOptOutPreferenceSchema } from "./notifications.js";

export const AppearanceValueSchema = z.enum(["light", "dark", "system"]);
export type AppearanceValue = z.infer<typeof AppearanceValueSchema>;

export const APPEARANCE_PREFERENCE_KEY = "appearance" as const;

export const WELL_KNOWN_PREFERENCE_VALIDATORS: Record<string, z.ZodTypeAny> = {
  [APPEARANCE_PREFERENCE_KEY]: AppearanceValueSchema,
  // Spec 078 phase 9 — the generic PUT /user-preferences/:key route runs
  // well-known values through their validator, so email.optOut can never
  // carry an essential (billing/security) category written that way. The
  // typed PUT /users/me/email-preferences route uses the same schema.
  [EMAIL_OPT_OUT_PREFERENCE_KEY]: EmailOptOutPreferenceSchema,
};
