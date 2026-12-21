import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../api-client";

afterEach(() => void vi.unstubAllGlobals());

const answer = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

it("reads the envelope's code and message", async () => {
  answer(400, { success: false, error: { code: "VALIDATION_ERROR", message: "Invalid input" } });
  const err = await api.post("/tasks", {}).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).message).toBe("Invalid input");
  expect((err as ApiError).code).toBe("VALIDATION_ERROR");
});

it("still has a message when the answer is not in the envelope", async () => {
  answer(400, { statusCode: 400, error: "Bad Request", message: "Validation failed" });
  const err = (await api.post("/tasks", {}).catch((e: unknown) => e)) as ApiError;
  expect(err.message).toBe("Validation failed");
  expect(err.code).toBe("BAD_REQUEST");
  expect(err.status).toBe(400);
});

it("has a message when the answer is not JSON", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 })));
  const err = (await api.get("/tasks").catch((e: unknown) => e)) as ApiError;
  expect(err.message).toBe("Request failed (502)");
});

it("a refused or missing read is not asked for again; anything else once", async () => {
  const { retryUnlessRefused } = await import("../api-client");
  for (const status of [401, 403, 404]) expect(retryUnlessRefused(0, new ApiError("X", "no", status))).toBe(false);
  expect(retryUnlessRefused(0, new ApiError("X", "busy", 503))).toBe(true);
  expect(retryUnlessRefused(1, new ApiError("X", "busy", 503))).toBe(false);
  expect(retryUnlessRefused(0, new TypeError("network"))).toBe(true);
});

it("errorText shows the first reason of a field, else the message, else the fallback", async () => {
  const { errorText } = await import("../api-client");
  const detailed = new ApiError("VALIDATION_ERROR", "Invalid input", 400, { title: ["String must contain at most 500 character(s)"] });
  expect(errorText(detailed, "x")).toBe("title: String must contain at most 500 character(s)");
  expect(errorText(new ApiError("VALIDATION_ERROR", "Invalid input", 400, { _root: ["Pick one"] }), "x")).toBe("Pick one");
  expect(errorText(new ApiError("FORBIDDEN", "Not yours", 403), "x")).toBe("Not yours");
  expect(errorText(new TypeError("network"), "Try again.")).toBe("Try again.");
});
