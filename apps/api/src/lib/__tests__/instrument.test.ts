/**
 * Tests for the error-reporter scrubber (spec 078 T100, research R17).
 *
 * scrubEvent is a PURE function and is called directly with hand-built
 * Sentry-shaped events — no DSN is ever set in this file, so the reporter
 * stays off in tests. Every case names what it catches.
 *
 * What must be scrubbed from any outgoing event:
 *   - the access token in the five public URL shapes
 *     (/data-apis/<token>, /v/<token>, /forms/public/<token>,
 *      /webhooks/inbound/<id>, /invite/<token>) wherever a URL string
 *     appears — request.url, breadcrumbs, extra, messages;
 *   - cookies and the authorization header (both header-name casings);
 *   - email addresses, wherever a string appears.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as Sentry from "@sentry/node";
import type { Event as SentryEvent } from "@sentry/node";
import { scrubEvent, initErrorReporter } from "../instrument.js";

const TOKEN = "tok_SUPERSECRET123";
const EMAIL = "jane.doe+tag@example.com";

function baseEvent(): SentryEvent {
  return {
    event_id: "e0f1e2e3e4e5e6e7e8e9eaebecedeeef",
    level: "error",
    message: "something broke",
    timestamp: 1760000000,
    environment: "test",
  };
}

describe("scrubEvent — token URL shapes", () => {
  it("strips the token from every one of the five shapes in request.url, keeping prefix and suffix", () => {
    const shapes = [
      { raw: `/data-apis/${TOKEN}`, want: "/data-apis/[filtered]" },
      { raw: `/v/${TOKEN}`, want: "/v/[filtered]" },
      { raw: `/forms/public/${TOKEN}`, want: "/forms/public/[filtered]" },
      { raw: `/webhooks/inbound/endpoint123`, want: "/webhooks/inbound/[filtered]" },
      { raw: `/invite/${TOKEN}`, want: "/invite/[filtered]" },
      // sub-paths and query strings survive — only the secret segment goes
      { raw: `/data-apis/${TOKEN}/records?limit=5`, want: "/data-apis/[filtered]/records?limit=5" },
      { raw: `/forms/public/${TOKEN}/submit`, want: "/forms/public/[filtered]/submit" },
    ];
    for (const { raw, want } of shapes) {
      const event = baseEvent();
      event.request = { url: raw, method: "GET" };
      const scrubbed = scrubEvent(event);
      expect(scrubbed.request?.url, `input ${raw}`).toBe(want);
      expect(scrubbed.request?.url, `input ${raw}`).not.toContain(TOKEN);
    }
  });

  // Catches: the scrubber only covering bare paths. Sentry's Node SDK sends
  // request.url as a FULL url, and tokens also surface in breadcrumbs
  // (http breadcrumbs carry the url in crumb.data.url) — e.g. a 500 on a
  // public share link.
  it("scrubs full URLs and breadcrumb urls/messages too", () => {
    const event = baseEvent();
    event.request = { url: `https://api.tellzm.com/v/${TOKEN}?x=1`, method: "GET" };
    event.breadcrumbs = [
      {
        timestamp: 1760000000,
        type: "http",
        category: "fetch",
        message: `GET /data-apis/${TOKEN}/records -> 500`,
        data: { url: `https://api.tellzm.com/data-apis/${TOKEN}/records` },
      },
    ];
    event.extra = { note: `visitor came from https://app.example.com/invite/${TOKEN}` };
    const scrubbed = scrubEvent(event);
    const dump = JSON.stringify(scrubbed);
    expect(dump).not.toContain(TOKEN);
    expect(scrubbed.request?.url).toBe("https://api.tellzm.com/v/[filtered]?x=1");
    expect((scrubbed.breadcrumbs?.[0]?.data as Record<string, unknown>)?.["url"]).toBe(
      "https://api.tellzm.com/data-apis/[filtered]/records",
    );
    expect(scrubbed.breadcrumbs?.[0]?.message).toBe("GET /data-apis/[filtered]/records -> 500");
    expect(scrubbed.extra?.["note"]).toBe("visitor came from https://app.example.com/invite/[filtered]");
  });

  // Catches: over-redaction. Ordinary routes carry no token; their URLs
  // must survive intact so a Sentry event stays debuggable.
  it("leaves ordinary URLs alone", () => {
    const event = baseEvent();
    event.request = { url: "/tasks/abc123?section=sec1", method: "PATCH" };
    event.breadcrumbs = [
      { timestamp: 1760000000, type: "http", category: "fetch", message: "GET /workspaces/ws1/projects/p1 -> 200" },
    ];
    const scrubbed = scrubEvent(event);
    expect(scrubbed.request?.url).toBe("/tasks/abc123?section=sec1");
    expect(scrubbed.breadcrumbs?.[0]?.message).toBe("GET /workspaces/ws1/projects/p1 -> 200");
  });

  // Catches: a segment boundary that only LOOKS like a shape — /versions/…
  // must not match /v/ (it is a different route and carries ids, not tokens).
  it("does not scrub /versions/<id> as if it were /v/<token>", () => {
    const event = baseEvent();
    event.request = { url: "/versions/snap123", method: "GET" };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.request?.url).toBe("/versions/snap123");
  });
});

describe("scrubEvent — cookies and authorization headers", () => {
  // Catches: session cookies or bearer tokens leaking with every event.
  // Both header casings must go (Sentry normalises to lowercase, but the
  // scrubber must not depend on that).
  it("drops cookie and authorization headers in both casings, keeps the rest", () => {
    const event = baseEvent();
    event.request = {
      url: "/tasks",
      method: "GET",
      headers: {
        cookie: "session=abc123",
        Cookie: "session=abc123",
        authorization: "Bearer sk_SECRET",
        Authorization: "Bearer sk_SECRET",
        "user-agent": "vitest",
      },
    };
    const scrubbed = scrubEvent(event);
    const headers = scrubbed.request?.headers as Record<string, unknown>;
    expect(headers).toBeDefined();
    expect(Object.keys(headers).map((k) => k.toLowerCase())).toEqual(["user-agent"]);
    expect(JSON.stringify(scrubbed)).not.toContain("sk_SECRET");
    expect(JSON.stringify(scrubbed)).not.toContain("session=abc123");
  });

  // Catches: Sentry's dedicated request.cookies field (the SDK may split
  // cookies out of the headers map into its own structure).
  it("drops the request.cookies object entirely", () => {
    const event = baseEvent();
    event.request = {
      url: "/tasks",
      method: "GET",
      cookies: { session: "abc123" } as Record<string, string>,
    };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(JSON.stringify(scrubbed)).not.toContain("abc123");
  });
});

describe("scrubEvent — email addresses", () => {
  // Catches: the account's own email attached as user identity on the event.
  it("removes user.email", () => {
    const event = baseEvent();
    event.user = { email: EMAIL };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.user?.email).toBeUndefined();
    expect(JSON.stringify(scrubbed)).not.toContain(EMAIL);
  });

  // Catches: emails embedded in free-text surfaces — the error message,
  // form bodies captured as request.data, extra payloads and breadcrumbs.
  it("redacts emails inside messages, request.data, extra and breadcrumbs", () => {
    const event = baseEvent();
    event.message = `invite for ${EMAIL} failed`;
    event.request = { url: "/tasks", method: "POST", data: `email=${encodeURIComponent(EMAIL)}&x=1` };
    event.extra = { owner: EMAIL, nested: { contact: `reach me at ${EMAIL} please` } };
    event.breadcrumbs = [{ timestamp: 1760000000, type: "info", category: "app", message: ` mailed ${EMAIL}` }];
    const scrubbed = scrubEvent(event);
    const dump = JSON.stringify(scrubbed);
    expect(dump).not.toContain(EMAIL);
    expect(dump).toContain("[filtered]");
    expect(scrubbed.message).toBe("invite for [filtered] failed");
    expect(scrubbed.extra?.["owner"]).toBe("[filtered]");
    expect(scrubbed.extra?.["nested"]).toEqual({ contact: "reach me at [filtered] please" });
  });

  // Catches: over-redaction of strings that merely contain an @ (versions,
  // package specs, hosts without a TLD shape must survive).
  it("does not redact @ signs that are not email addresses", () => {
    const event = baseEvent();
    event.extra = { version: "workspace@2026.1", host: "user@localhost" };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.extra?.["version"]).toBe("workspace@2026.1");
    expect(scrubbed.extra?.["host"]).toBe("user@localhost");
  });
});

describe("scrubEvent — purity and structure", () => {
  // Catches: the scrubber mutating the event in place — beforeSend gets the
  // same object the SDK may still hold; a mutation would corrupt retries
  // and make the function impossible to reason about.
  it("returns a new object and does not mutate its input", () => {
    const event = baseEvent();
    event.request = { url: `/v/${TOKEN}`, method: "GET", headers: { cookie: "session=abc123" } };
    event.user = { email: EMAIL };
    const snapshot = structuredClone(event);
    const scrubbed = scrubEvent(event);
    expect(event).toEqual(snapshot);
    expect(scrubbed).not.toBe(event);
    expect(scrubbed.request?.url).toBe("/v/[filtered]");
  });

  // Catches: scrubbing destroying unrelated event structure.
  it("preserves non-string fields and unrelated keys", () => {
    const event = baseEvent();
    event.request = { url: `/data-apis/${TOKEN}`, method: "POST" };
    event.fingerprint = ["group-a"];
    event.tags = { region: "eu" };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.fingerprint).toEqual(["group-a"]);
    expect(scrubbed.tags).toEqual({ region: "eu" });
    expect(scrubbed.level).toBe("error");
    expect(scrubbed.environment).toBe("test");
    expect(scrubbed.request?.method).toBe("POST");
  });
});

describe("initErrorReporter — gating", () => {
  beforeEach(() => {
    delete process.env["SENTRY_DSN"];
  });
  afterEach(() => {
    delete process.env["SENTRY_DSN"];
  });

  // Catches: a tests/dev boot without a DSN ending up with a half-initialised
  // reporter (which would try to ship events to an unset endpoint).
  it("initialises nothing when SENTRY_DSN is unset — the reporter stays off", () => {
    initErrorReporter();
    expect(Sentry.getClient()).toBeUndefined();
  });
});
