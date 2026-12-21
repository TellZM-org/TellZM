import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";
import { safeRequest, type SafeFetchFailure } from "../../safe-fetch.js";
import { hasCapability } from "../../../services/permission-resolver.service.js";
import { isTemporaryStatus } from "../failure-class.js";
import { revealHeaderValue } from "../header-secrets.js";
import { priorEffect, recordEffectAfter } from "../step-effects.js";
import { readConfig, SETTINGS_INVALID } from "./config-schemas.js";
import { demoSandboxBlocked } from "./demo-guard.js";
import { failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, StepOutcome } from "./registry.js";

// http.request (catalogue "Other actions", spec 080, T119, R17): a call to a customer-chosen web address.
//
// - The call goes through safeRequest: the address is judged at connect time (private and loopback addresses
//   are refused unless OUTBOUND_ALLOWED_HOSTS names the host), redirects are re-judged, the answer is capped
//   at 256 KiB and one 10 s deadline covers the whole exchange. This module does not duplicate those checks.
// - A FINAL outcome (a 2xx, 3xx or 4xx other than 429, or a permanent failure) is recorded in WorkflowStepEffect
//   (itemKind "http"), and a run that reaches the step again reports it and sends nothing. A temporary attempt
//   (a 5xx, a 429, a timeout, a dropped connection) records nothing, so the runner's retry sends again (T093).
// - Every request carries `Idempotency-Key: <runId>:<stepId>`, set after the configured headers, so a receiver
//   can de-duplicate the window a crash between the call and the record leaves open.
// - A timeout, a dropped connection, a 429 or a 5xx is temporary; any other failure, and a 3xx or 4xx answer,
//   is permanent. A 2xx answer succeeds.
// - Header values are sealed at save (definition.service.ts); this module reveals them for the call. A value
//   that does not open is refused, and nothing is sent.
// - Outputs: `status`, and `body`, which holds only the values at the configured `responsePaths`. A later step
//   reads them as `steps.<stepId>.body.<path>`. The body is never kept whole.

const TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 256 * 1024;
const EFFECT_KIND = "http";
const IDEMPOTENCY_HEADER = "Idempotency-Key";

// The config as the module reads it. It mirrors the catalogue's schema (shared-types http.ts); the runner has
// already parsed the step with that schema, and this parse gives each field its type without a cast.
const Config = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: z.string().min(1),
  headers: z.array(z.object({ name: z.string().min(1), value: z.string() })).optional(),
  body: z.string().optional(),
  responsePaths: z.array(z.string()).optional(),
});

const REASON_TEXT: Record<SafeFetchFailure, string> = {
  BAD_URL: "The address is not a valid http or https address",
  BLOCKED_HOST: "The address is not allowed",
  TOO_MANY_REDIRECTS: "The address redirected too many times",
  TOO_LARGE: "The answer is larger than the 256 KiB limit",
  TIMEOUT: "The address did not answer in time",
  HTTP_STATUS: "The address answered with an error",
  NETWORK: "The address could not be reached",
};

const REASONS: readonly SafeFetchFailure[] = [
  "BAD_URL",
  "BLOCKED_HOST",
  "TOO_MANY_REDIRECTS",
  "TOO_LARGE",
  "TIMEOUT",
  "HTTP_STATUS",
  "NETWORK",
];

/** What one call did: an answer with its status, or a failure before an answer. */
type Attempt = { kind: "answer"; status: number } | { kind: "failure"; reason: SafeFetchFailure };

function encodeAttempt(attempt: Attempt): string {
  return attempt.kind === "answer" ? `status:${attempt.status}` : `failure:${attempt.reason}`;
}

function decodeAttempt(itemId: string): Attempt | null {
  const [head, value] = itemId.split(":", 2);
  if (head === "status") {
    const status = Number(value);
    return Number.isInteger(status) ? { kind: "answer", status } : null;
  }
  if (head === "failure") {
    const reason = REASONS.find((candidate) => candidate === value);
    return reason === undefined ? null : { kind: "failure", reason };
  }
  return null;
}

/** The host of an address for a plan or a run record. Never the path or query, which may hold a key. */
function hostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

/** A 429, a 5xx, a timeout or a dropped connection: the step is tried again, and nothing is recorded for it. */
function isTemporaryAttempt(attempt: Attempt): boolean {
  if (attempt.kind === "answer") return isTemporaryStatus(attempt.status);
  return attempt.reason === "TIMEOUT" || attempt.reason === "NETWORK";
}

function outcomeOf(attempt: Attempt, host: string | null, outputs?: Record<string, unknown>): StepOutcome {
  if (attempt.kind === "answer") {
    const { status } = attempt;
    if (status >= 200 && status <= 299) {
      return { status: "succeeded", details: { httpStatus: status, host }, outputs: outputs ?? { status } };
    }
    if (isTemporaryStatus(status)) {
      return {
        status: "failed",
        plainReason: `The address answered ${status}; the step is tried again`,
        details: { httpStatus: status, host },
        outputs: { status },
        temporary: true,
      };
    }
    return {
      status: "failed",
      plainReason: `The address answered ${status}`,
      details: { httpStatus: status, host },
      outputs: { status },
    };
  }
  const temporary = attempt.reason === "TIMEOUT" || attempt.reason === "NETWORK";
  return {
    status: "failed",
    plainReason: REASON_TEXT[attempt.reason],
    details: { host, reason: attempt.reason },
    ...(temporary ? { temporary: true } : {}),
  };
}

/** The same outcome, marked as a repeat that sent nothing. */
function repeated(outcome: StepOutcome, host: string | null): StepOutcome {
  return { ...outcome, details: { ...(outcome.details ?? {}), host, alreadySent: true } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at a parsed path, read through own properties only (the context reader's rule). */
function valueAtSteps(root: unknown, steps: readonly workflowV2.PathSegment[]): unknown {
  let current: unknown = root;
  for (const step of steps) {
    if (typeof current !== "object" || current === null) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(current, String(step));
    if (descriptor === undefined) return undefined;
    current = descriptor.value;
  }
  return current;
}

type Holder = Record<string, unknown> | unknown[];

function isHolder(value: unknown): value is Holder {
  return Array.isArray(value) || isRecord(value);
}

/**
 * Sets a value at a path inside a holder, creating the lists and objects on the way. Keys are defined as own
 * properties, so a key such as `__proto__` cannot change a prototype; a non-index key on a list is skipped.
 */
function placeAt(holder: Holder, steps: readonly workflowV2.PathSegment[], value: unknown): void {
  const [head, ...rest] = steps;
  if (head === undefined) return;
  const key = String(head);
  if (key === "__proto__") return;
  if (Array.isArray(holder) && !/^\d+$/.test(key)) return;
  if (rest.length === 0) {
    defineOwn(holder, key, value);
    return;
  }
  const existing = Object.getOwnPropertyDescriptor(holder, key)?.value;
  let child: Holder;
  if (isHolder(existing)) {
    child = existing;
  } else {
    child = typeof rest[0] === "number" ? [] : {};
    defineOwn(holder, key, child);
  }
  placeAt(child, rest, value);
}

function defineOwn(holder: Holder, key: string, value: unknown): void {
  Object.defineProperty(holder, key, { value, enumerable: true, writable: true, configurable: true });
}

/** The values at the configured paths of a JSON answer, in the shape the paths name. A non-JSON answer has none. */
function keptBody(bytes: Buffer, paths: readonly string[] | undefined): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (paths === undefined || paths.length === 0) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return body;
  }
  for (const path of paths) {
    const steps = workflowV2.parsePath(path);
    if (steps === null) continue;
    const value = valueAtSteps(parsed, steps);
    if (value !== undefined) placeAt(body, steps, value);
  }
  return body;
}

async function authority(owner: { prisma: ActionRunContext["prisma"]; ownerId: string; workspaceId: string }): Promise<Authority> {
  if (await hasCapability(owner.prisma, owner.ownerId, owner.workspaceId, "manage_integrations")) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: "The workflow's owner cannot call web addresses",
    requirement: "manage_integrations",
    kind: "capability",
  };
}

async function plan(ctx: ActionRunContext): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  if (await demoSandboxBlocked(ctx.prisma, { workspaceId: ctx.workspaceId, ownerId: ctx.ownerId, actorId: ctx.context.actorId }, "http.request")) {
    return { status: "skipped", plainReason: "Web calls are not made from a demo sandbox", details: { reason: "demo_sandbox_restricted" } };
  }
  return { status: "succeeded", details: { dryRun: true, method: config.method, host: hostOf(config.url) } };
}

async function run(ctx: ActionRunContext): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  if (await demoSandboxBlocked(ctx.prisma, { workspaceId: ctx.workspaceId, ownerId: ctx.ownerId, actorId: ctx.context.actorId }, "http.request")) {
    return { status: "skipped", plainReason: "Web calls are not made from a demo sandbox", details: { reason: "demo_sandbox_restricted" } };
  }

  const host = hostOf(config.url);
  // At most once (R8): a run that reaches this step again reports what the first attempt did and sends nothing.
  const prior = await priorEffect(ctx.prisma, ctx.source.runId, ctx.stepId);
  if (prior !== null) {
    const recorded = decodeAttempt(prior.itemId);
    if (recorded === null) return { status: "succeeded", details: { host, alreadySent: true } };
    return repeated(outcomeOf(recorded, host), host);
  }

  const headers: Record<string, string> = {};
  for (const header of config.headers ?? []) {
    // The idempotency key is set below; a configured header of that name cannot replace it.
    if (header.name.toLowerCase() === IDEMPOTENCY_HEADER.toLowerCase()) continue;
    const value = revealHeaderValue(header.value);
    if (value === null) {
      return { status: "failed", plainReason: "A stored header value could not be read", details: { host } };
    }
    headers[header.name] = value;
  }
  headers[IDEMPOTENCY_HEADER] = `${ctx.source.runId}:${ctx.stepId}`;

  const result = await safeRequest(config.url, {
    method: config.method,
    headers,
    ...(config.body === undefined ? {} : { body: config.body }),
    maxBytes: MAX_ANSWER_BYTES,
    timeoutMs: TIMEOUT_MS,
  });
  const attempt: Attempt = result.ok ? { kind: "answer", status: result.status } : { kind: "failure", reason: result.reason };

  // A final outcome is recorded once the call has been made: a repeat of the step must not send again. A
  // temporary one is not recorded, so the runner's retry sends again.
  if (!isTemporaryAttempt(attempt)) {
    await recordEffectAfter(ctx.prisma, ctx.source.runId, ctx.stepId, { itemKind: EFFECT_KIND, itemId: encodeAttempt(attempt) });
  }

  const outputs = result.ok ? { status: result.status, body: keptBody(result.bytes, config.responsePaths) } : undefined;
  return outcomeOf(attempt, host, outputs);
}

export const httpRequest: ActionModule = {
  type: "http.request",
  authority: (owner) => authority({ prisma: owner.prisma, ownerId: owner.ownerId, workspaceId: owner.workspaceId }),
  plan,
  run,
};
