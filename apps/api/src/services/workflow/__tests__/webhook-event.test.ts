/**
 * The headers a webhook event keeps (spec 080, T060, delta 16b point 4). Pure: no database.
 */
import { describe, it, expect } from "vitest";
import { filterWebhookHeaders } from "../webhook-event.js";

describe("filterWebhookHeaders", () => {
  it("drops credentials, signatures, cookies and the sender's address, and keeps the rest", () => {
    const kept = filterWebhookHeaders({
      "x-gitlab-token": "gitlab-token-value",
      "x-shopify-hmac-sha256": "hmac-value",
      "x-api-key": "api-key-value",
      "x-forwarded-for": "203.0.113.9",
      "x-real-ip": "203.0.113.10",
      "cf-connecting-ip": "203.0.113.11",
      "true-client-ip": "203.0.113.12",
      forwarded: "for=203.0.113.13",
      "x-hub-signature-256": "sha256=abc",
      "x-client-secret": "secret-value",
      "x-password-reset": "reset-value",
      "x-session-id": "session-value",
      cookie: "a=b",
      "set-cookie": "c=d",
      authorization: "Bearer x",
      "x-github-event": "push",
      "x-custom": ["one", "two"],
    });

    expect(kept).toEqual({ "x-github-event": "push", "x-custom": "one, two" });
    expect(kept).toHaveProperty("x-github-event", "push");
  });

  it("lower-cases the names it keeps", () => {
    expect(filterWebhookHeaders({ "X-Github-Event": "ping" })).toEqual({ "x-github-event": "ping" });
  });
});
