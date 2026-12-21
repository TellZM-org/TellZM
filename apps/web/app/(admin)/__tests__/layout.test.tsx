/**
 * The administration stands outside the app's <Providers>, so its layout has to bring the query client itself:
 * without it every screen and dialog that reads or writes fails the moment it opens, which `tsc` cannot see.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/users", notFound: () => null }));
vi.mock("@edition/auth", () => ({ useAuth: () => ({ isLoaded: true, getToken: async () => "token" }) }));

import { ArchiveUserDialog } from "../../../src/components/admin/ArchiveUserDialog";
import { UnarchiveUserDialog } from "../../../src/components/admin/UnarchiveUserDialog";
import AdminLayout from "../layout";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the administration", () => {
  for (const Dialog of [ArchiveUserDialog, UnarchiveUserDialog]) {
    it(`opens ${Dialog.name}`, async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })));
      render(
        <AdminLayout>
          <Dialog userId="user-1" userName="Sara Ahmed" onClose={() => {}} />
        </AdminLayout>,
      );
      expect((await screen.findByRole("dialog")).textContent).toContain("Sara Ahmed");
    });
  }
});
