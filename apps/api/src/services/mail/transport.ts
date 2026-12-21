/** How this process sends mail (spec 081 T074): over SMTP when SMTP_HOST is set, else with Resend, else not at all. */
import { UnrecoverableError } from "bullmq";
import nodemailer from "nodemailer";
import { Resend } from "resend";
import { appUrl } from "../../lib/public-urls.js";

export type MailMessage = {
  to: string[];
  subject: string;
  html: string;
  replyTo?: string;
  headers?: Record<string, string>;
};

const setting = (name: string) => process.env[name]?.trim() || undefined;

/** What the administrator has to set before this installation can send mail; null = it can. */
export function mailNeeds(): string | null {
  if (setting("SMTP_HOST")) return setting("EMAIL_FROM") ? null : "EMAIL_FROM";
  return setting("RESEND_API_KEY") ? null : "SMTP_HOST and EMAIL_FROM, or RESEND_API_KEY";
}

export const isMailAvailable = () => mailNeeds() === null;

export function resolveFromAddress(): string {
  return setting("EMAIL_FROM") ?? `TellZM <noreply@${new URL(appUrl()).hostname}>`;
}

/** Returns the id the message got. Throws when it was not accepted; an UnrecoverableError is not worth a second try. */
export async function sendMail(message: MailMessage): Promise<string | undefined> {
  const needs = mailNeeds();
  if (needs) throw new Error(`Email NOT sent: this installation sends no mail. Set ${needs} on the API and restart it.`);
  return setting("SMTP_HOST") ? sendWithSmtp(message) : sendWithResend(message);
}

async function sendWithSmtp(message: MailMessage): Promise<string | undefined> {
  const port = Number(setting("SMTP_PORT") ?? 587);
  const secure = setting("SMTP_SECURE")?.toLowerCase();
  const user = setting("SMTP_USER");
  // Port 465 speaks TLS from the first byte, every other port starts in the clear and must then change to TLS.
  const tlsFromStart = secure === "true" || (secure === undefined && port === 465);
  const transport = nodemailer.createTransport({
    host: setting("SMTP_HOST"),
    port,
    secure: tlsFromStart,
    requireTLS: !tlsFromStart && secure !== "none",
    ignoreTLS: secure === "none",
    ...(user ? { auth: { user, pass: process.env["SMTP_PASSWORD"] ?? "" } } : {}),
    connectionTimeout: 10_000,
    socketTimeout: 30_000,
  });
  try {
    const sent = await transport.sendMail({ from: resolveFromAddress(), ...message });
    if (sent.rejected.length > 0) console.error(`[mail] refused for ${sent.rejected.length} recipient(s)`);
    return sent.messageId;
  } catch (err) {
    const text = `SMTP: ${err instanceof Error ? err.message : String(err)}`;
    // 5xx is the server's final answer (RFC 5321), everything else may work later.
    const final = err instanceof Error && "responseCode" in err && Number(err.responseCode) >= 500;
    throw final ? new UnrecoverableError(text) : new Error(text);
  }
}

let resend: { key: string; client: Resend } | null = null;

async function sendWithResend(message: MailMessage): Promise<string | undefined> {
  const key = setting("RESEND_API_KEY")!;
  if (resend?.key !== key) resend = { key, client: new Resend(key) };
  const result = await resend.client.emails.send({ from: resolveFromAddress(), ...message });
  if (result.error) {
    console.error(`[mail] Resend rejected the send:`, result.error);
    throw new Error(`Resend API error: ${result.error.message}`);
  }
  return result.data?.id;
}
