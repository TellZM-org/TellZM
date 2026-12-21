import { z } from "zod";

// ─── Demo companions (spec 079 T068, contracts/api-changes.md §5) ───────────
//
// POST /demo/companion — UAT only (registered only when
// DEMO_COMPANION_ENABLED=1). A demo visitor who owns a sandbox adds a second
// (or third, or fourth) demo session to that sandbox, with edit or view access.

export const DEMO_COMPANION_ACCESS = ["edit", "view"] as const;
export type DemoCompanionAccess = (typeof DEMO_COMPANION_ACCESS)[number];

/** At most this many companion sessions per sandbox (the owner's own session not counted). */
export const MAX_DEMO_COMPANIONS = 3;

export const CreateDemoCompanionSchema = z
  .object({
    access: z.enum(DEMO_COMPANION_ACCESS),
  })
  .strict();

export type CreateDemoCompanionInput = z.infer<typeof CreateDemoCompanionSchema>;

/** 200 body of POST /demo/companion. */
export type DemoCompanionDTO = {
  /** Opaque session token, sent as `Bearer demo:<token>` (stored by the web exactly as /demo stores its own). */
  token: string;
  /** ISO time; the owner's session expiry — a companion never outlives the owner. */
  expiresAt: string;
  /** `<APP_URL>/demo/join?token=…` */
  joinUrl: string;
};

/** Refusals of POST /demo/companion. */
export const DEMO_NOT_OWNER = "NOT_DEMO_OWNER" as const;
export const DEMO_COMPANION_LIMIT = "LIMIT_REACHED" as const;
