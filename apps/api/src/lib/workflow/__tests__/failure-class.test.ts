import { describe, it, expect } from "vitest";
import { TemporaryStepError, classifyFailure, isTemporaryStatus } from "../failure-class.js";

// Classification of step failures (spec 080, T093, FR-035). Temporary: timeouts, network errors, HTTP 5xx
// and 429, database deadlock and connection errors. Everything else is permanent.

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function withStatus(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

describe("T093: classifyFailure", () => {
  it.each(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN"])("network code %s is temporary", (code) => {
    expect(classifyFailure(withCode("socket failed", code))).toBe("temporary");
  });

  it.each(["P1001", "P1002", "P1008", "P1017", "P2024", "P2034"])("database code %s is temporary", (code) => {
    expect(classifyFailure(withCode("database", code))).toBe("temporary");
  });

  it("a timed-out or aborted request is temporary", () => {
    const aborted = Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    const timedOut = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
    expect(classifyFailure(aborted)).toBe("temporary");
    expect(classifyFailure(timedOut)).toBe("temporary");
  });

  it("an HTTP 5xx and a 429 are temporary", () => {
    expect(classifyFailure(withStatus("receiver failed", 503))).toBe("temporary");
    expect(classifyFailure(withStatus("receiver failed", 500))).toBe("temporary");
    expect(classifyFailure(withStatus("too many requests", 429))).toBe("temporary");
  });

  it("an HTTP 400 is permanent", () => {
    expect(classifyFailure(withStatus("bad request", 400))).toBe("permanent");
    expect(classifyFailure(withStatus("not found", 404))).toBe("permanent");
  });

  it("a network error wrapped in a cause is temporary (fetch wraps the socket error)", () => {
    const socket = withCode("fetch failed", "ECONNRESET");
    const wrapped = Object.assign(new TypeError("fetch failed"), { cause: socket });
    expect(classifyFailure(wrapped)).toBe("temporary");
  });

  it("a Prisma error that is not a deadlock or connection error is permanent", () => {
    expect(classifyFailure(withCode("unique constraint", "P2002"))).toBe("permanent");
    expect(classifyFailure(withCode("record not found", "P2025"))).toBe("permanent");
  });

  it("an ordinary error with no code is permanent", () => {
    expect(classifyFailure(new Error("the module exploded"))).toBe("permanent");
  });

  it("a step outcome flagged temporary is temporary", () => {
    expect(classifyFailure({ status: "failed", plainReason: "try later", temporary: true })).toBe("temporary");
  });

  it("a step outcome with a temporary HTTP status in its details is temporary", () => {
    expect(classifyFailure({ status: "failed", plainReason: "receiver", details: { httpStatus: 503 } })).toBe("temporary");
    expect(classifyFailure({ status: "failed", plainReason: "receiver", details: { httpStatus: 400 } })).toBe("permanent");
  });

  it("a step outcome with no temporary mark is permanent", () => {
    expect(classifyFailure({ status: "failed", plainReason: "The change was refused" })).toBe("permanent");
  });

  it("anything that is not an error or an outcome is permanent", () => {
    expect(classifyFailure(undefined)).toBe("permanent");
    expect(classifyFailure("ECONNRESET")).toBe("permanent");
  });
});

describe("T093: isTemporaryStatus", () => {
  it("treats 429 and 5xx as temporary and nothing else", () => {
    expect(isTemporaryStatus(429)).toBe(true);
    expect(isTemporaryStatus(599)).toBe(true);
    expect(isTemporaryStatus(428)).toBe(false);
    expect(isTemporaryStatus(400)).toBe(false);
    expect(isTemporaryStatus(200)).toBe(false);
  });
});

describe("T093: TemporaryStepError", () => {
  it("carries the step and its reason", () => {
    const err = new TemporaryStepError("step-3", "The receiver answered 503");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("TemporaryStepError");
    expect(err.stepId).toBe("step-3");
    expect(err.reason).toBe("The receiver answered 503");
  });
});
