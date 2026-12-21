/**
 * clientIpFrom (services/data-table-api/data-table-api-access.helper.ts) —
 * spec 078 T020: the address that feeds the data-API IP allowlist, its
 * throttle counters, its rate-limit bucket and its access log must be what
 * clientAddress (lib/client-address.ts) returns — the header named by
 * CLIENT_IP_HEADER when that header holds a valid IP, otherwise request.ip.
 *
 * A forged CF-Connecting-IP or X-Forwarded-For must NOT change the result:
 * on the production hosting platform the caller controls every such header,
 * so keying on them let one caller rotate its identity per request. The
 * environment variable is restored after each case, and a headerless
 * request stand-in must never throw (keyGenerators call this).
 */
import { describe, it, expect, afterEach } from "vitest";
import { clientIpFrom } from "../data-table-api-access.helper.js";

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

describe("clientIpFrom", () => {
  it("with CLIENT_IP_HEADER set, forged CF-Connecting-IP and X-Forwarded-For do not change the result", () => {
    setIpHeaderEnv("x-real-ip");
    const request = {
      headers: {
        "x-real-ip": "203.0.113.7",
        "cf-connecting-ip": "6.6.6.6",
        "x-forwarded-for": "1.2.3.4, 9.9.9.9",
      },
      ip: "10.0.0.1",
    };
    expect(clientIpFrom(request)).toBe("203.0.113.7");
  });

  it("with CLIENT_IP_HEADER unset, forged CF-Connecting-IP and X-Forwarded-For do not change the result", () => {
    setIpHeaderEnv(undefined);
    const request = {
      headers: {
        "cf-connecting-ip": "6.6.6.6",
        "x-forwarded-for": "1.2.3.4, 9.9.9.9",
      },
      ip: "198.51.100.50",
    };
    expect(clientIpFrom(request)).toBe("198.51.100.50");
  });

  it("falls back to request.ip when the configured header is absent", () => {
    setIpHeaderEnv("x-real-ip");
    const request = {
      headers: { "cf-connecting-ip": "6.6.6.6", "x-forwarded-for": "9.9.9.9" },
      ip: "198.51.100.50",
    };
    expect(clientIpFrom(request)).toBe("198.51.100.50");
  });

  it("never throws on a request stand-in without headers", () => {
    setIpHeaderEnv("x-real-ip");
    expect(clientIpFrom({ ip: "198.51.100.50" })).toBe("198.51.100.50");
  });
});
