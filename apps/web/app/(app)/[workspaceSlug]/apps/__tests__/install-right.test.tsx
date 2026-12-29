// @vitest-environment jsdom
/** Spec 088: only an owner or an admin installs an app from a template, so others are not sent into a refusal. */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { routeParams } from "../../../../../src/__tests__/route-params";
import AppsPage from "../page";

afterEach(cleanup);

it.each([["MEMBER", true], ["ADMIN", false], ["OWNER", false]])("for the type %s it is off: %s", async (role, isOff) => {
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/members") return [{ userId: "me", role }];
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: {}, teamRoles: [], personalRole: null, hasOpenProjects: true };
    return [];
  });
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><AppsPage params={routeParams({ workspaceSlug: "ws" })} /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["members", "w1"])).toBeTruthy());
  const install = () => screen.getByRole<HTMLButtonElement>("button", { name: "Install from template" });
  await waitFor(() => expect(install().disabled).toBe(isOff));
  if (isOff) expect(screen.getByText("Only an owner or an admin can install an app from a template.")).toBeTruthy();
});
