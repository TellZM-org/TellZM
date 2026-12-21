import { describe, expect, it } from "vitest";
import { checkSettings } from "../env-check.js";

const GOOD = {
  DATABASE_URL: "postgresql://app:s3cret@db:5432/app",
  REDIS_URL: "redis://:s3cret@cache:6379",
  APP_URL: "https://tellzm.company.test",
  API_PUBLIC_URL: "https://tellzm.company.test/api",
  ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  AUTH_SECRET: "q".repeat(32),
};
const SETTINGS = Object.keys(GOOD);

const problemsOf = (changes: Record<string, string | undefined>) => checkSettings({ ...GOOD, ...changes }).problems;

describe("checkSettings", () => {
  it("is silent about good settings, also on one's own computer", () => {
    expect(checkSettings(GOOD)).toEqual({ problems: [], notices: [] });
    expect(problemsOf({ APP_URL: "http://localhost:3000", API_PUBLIC_URL: "http://localhost:4000", REDIS_URL: "redis://localhost:6379" })).toEqual([]);
  });

  it("names every missing setting at once, and how to get it", () => {
    for (const env of [{}, Object.fromEntries(SETTINGS.map((name) => [name, "  "]))]) {
      const { problems } = checkSettings(env);
      expect(problems.map((p) => p.setting)).toEqual(SETTINGS);
      for (const { text } of problems) expect(text).toMatch(/^It is not set\. (?:Put|Make) /);
    }
  });

  it.each([
    ["DATABASE_URL", "mysql://app:SECRET@db/app"],
    ["DATABASE_URL", "postgresql://app:SECRET@db:port/app"],
    ["DATABASE_URL", "postgresql://app:change-me@db:5432/app"],
    ["REDIS_URL", "SECRET@cache:6379"],
    ["REDIS_URL", "http://:SECRET@cache:6379"],
    ["APP_URL", "SECRET.company.test"],
    ["APP_URL", "https://company.test/SECRET"],
    ["APP_URL", "https://tellzm.example.com"],
    ["APP_URL", "https://app.your-domain.com"],
    ["API_PUBLIC_URL", "ftp://SECRET.company.test"],
    ["API_PUBLIC_URL", "https://company.test/api?token=SECRET"],
    ["ENCRYPTION_KEY", "SECRET".padEnd(64, "0")],
    ["ENCRYPTION_KEY", ` ${GOOD.ENCRYPTION_KEY}`],
    ["ENCRYPTION_KEY", "abcdef0123"],
    ["AUTH_SECRET", "SECRET"],
    ["AUTH_SECRET", "please-CHANGE-ME-please-CHANGE-ME-please"],
  ])("finds what is wrong with %s=%s and never repeats it", (setting, value) => {
    const problems = problemsOf({ [setting]: value });
    expect(problems.map((p) => p.setting)).toEqual([setting]);
    expect(problems[0]!.text).not.toMatch(/SECRET(?!.*openssl)|CHANGE-ME/);
    expect(problems[0]!.text).not.toContain(value.trim());
  });

  it.each([
    [{ EMAIL_FROM: "" }, ["EMAIL_FROM"]],
    [{ SMTP_PORT: "five" }, ["SMTP_PORT"]],
    [{ SMTP_SECURE: "ssl" }, ["SMTP_SECURE"]],
    [{ SMTP_PORT: "465", SMTP_SECURE: "true" }, []],
  ])("mail over SMTP with %j: %j", (change, settings) => {
    const env = { SMTP_HOST: "mail.internal", EMAIL_FROM: "team@mail.internal", ...change };
    expect(problemsOf(env).map((problem) => problem.setting)).toEqual(settings);
    // Without a mail server nobody reads them.
    expect(problemsOf({ ...env, SMTP_HOST: "" })).toEqual([]);
  });

  it("says once that a setting of the cloud does nothing here, without its value", () => {
    const { problems, notices } = checkSettings({ ...GOOD, STRIPE_SECRET_KEY: "sk_SECRET", CLERK_SECRET_KEY: "sk_SECRET", BILLING_ENFORCEMENT: "" });
    expect(problems).toEqual([]);
    expect(notices).toEqual([
      "CLERK_SECRET_KEY is set but has no effect in this edition.",
      "STRIPE_SECRET_KEY is set but has no effect in this edition.",
    ]);
  });
});
