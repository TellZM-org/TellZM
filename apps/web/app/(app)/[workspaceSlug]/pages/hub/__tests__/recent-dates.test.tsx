// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const ANSWERS: Record<string, unknown> = {
  "/users/me/page-pins": [{ id: "pin1", pageId: "p1", pageTitle: "Pinned", pageIcon: "📌", createdAt: "2026-03-01T12:00:00.000Z" }],
  "/users/me/recently-visited": [{ pageId: "p2", title: "Visited", icon: null, lastVisited: "2026-04-01T12:00:00.000Z" }],
  "/users/me/pages-awaiting-review": [{ wikiPageId: "w1", pageId: "p3", pageTitle: "To review", lastReviewedAt: null }],
};
vi.mock("../../../../../../src/lib/api-client", () => ({ api: { get: async (path: string) => ANSWERS[path] ?? [] } }));
vi.mock("../../../../../../src/hooks/useWorkspace", () => ({ useWorkspaceBySlug: () => ({ data: { id: "ws-1" } }) }));
vi.mock("../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));

import PagesHubPage from "../page";
import { routeParams } from "../../../../../../src/__tests__/route-params";

afterEach(cleanup);

it("every list opens the page itself and shows its name, and a date only where there is one", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PagesHubPage params={routeParams({ workspaceSlug: "acme" })} />
    </QueryClientProvider>,
  );
  const link = (name: RegExp) => screen.findByRole("link", { name });
  expect(await link(/Pinned/)).toHaveAttribute("href", "/acme/pages/p1");
  expect(await link(/To review/)).toHaveAttribute("href", "/acme/pages/p3");
  const visited = await link(/Visited/);
  expect(visited).toHaveAttribute("href", "/acme/pages/p2");
  expect(visited).toHaveTextContent(new Date("2026-04-01T12:00:00.000Z").toLocaleDateString());
  expect(document.body).not.toHaveTextContent("Invalid Date");
});
