import { describe, expect, it } from "vitest";
import {
  canChangeAppScope,
  canCreateApp,
  canEditApp,
  canInstallAppTemplate,
  canManageAppPermissions,
  canUseApp,
  canViewApp,
} from "../permissions.js";

const APP_PUBLIC = { createdById: "user_a", editScope: "CREATOR_AND_ADMINS" as const, useScope: "MEMBERS" as const };
const APP_OPEN_EDIT = { createdById: "user_a", editScope: "ANYONE" as const, useScope: "MEMBERS" as const };
const APP_LOCKED_EDIT = { createdById: "user_a", editScope: "CREATOR_ONLY" as const, useScope: "MEMBERS" as const };
const APP_GUEST_FRIENDLY = { createdById: "user_a", editScope: "CREATOR_AND_ADMINS" as const, useScope: "MEMBERS_AND_GUESTS" as const };

describe("canViewApp / canUseApp", () => {
  it("MEMBERS scope: members + admin + owner can view; GUEST cannot", () => {
    expect(canViewApp({ userId: "x", role: "MEMBER" }, APP_PUBLIC)).toBe(true);
    expect(canViewApp({ userId: "x", role: "ADMIN" }, APP_PUBLIC)).toBe(true);
    expect(canViewApp({ userId: "x", role: "OWNER" }, APP_PUBLIC)).toBe(true);
    expect(canViewApp({ userId: "x", role: "GUEST" }, APP_PUBLIC)).toBe(false);
  });

  it("MEMBERS_AND_GUESTS scope: GUESTs can view too", () => {
    expect(canViewApp({ userId: "x", role: "GUEST" }, APP_GUEST_FRIENDLY)).toBe(true);
  });

  it("non-members see nothing", () => {
    expect(canViewApp({ userId: "x", role: null }, APP_PUBLIC)).toBe(false);
  });

  it("DENY_USE override blocks even members", () => {
    expect(canViewApp({ userId: "x", role: "MEMBER" }, APP_PUBLIC, [{ userId: "x", level: "DENY_USE" }])).toBe(false);
  });

  it("USE override grants access even when default would deny (e.g., GUEST on MEMBERS-only app)", () => {
    expect(canViewApp({ userId: "x", role: "GUEST" }, APP_PUBLIC, [{ userId: "x", level: "USE" }])).toBe(true);
  });

  it("EDIT override implies USE access", () => {
    expect(canUseApp({ userId: "x", role: "GUEST" }, APP_PUBLIC, [{ userId: "x", level: "EDIT" }])).toBe(true);
  });
});

describe("canEditApp", () => {
  it("creator always can", () => {
    expect(canEditApp({ userId: "user_a", role: "MEMBER" }, APP_LOCKED_EDIT)).toBe(true);
  });

  it("CREATOR_ONLY: nobody else can — not even ADMIN", () => {
    expect(canEditApp({ userId: "user_b", role: "ADMIN" }, APP_LOCKED_EDIT)).toBe(false);
    expect(canEditApp({ userId: "user_b", role: "OWNER" }, APP_LOCKED_EDIT)).toBe(false);
  });

  it("CREATOR_AND_ADMINS: creator + ADMIN/OWNER yes; MEMBER no", () => {
    expect(canEditApp({ userId: "user_b", role: "ADMIN" }, APP_PUBLIC)).toBe(true);
    expect(canEditApp({ userId: "user_b", role: "OWNER" }, APP_PUBLIC)).toBe(true);
    expect(canEditApp({ userId: "user_b", role: "MEMBER" }, APP_PUBLIC)).toBe(false);
    expect(canEditApp({ userId: "user_b", role: "GUEST" }, APP_PUBLIC)).toBe(false);
  });

  it("ANYONE: every non-GUEST can edit", () => {
    expect(canEditApp({ userId: "user_b", role: "MEMBER" }, APP_OPEN_EDIT)).toBe(true);
    expect(canEditApp({ userId: "user_b", role: "GUEST" }, APP_OPEN_EDIT)).toBe(false);
  });

  it("EDIT override grants access", () => {
    expect(canEditApp({ userId: "user_b", role: "MEMBER" }, APP_LOCKED_EDIT, [{ userId: "user_b", level: "EDIT" }])).toBe(true);
  });

  it("DENY_USE override removes edit access too", () => {
    expect(canEditApp({ userId: "user_a", role: "MEMBER" }, APP_LOCKED_EDIT, [{ userId: "user_a", level: "DENY_USE" }])).toBe(false);
  });
});

describe("canChangeAppScope", () => {
  it("only the creator can flip scope", () => {
    expect(canChangeAppScope({ userId: "user_a", role: "MEMBER" }, { createdById: "user_a" })).toBe(true);
    expect(canChangeAppScope({ userId: "user_b", role: "ADMIN" }, { createdById: "user_a" })).toBe(false);
    expect(canChangeAppScope({ userId: "user_b", role: "OWNER" }, { createdById: "user_a" })).toBe(false);
  });
});

describe("canCreateApp + canInstallAppTemplate", () => {
  it("any non-GUEST can create an app", () => {
    expect(canCreateApp({ userId: "x", role: "MEMBER" })).toBe(true);
    expect(canCreateApp({ userId: "x", role: "ADMIN" })).toBe(true);
    expect(canCreateApp({ userId: "x", role: "OWNER" })).toBe(true);
    expect(canCreateApp({ userId: "x", role: "GUEST" })).toBe(false);
    expect(canCreateApp({ userId: "x", role: null })).toBe(false);
  });

  it("only ADMIN/OWNER can install templates", () => {
    expect(canInstallAppTemplate({ userId: "x", role: "ADMIN" })).toBe(true);
    expect(canInstallAppTemplate({ userId: "x", role: "OWNER" })).toBe(true);
    expect(canInstallAppTemplate({ userId: "x", role: "MEMBER" })).toBe(false);
    expect(canInstallAppTemplate({ userId: "x", role: "GUEST" })).toBe(false);
  });
});

describe("canManageAppPermissions", () => {
  it("creator + workspace ADMIN/OWNER can grant/revoke", () => {
    expect(canManageAppPermissions({ userId: "user_a", role: "MEMBER" }, { createdById: "user_a" })).toBe(true);
    expect(canManageAppPermissions({ userId: "user_b", role: "ADMIN" }, { createdById: "user_a" })).toBe(true);
    expect(canManageAppPermissions({ userId: "user_b", role: "OWNER" }, { createdById: "user_a" })).toBe(true);
    expect(canManageAppPermissions({ userId: "user_b", role: "MEMBER" }, { createdById: "user_a" })).toBe(false);
    expect(canManageAppPermissions({ userId: "user_b", role: "GUEST" }, { createdById: "user_a" })).toBe(false);
  });
});
