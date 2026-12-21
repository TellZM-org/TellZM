import type { WorkflowSnapshotPayload } from "@axon/shared-types";
import { decryptString, encryptString } from "../crypto.js";

// Header values of an `http.request` step are secrets (spec 080, T119, R17). A save seals each value with
// ENCRYPTION_KEY through the existing AES-256-GCM helper (lib/crypto.ts); the sealed text carries the `enc:`
// marker, so a value that is already sealed is never sealed twice (a restore or a copy of a stored
// definition carries sealed values). A read of the definition shows `SAVED_HEADER_VALUE` in place of each
// value; a save that sends that word back keeps the stored secret. The module decrypts at run time.

/** What a read shows for a stored header value, and what a save sends back to keep it. The web uses the same word. */
export const SAVED_HEADER_VALUE = "__unchanged__";

/** The longest header value (HeaderSchema). A sealed value is longer, so it must still fit in what the schema allows. */
export const HEADER_VALUE_MAX = 4096;

const MARK = "enc:";

function keyFromEnv(): string {
  const key = process.env["ENCRYPTION_KEY"];
  if (!key) throw new Error("ENCRYPTION_KEY is required to store a header secret");
  return key;
}

/** The plain value of a stored header value, or null when it is not sealed or does not open with this key. */
export function revealHeaderValue(stored: string): string | null {
  if (!stored.startsWith(MARK)) return null;
  try {
    return decryptString(stored, keyFromEnv());
  } catch {
    return null;
  }
}

/** Whether a value is a sealed secret that opens with this key. A user's own text that starts `enc:` is not one. */
export function isStoredSecret(value: string): boolean {
  return revealHeaderValue(value) !== null;
}

/** Seals a plain header value for storage. */
export function sealHeaderValue(plain: string): string {
  return encryptString(plain, keyFromEnv());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/**
 * The host of a web address, or null when the value is not an address with a host (a placeholder, for one). A
 * header secret is kept on a re-save only for the same host (T126 I2), so both sides are read with this.
 */
export function hostOfAddress(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

/** A workflow snapshot with the header values of its rules masked, for a read (T126 item 2). */
export function maskWorkflowPayloadSecrets(payload: WorkflowSnapshotPayload): WorkflowSnapshotPayload {
  return {
    ...payload,
    rules: payload.rules.map((rule) =>
      rule.steps === undefined ? rule : { ...rule, steps: maskHeaderSecrets(rule.steps) },
    ),
  };
}

/**
 * A definition's steps with every http.request header value replaced by SAVED_HEADER_VALUE, for a read.
 * Header names stay. Branch arms are masked too. Anything that is not a step list comes back as it is.
 */
export function maskHeaderSecrets(steps: unknown): unknown {
  if (!isList(steps)) return steps;
  return steps.map((step: unknown): unknown => {
    if (!isRecord(step)) return step;
    if (step["kind"] === "branch") {
      return { ...step, then: maskHeaderSecrets(step["then"]), else: maskHeaderSecrets(step["else"]) };
    }
    const config = step["config"];
    if (step["kind"] !== "action" || step["type"] !== "http.request" || !isRecord(config)) return step;
    const headers = config["headers"];
    if (!isList(headers)) return step;
    const masked = headers.map((header: unknown): unknown =>
      isRecord(header) ? { ...header, value: SAVED_HEADER_VALUE } : header,
    );
    return { ...step, config: { ...config, headers: masked } };
  });
}
