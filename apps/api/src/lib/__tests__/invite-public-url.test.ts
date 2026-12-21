import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { exposeInviteUrlForEdition, buildInvitePageUrl } from "../invite-public-url.js";
import { communityAuth } from "../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";

describe("invite-public-url", () => {
  beforeEach(() => {
    vi.stubEnv("APP_URL", "https://app.example.test");
    resetEditionForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEditionForTests();
  });

  it("returns undefined when localAccounts is false (cloud)", () => {
    setEditionPorts({ auth: { ...communityAuth, localAccounts: false } }, "cloud");
    expect(exposeInviteUrlForEdition("tok")).toBeUndefined();
  });

  it("returns the invite page URL when localAccounts is true (community)", () => {
    setEditionPorts({ auth: communityAuth }, "community");
    expect(exposeInviteUrlForEdition("tok")).toBe(buildInvitePageUrl("tok"));
  });
});
