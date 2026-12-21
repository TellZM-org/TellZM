// Temporary or permanent (spec 080, T093, R8, FR-035). A step that fails for a reason that can clear on
// its own (a timeout, a dropped connection, an HTTP 5xx or 429, a database deadlock) is temporary: the
// job is retried and the run resumes at that step. Everything else is permanent: the step fails once and
// the job is not retried.
//
// `classifyFailure` takes either a thrown error or a step's outcome, so the runner classifies both the
// errors a module throws and the failures it returns.

export type FailureClass = "temporary" | "permanent";

/** Node and fetch error codes that mean the network failed for a moment. */
export const TEMPORARY_NETWORK_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ECONNABORTED",
  "EPIPE",
]);

/**
 * Prisma codes that mean the database could not finish the write this time: P1001 (cannot reach the
 * server), P1002 (the server timed out), P1008 (the operation timed out), P1017 (the server closed the
 * connection), P2024 (no connection from the pool before the timeout), P2034 (a write conflict or deadlock,
 * "transaction failed due to a write conflict").
 */
export const TEMPORARY_PRISMA_CODES: ReadonlySet<string> = new Set([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2024",
  "P2034",
]);

/** Error names a fetch or a timeout signal gives when it gave up. */
const TEMPORARY_ERROR_NAMES: ReadonlySet<string> = new Set(["AbortError", "TimeoutError"]);

/** How far down an error's `cause` chain the classifier looks (fetch wraps the socket error once). */
const CAUSE_DEPTH = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A temporary HTTP status: 429, or any 5xx. */
export function isTemporaryStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/** A step outcome has a string `status` (succeeded, failed, skipped); an HTTP error has a number or none. */
function isStepOutcome(value: Record<string, unknown>): boolean {
  return typeof value["status"] === "string";
}

function classifyError(err: Record<string, unknown>, depth: number): FailureClass {
  const name = err["name"];
  if (typeof name === "string" && TEMPORARY_ERROR_NAMES.has(name)) return "temporary";

  const code = err["code"];
  if (typeof code === "string" && (TEMPORARY_NETWORK_CODES.has(code) || TEMPORARY_PRISMA_CODES.has(code))) {
    return "temporary";
  }

  for (const key of ["status", "statusCode"]) {
    const status = err[key];
    if (typeof status === "number" && isTemporaryStatus(status)) return "temporary";
  }

  const cause = err["cause"];
  if (depth < CAUSE_DEPTH && isRecord(cause)) return classifyError(cause, depth + 1);
  return "permanent";
}

/**
 * Classifies a failure as temporary or permanent.
 *
 * - A step outcome: temporary when its `temporary` flag is set, or its details carry an HTTP status
 *   that is temporary (`httpStatus` or `statusCode`).
 * - An error: temporary when its name is an abort or timeout, its code is a network or database code
 *   from the lists above, or its status is 429 or 5xx. Its `cause` chain is checked too.
 * - Anything else is permanent.
 */
export function classifyFailure(input: unknown): FailureClass {
  if (!isRecord(input)) return "permanent";
  if (isStepOutcome(input)) {
    if (input["temporary"] === true) return "temporary";
    const details = input["details"];
    if (isRecord(details)) {
      for (const key of ["httpStatus", "statusCode"]) {
        const status = details[key];
        if (typeof status === "number" && isTemporaryStatus(status)) return "temporary";
      }
    }
    return "permanent";
  }
  return classifyError(input, 0);
}

/**
 * Thrown by the runner when a step fails temporarily and the job will be tried again. The run is left
 * RUNNING, its step is recorded as failed-with-retry, and BullMQ runs the job again, which resumes the run.
 */
export class TemporaryStepError extends Error {
  readonly stepId: string;
  readonly reason: string;

  constructor(stepId: string, reason: string) {
    super(`step ${stepId} failed temporarily: ${reason}`);
    this.name = "TemporaryStepError";
    this.stepId = stepId;
    this.reason = reason;
  }
}
