import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TopBar } from "../TopBar";

// The views of a project are in the top bar. They were missing when the address starts with the company, as every
// link of the menu does (found with the guide, 087).

const route = vi.hoisted(() => ({ pathname: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@edition/auth", () => ({
  useSignOut: () => vi.fn(),
  useUser: () => ({ isLoaded: true, isSignedIn: false, user: null }),
}));

vi.mock("../../../hooks/useActiveCompany", () => ({
  useActiveCompany: () => ({ companies: [], active: null, setActive: vi.fn() }),
}));

vi.mock("../../../hooks/useWorkspace", () => ({
  useIsGuest: () => false,
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "ws", name: "Ops", companyId: "c-1" }] }),
}));

vi.mock("../NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("../../process/StartProcessPalette", () => ({ StartProcessPalette: () => null }));
vi.mock("../../theme/ThemeSwitcher", () => ({ ThemeSwitcherItems: () => null }));

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: async () => ({}) } };
});

function renderAt(pathname: string) {
  route.pathname = pathname;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TopBar />
    </QueryClientProvider>,
  );
}


afterEach(cleanup);

it.each([
  ["/ws/projects/p-1/board", "/ws/projects/p-1"],
  ["/acme/ws/projects/p-1/board", "/acme/ws/projects/p-1"],
])("shows the views of a project at %s", (pathname, base) => {
  renderAt(pathname);
  const views = screen.getAllByRole("link").filter((link) => link.getAttribute("href")?.startsWith(`${base}/`));
  expect(views.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Board", `${base}/board`],
    ["List", `${base}/list`],
    ["Table", `${base}/table`],
    ["Timeline", `${base}/timeline`],
    ["Calendar", `${base}/calendar`],
    ["Pages", `${base}/pages`],
  ]);
  expect(views.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent)).toEqual(["Board"]);
});

it.each(["/acme/ws/projects", "/acme/ws/calendar", "/acme/ws/processes/library", "/companies/acme/settings"])("shows no views at %s", (pathname) => {
  renderAt(pathname);
  expect(screen.queryByRole("link", { name: "Timeline" })).toBeNull();
});
