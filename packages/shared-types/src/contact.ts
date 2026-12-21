import { z } from "zod";
import type { CaptchaProvider } from "./captcha.js";

// ─── Contact form (spec 078 T178, contracts/api-changes.md "Public") ────────

/**
 * A header-injection-safe string: no CR/LF. Applied to the fields that travel
 * into mail headers or the mail subject (name, email, subject). The message
 * body may contain line breaks — it is rendered escaped into the email body.
 */
const HEADER_SAFE = /^[^\r\n]+$/;

export const ContactMessageSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(HEADER_SAFE, "name must not contain line breaks"),
  email: z
    .string()
    .trim()
    .max(254)
    .email()
    .regex(HEADER_SAFE, "email must not contain line breaks"),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(HEADER_SAFE, "subject must not contain line breaks"),
  message: z.string().trim().min(1).max(5000),
});

export type ContactMessageInput = z.infer<typeof ContactMessageSchema>;

/**
 * Body of GET /public/contact-config: the captcha the contact page must
 * render, or null when no platform captcha is configured (the widget is then
 * not shown, like an unconfigured workspace captcha on public forms).
 */
export type PublicContactConfig = {
  captcha: {
    provider: Exclude<CaptchaProvider, "none">;
    siteKey: string;
  } | null;
};
