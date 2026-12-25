import { z } from "zod";
import { EMAIL_OPT_OUT_PREFERENCE_KEY, EmailOptOutPreferenceSchema } from "./notifications.js";

export const AppearanceValueSchema = z.enum(["light", "dark", "system"]);
export type AppearanceValue = z.infer<typeof AppearanceValueSchema>;

export const APPEARANCE_PREFERENCE_KEY = "appearance" as const;

/** What a person has seen of the guide (Help → Show me around). No value yet: never offered to them. */
export const GUIDE_PREFERENCE_KEY = "guide" as const;
export const GuidePreferenceSchema = z.object({
  /** The welcome was answered, or the guide opened from the menu: it does not open by itself any more. */
  welcomed: z.boolean(),
  /** Ids of the finished chapters. An id that no longer exists does no harm. */
  done: z.array(z.string().max(40)).max(50),
});
export type GuidePreference = z.infer<typeof GuidePreferenceSchema>;

export const WELL_KNOWN_PREFERENCE_VALIDATORS: Record<string, z.ZodTypeAny> = {
  [APPEARANCE_PREFERENCE_KEY]: AppearanceValueSchema,
  [GUIDE_PREFERENCE_KEY]: GuidePreferenceSchema,
  // Spec 078 phase 9 — the generic PUT /user-preferences/:key route runs
  // well-known values through their validator, so email.optOut can never
  // carry an essential (billing/security) category written that way. The
  // typed PUT /users/me/email-preferences route uses the same schema.
  [EMAIL_OPT_OUT_PREFERENCE_KEY]: EmailOptOutPreferenceSchema,
};
