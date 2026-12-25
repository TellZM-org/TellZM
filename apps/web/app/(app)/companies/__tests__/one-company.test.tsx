// @vitest-environment jsdom
/** Spec 081 T066: what is shown where one company is the rule, and that nothing changes where it is not. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Product } from "../../../../src/edition-types/product";

const { edition, replace, companies } = vi.hoisted(() => ({
  edition: { product: {} as Product },
  replace: vi.fn(),
  companies: [] as Array<{ id: string; name: string; slug: string; plan: string; workspaceCount: number; memberCount: number }>,
}));
const router = { replace, push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/acme" }));
vi.mock("@edition/product", () => edition);
vi.mock("@edition/shell", async () => import("../../../../src/edition/shell"));
vi.mock("@edition/client-events", async () => import("../../../../src/edition/client-events"));
vi.mock("@edition/runtime-site", async () => import("../../../../src/edition/runtime-site"));
vi.mock("@edition/auth", () => ({
  useSignOut: () => vi.fn(),
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: null }),
}));
vi.mock("../../../../src/hooks/useCompanies", () => ({
  useMyCompanies: () => ({ data: companies, isLoading: false }),
  useCreateCompany: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
}));
vi.mock("../../../../src/hooks/useActiveCompany", () => ({
  useActiveCompany: () => ({ companies, active: companies[0] ?? null, setActive: vi.fn() }),
}));
vi.mock("../../../../src/hooks/useWorkspace", () => ({ useIsGuest: () => false, useWorkspaces: () => ({ data: [] }) }));
vi.mock("../../../../src/components/layout/NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("../../../../src/components/process/StartProcessPalette", () => ({ StartProcessPalette: () => null }));
vi.mock("../../../../src/components/theme/ThemeSwitcher", () => ({ ThemeSwitcherItems: () => null }));
vi.mock("../../../../src/components/assignments/AssignedToPicker", () => ({ AssignedToPicker: () => null }));

import { AssignedToCard } from "../../../../src/components/assignments/AssignedToCard";
import { TopBar } from "../../../../src/components/layout/TopBar";
import CompaniesIndexPage from "../page";

// Not a plain import: in a package without the cloud this is the very module that is mocked.
const { product: one } = await vi.importActual<typeof import("../../../../src/edition/product")>("../../../../src/edition/product");
const several: Product = { severalCompanies: true, plans: true, offersSource: false };
const acme = { id: "1", name: "Acme", slug: "acme", plan: "FREE", workspaceCount: 1, memberCount: 1 };
const other = { ...acme, id: "2", name: "Other", slug: "other" };

beforeEach(() => {
  replace.mockReset();
  companies.splice(0, companies.length, acme);
});
afterEach(cleanup);

function openAccountMenu() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TopBar />
    </QueryClientProvider>,
  );
  const trigger = screen.getAllByRole("button").find((button) => button.getAttribute("aria-haspopup") === "menu");
  if (!trigger) throw new Error("no account menu");
  fireEvent.keyDown(trigger, { key: "Enter" });
}

describe("one company", () => {
  beforeEach(() => {
    edition.product = one;
  });

  it("the list of companies leads to the settings of the only one", async () => {
    render(<CompaniesIndexPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/companies/acme/settings/general"));
    expect(screen.queryByText("New Company")).toBeNull();
  });

  it("somebody who still belongs to two (an add-on that ended) can choose, but sees no plan and cannot create", () => {
    companies.push(other);
    render(<CompaniesIndexPage />);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.queryByText(/FREE/)).toBeNull();
    expect(screen.queryByText("New Company")).toBeNull();
  });

  it("the account menu has no companies in it, and tells about the program", () => {
    openAccountMenu();
    expect(screen.queryByText("Manage Companies…")).toBeNull();
    fireEvent.click(screen.getByText("About TellZM"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("nothing is shared with another company", () => {
    expect(render(<AssignedToCard workspaceCompanyId="1" value={null} onSave={async () => undefined} />).container.innerHTML).toBe("");
  });
});

describe("several companies", () => {
  beforeEach(() => {
    edition.product = several;
  });

  it("the list stays, with plans and the button to create one", () => {
    render(<CompaniesIndexPage />);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("acme · FREE")).toBeTruthy();
    expect(screen.getByText("New Company")).toBeTruthy();
  });

  it("the account menu switches between them and has no About", () => {
    openAccountMenu();
    expect(screen.getByText("Manage Companies…")).toBeTruthy();
    expect(screen.queryByText("About TellZM")).toBeNull();
  });

  it("work can be shared with another company", () => {
    expect(render(<AssignedToCard workspaceCompanyId="1" value={null} onSave={async () => undefined} />).container.innerHTML).not.toBe("");
  });
});
