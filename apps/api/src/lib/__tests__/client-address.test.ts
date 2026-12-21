/**
 * Unit tests for clientAddress (lib/client-address.ts): the visitor-address
 * header named by CLIENT_IP_HEADER is used only when it holds a single,
 * syntactically valid IP; every other case falls back to the proxy-derived
 * request.ip. The environment variable is restored after each case.
 */
import { describe, it, expect, afterEach } from "vitest";
import type { FastifyRequest } from "fastify";
import { clientAddress } from "../client-address.js";

const ENV_KEY = "CLIENT_IP_HEADER";
let savedEnv: string | undefined;

/** Set CLIENT_IP_HEADER for the current case, saving the prior value. */
function setIpHeaderEnv(value: string | undefined): void {
  savedEnv = process.env[ENV_KEY];
  if (value === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = value;
  }
}

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = savedEnv;
  }
});

/** A plain request stand-in carrying only headers and ip. */
function fakeRequest(
  headers: Record<string, string | string[]>,
  ip = "198.51.100.50",
): FastifyRequest {
  return { headers, ip } as FastifyRequest;
}

describe("clientAddress", () => {
  it("returns request.ip when CLIENT_IP_HEADER is unset", () => {
    setIpHeaderEnv(undefined);
    expect(clientAddress(fakeRequest({ "x-real-ip": "203.0.113.1" }))).toBe("198.51.100.50");
  });

  it("returns the configured header's value when it holds a valid IPv4", () => {
    setIpHeaderEnv("x-real-ip");
    expect(clientAddress(fakeRequest({ "x-real-ip": "203.0.113.1" }))).toBe("203.0.113.1");
  });

  it("returns the configured header's value when it holds a valid IPv6", () => {
    setIpHeaderEnv("x-real-ip");
    expect(clientAddress(fakeRequest({ "x-real-ip": "2001:db8::1" }))).toBe("2001:db8::1");
  });

  it("falls back to request.ip when the header value is not an IP", () => {
    setIpHeaderEnv("x-real-ip");
    expect(clientAddress(fakeRequest({ "x-real-ip": "not-an-ip" }))).toBe("198.51.100.50");
  });

  it("trims surrounding spaces from the header value", () => {
    setIpHeaderEnv("x-real-ip");
    expect(clientAddress(fakeRequest({ "x-real-ip": "  203.0.113.2  " }))).toBe("203.0.113.2");
  });

  it("falls back to request.ip when the header is array-valued", () => {
    setIpHeaderEnv("x-real-ip");
    expect(
      clientAddress(fakeRequest({ "x-real-ip": ["203.0.113.3", "203.0.113.4"] })),
    ).toBe("198.51.100.50");
  });

  it("falls back to request.ip when the configured header is absent", () => {
    setIpHeaderEnv("x-real-ip");
    expect(clientAddress(fakeRequest({}))).toBe("198.51.100.50");
  });
});
