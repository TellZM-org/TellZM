import { describe, it, expect } from "vitest";
import { decide, hasSecondFactor } from "../policy-check.service.js";
import type { EffectivePolicy } from "../policy-resolve.service.js";

const NO_2FA = { fva: [2426, -1] as [number, number], sid: "sess_1" };
const WITH_2FA = { fva: [100, 50] as [number, number], sid: "sess_1" };
const NO_CLAIMS = { fva: null, sid: null };

const policy = (sso: EffectivePolicy["ssoMode"], mfa: EffectivePolicy["mfaMode"]): EffectivePolicy =>
  ({ companyId: "co_1", ssoMode: sso, mfaMode: mfa });

describe("hasSecondFactor", () => {
  it("is false when fva's second element is -1", () => {
    expect(hasSecondFactor(NO_2FA)).toBe(false);
  });
  it("is true when a second factor has been verified", () => {
    expect(hasSecondFactor(WITH_2FA)).toBe(true);
  });
  it("is false when the claim is missing — absence is not compliance", () => {
    expect(hasSecondFactor(NO_CLAIMS)).toBe(false);
  });
});

describe("decide", () => {
  it("allows when both controls are off, however non-compliant the session", () => {
    expect(decide(policy("off", "off"), NO_2FA, false).action).toBe("allow");
  });

  it("allows a compliant session under enforce", () => {
    expect(decide(policy("enforce", "enforce"), WITH_2FA, true).action).toBe("allow");
  });

  it("warns without blocking when mfa is in warn", () => {
    const o = decide(policy("off", "warn"), NO_2FA, true);
    expect(o.action).toBe("warn");
    expect(o.control).toBe("mfa");
  });

  it("blocks a missing second factor under enforce", () => {
    const o = decide(policy("off", "enforce"), NO_2FA, true);
    expect(o.action).toBe("block");
    expect(o.control).toBe("mfa");
  });

  it("blocks a non-SSO session under sso enforce", () => {
    const o = decide(policy("enforce", "off"), WITH_2FA, false);
    expect(o.action).toBe("block");
    expect(o.control).toBe("sso");
  });

  it("reports sso first when both controls fail, so the user fixes the gating one", () => {
    const o = decide(policy("enforce", "enforce"), NO_2FA, false);
    expect(o.control).toBe("sso");
  });

  it("blocks on an unknown SSO session under enforce — fails closed", () => {
    // Redis unavailable. Under enforce we must not assume compliance.
    const o = decide(policy("enforce", "off"), WITH_2FA, "unknown");
    expect(o.action).toBe("block");
  });

  it("allows on an unknown SSO session under warn — fails open", () => {
    const o = decide(policy("warn", "off"), WITH_2FA, "unknown");
    expect(o.action).toBe("allow");
  });

  it("escalates block over warn when one control warns and the other enforces", () => {
    const o = decide(policy("enforce", "warn"), NO_2FA, false);
    expect(o.action).toBe("block");
  });

  it("escalates block over warn when the blocking control is pushed second", () => {
    // sso warns, mfa blocks — the block is second in `outcomes`, so this fails
    // if precedence ever degrades to "first outcome wins".
    const o = decide(policy("warn", "enforce"), NO_2FA, false);
    expect(o.action).toBe("block");
    expect(o.control).toBe("mfa");
  });
});
