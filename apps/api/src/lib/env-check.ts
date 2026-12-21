/**
 * The settings check at the start of a self-hosted installation (spec 081 T073): every problem at
 * once, in words, before anything connects. No text may contain a value or a part of one.
 */
import { AUTH_SECRET_MIN_LENGTH } from "../services/auth/signed-token.js";
import { isEncryptionKey } from "./crypto.js";
import { parseAddress } from "./public-urls.js";

export type SettingProblem = { setting: string; text: string };
export type SettingsCheck = { problems: SettingProblem[]; notices: string[] };

/** Texts that stand in examples. A value that contains one was never replaced. */
export const EXAMPLE_MARKS = ["change-me", "changeme", "replace-me", "your-domain"] as const;
/** Reserved for examples (RFC 2606): nobody can own an address there. */
const EXAMPLE_HOST = /(?:^|\.)example(?:\.(?:com|net|org))?$/i;

const MAKE_ONE = "Make one with: openssl rand -hex 32";

/** What is wrong with a value that is there, or null. */
type Rule = { missing: string; check: (value: string) => string | null };

function address(name: string, allowPath: boolean): Rule["check"] {
  return (value) => {
    let parsed: string;
    try {
      parsed = parseAddress(value, name, allowPath);
    } catch (err) {
      return `${err instanceof Error ? err.message : `${name} is not an address`}.`;
    }
    return EXAMPLE_HOST.test(new URL(parsed).hostname) ? "It is still an example. Put the address of this server." : null;
  };
}

function connection(what: string, protocols: string[]): Rule["check"] {
  return (value) => {
    const ok = URL.canParse(value) && protocols.includes(new URL(value).protocol);
    return ok ? null : `It must be the address of ${what} and start with ${protocols[0]}//. Special characters in the password must be percent-encoded.`;
  };
}

const REQUIRED: Record<string, Rule> = {
  DATABASE_URL: {
    missing: "Put the address of the PostgreSQL database: postgresql://user:password@host:5432/name",
    check: connection("a PostgreSQL database", ["postgresql:", "postgres:"]),
  },
  REDIS_URL: {
    missing: "Put the address of Redis: redis://:password@host:6379",
    check: connection("a Redis server", ["redis:", "rediss:"]),
  },
  APP_URL: {
    missing: "Put the address that people open in the browser, such as https://tellzm.your-domain.com",
    check: address("APP_URL", false),
  },
  API_PUBLIC_URL: {
    missing: "Put the address of the API as seen from outside, such as https://tellzm.your-domain.com/api",
    check: address("API_PUBLIC_URL", true),
  },
  ENCRYPTION_KEY: {
    missing: MAKE_ONE,
    check: (value) => (isEncryptionKey(value) ? null : `It must be exactly 64 characters, 0-9 and a-f. ${MAKE_ONE}`),
  },
  AUTH_SECRET: {
    missing: MAKE_ONE,
    check: (value) =>
      value.length < AUTH_SECRET_MIN_LENGTH ? `It must have at least ${AUTH_SECRET_MIN_LENGTH} characters. ${MAKE_ONE}` : null,
  },
};

/** Settings of the TellZM cloud. Someone who copied them from a guide should know that they do nothing. */
const CLOUD_ONLY = /^(?:CLERK|NEXT_PUBLIC_CLERK|STRIPE|BILLING|DEMO)_|^ACCOUNT_CLOSURE_KEEP_IDENTITY$/;

function problemWith(value: string | undefined, rule: Rule): string | null {
  if (!value?.trim()) return `It is not set. ${rule.missing}`;
  const lower = value.toLowerCase();
  if (EXAMPLE_MARKS.some((mark) => lower.includes(mark))) return `It still has the value of an example. ${rule.missing}`;
  return rule.check(value);
}

function smtpProblems(env: NodeJS.ProcessEnv): SettingProblem[] {
  if (!env["SMTP_HOST"]?.trim()) return [];
  const port = env["SMTP_PORT"]?.trim();
  const secure = env["SMTP_SECURE"]?.trim().toLowerCase();
  const problems: SettingProblem[] = [];
  if (!env["EMAIL_FROM"]?.trim()) {
    problems.push({ setting: "EMAIL_FROM", text: "SMTP_HOST is set, so the sender address is needed too." });
  }
  if (port && !(Number(port) > 0 && Number(port) < 65536)) {
    problems.push({ setting: "SMTP_PORT", text: "It must be a number, for example 587." });
  }
  if (secure && !["true", "false", "none"].includes(secure)) {
    problems.push({
      setting: "SMTP_SECURE",
      text: "It must be true (TLS from the start, port 465), false (STARTTLS) or none (no encryption).",
    });
  }
  return problems;
}

export function checkSettings(env: NodeJS.ProcessEnv): SettingsCheck {
  const problems: SettingProblem[] = [];
  for (const [setting, rule] of Object.entries(REQUIRED)) {
    const text = problemWith(env[setting], rule);
    if (text) problems.push({ setting, text });
  }
  problems.push(...smtpProblems(env));
  const notices = Object.keys(env)
    .filter((name) => CLOUD_ONLY.test(name) && env[name]?.trim())
    .sort()
    .map((name) => `${name} is set but has no effect in this edition.`);
  return { problems, notices };
}
