import { describe, expect, it } from "vitest";
import {
  canChangeScope,
  canCreateSubCalendar,
  canEditSubCalendar,
  canViewSubCalendar,
} from "../permissions.js";

describe("canViewSubCalendar", () => {
  it("PERSONAL: creator can see, others cannot — even ADMIN", () => {
    const sc = { scope: "PERSONAL" as const, createdById: "user_a" };
    expect(canViewSubCalendar({ userId: "user_a", role: "MEMBER" }, sc)).toBe(true);
    expect(canViewSubCalendar({ userId: "user_b", role: "MEMBER" }, sc)).toBe(false);
    expect(canViewSubCalendar({ userId: "user_b", role: "ADMIN" }, sc)).toBe(false);
    expect(canViewSubCalendar({ userId: "user_b", role: "OWNER" }, sc)).toBe(false);
  });

  it("WORKSPACE: every workspace member sees it (including GUEST)", () => {
    const sc = { scope: "WORKSPACE" as const, createdById: "user_a" };
    expect(canViewSubCalendar({ userId: "user_a", role: "MEMBER" }, sc)).toBe(true);
    expect(canViewSubCalendar({ userId: "user_b", role: "GUEST" }, sc)).toBe(true);
    expect(canViewSubCalendar({ userId: "user_b", role: "OWNER" }, sc)).toBe(true);
  });

  it("non-members see nothing", () => {
    const sc = { scope: "WORKSPACE" as const, createdById: "user_a" };
    expect(canViewSubCalendar({ userId: "stranger", role: null }, sc)).toBe(false);
  });
});

describe("canEditSubCalendar", () => {
  it("PERSONAL: only creator can edit", () => {
    const sc = { scope: "PERSONAL" as const, createdById: "user_a" };
    expect(canEditSubCalendar({ userId: "user_a", role: "MEMBER" }, sc)).toBe(true);
    expect(canEditSubCalendar({ userId: "user_b", role: "MEMBER" }, sc)).toBe(false);
    expect(canEditSubCalendar({ userId: "user_b", role: "ADMIN" }, sc)).toBe(false);
    expect(canEditSubCalendar({ userId: "user_b", role: "OWNER" }, sc)).toBe(false);
  });

  it("WORKSPACE: creator + ADMIN + OWNER can edit; MEMBER + GUEST cannot", () => {
    const sc = { scope: "WORKSPACE" as const, createdById: "user_a" };
    expect(canEditSubCalendar({ userId: "user_a", role: "MEMBER" }, sc)).toBe(true);
    expect(canEditSubCalendar({ userId: "user_b", role: "ADMIN" }, sc)).toBe(true);
    expect(canEditSubCalendar({ userId: "user_b", role: "OWNER" }, sc)).toBe(true);
    expect(canEditSubCalendar({ userId: "user_b", role: "MEMBER" }, sc)).toBe(false);
    expect(canEditSubCalendar({ userId: "user_b", role: "GUEST" }, sc)).toBe(false);
  });

  it("GUESTs cannot edit anything regardless of role on PERSONAL", () => {
    const sc = { scope: "PERSONAL" as const, createdById: "user_a" };
    expect(canEditSubCalendar({ userId: "user_a", role: "GUEST" }, sc)).toBe(false);
  });
});

describe("canChangeScope", () => {
  it("only the creator can flip scope, admins cannot", () => {
    const sc = { createdById: "user_a" };
    expect(canChangeScope({ userId: "user_a", role: "MEMBER" }, sc)).toBe(true);
    expect(canChangeScope({ userId: "user_b", role: "ADMIN" }, sc)).toBe(false);
    expect(canChangeScope({ userId: "user_b", role: "OWNER" }, sc)).toBe(false);
  });
});

describe("canCreateSubCalendar", () => {
  it("MEMBER, ADMIN, OWNER can create; GUEST cannot", () => {
    expect(canCreateSubCalendar({ userId: "u", role: "MEMBER" }, "WORKSPACE")).toBe(true);
    expect(canCreateSubCalendar({ userId: "u", role: "ADMIN" }, "WORKSPACE")).toBe(true);
    expect(canCreateSubCalendar({ userId: "u", role: "OWNER" }, "PERSONAL")).toBe(true);
    expect(canCreateSubCalendar({ userId: "u", role: "GUEST" }, "WORKSPACE")).toBe(false);
    expect(canCreateSubCalendar({ userId: "u", role: "GUEST" }, "PERSONAL")).toBe(false);
    expect(canCreateSubCalendar({ userId: "u", role: null }, "WORKSPACE")).toBe(false);
  });
});
