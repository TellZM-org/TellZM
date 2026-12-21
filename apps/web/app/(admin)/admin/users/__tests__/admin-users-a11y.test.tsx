// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("../../../../../src/lib/api-client", () => ({
  api: {
    get: vi.fn(async () => ({
      users: [
        {
          id: "u1",
          email: "builder@example.test",
          name: "Ben Builder",
          isSystemAdmin: false,
          deletedAt: null,
          createdAt: "2026-01-01",
          _count: { memberships: 1, createdTasks: 0 },
        },
      ],
      meta: { total: 1, limit: 50, offset: 0 },
    })),
    patch: vi.fn(),
  },
}));

import AdminUsersPage from "../page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminUsersPage names", () => {
  it("names the search field and each row action after the person", async () => {
    render(<AdminUsersPage />);
    expect(await screen.findByLabelText("Search users by name or email")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive Ben Builder" }).textContent).toContain("Archive");
    expect(screen.getByRole("button", { name: "User: Ben Builder" }).textContent).toContain("User");
  });
});