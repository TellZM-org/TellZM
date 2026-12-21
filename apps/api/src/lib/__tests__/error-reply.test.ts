import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { errorReply } from "../error-reply.js";

describe("errorReply", () => {
  it("sends a prepared answer as it is", () => {
    const err = Object.assign(new Error("Validation failed"), {
      statusCode: 400,
      response: { success: false, error: { code: "VALIDATION_ERROR", message: "Invalid input" } },
    });
    expect(errorReply(err, true)).toEqual({ statusCode: 400, body: err.response });
  });

  it("keeps the message of a refusal, with a code from its status, also in production", () => {
    const err = Object.assign(new Error("Not your form"), { statusCode: 403 });
    expect(errorReply(err, true)).toEqual({
      statusCode: 403,
      body: { success: false, error: { code: "FORBIDDEN", message: "Not your form" } },
    });
    const schema = Object.assign(new Error("body must be object"), { statusCode: 400, validation: [] });
    expect((errorReply(schema, true).body as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  });

  it("hides a server failure in production only", () => {
    const err = new Error("connection reset");
    expect(errorReply(err, true)).toEqual({
      statusCode: 500,
      body: { success: false, error: { code: "INTERNAL_ERROR", message: "Internal server error" } },
    });
    expect((errorReply(err, false).body as { error: { message: string } }).error.message).toBe("connection reset");
  });
});

describe("index.ts", () => {
  it("sets the error handler before the first plugin, so every route uses it", () => {
    const src = readFileSync(fileURLToPath(new URL("../../index.ts", import.meta.url)), "utf8");
    const handler = src.indexOf("fastify.setErrorHandler(");
    const firstRegister = src.indexOf("fastify.register(");
    expect(handler).toBeGreaterThan(-1);
    expect(firstRegister).toBeGreaterThan(-1);
    expect(handler).toBeLessThan(firstRegister);
  });
});
