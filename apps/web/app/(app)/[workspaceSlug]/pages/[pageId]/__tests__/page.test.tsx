/**
 * The page's route keeps the page on the screen when a later read of it fails (spec 079 T084, fourth round).
 *
 * Found on UAT: the API was restarted with a page open; the tab reconnected to the process that was stopping, which
 * makes every query read again, and those reads failed. The route then showed "Page not found" in place of the
 * editor, which took the live document (and the text not sent yet) off the screen. Only the server's own answer
 * that the page is not there for this person takes the page away.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PageDTO } from "@axon/shared-types";
import { ApiError } from "../../../../../../src/lib/api-client";
import { pageDTO } from "../../../../../../src/components/pages/doc/__tests__/editorHarness";

type PageQuery = { data: PageDTO | undefined; isLoading: boolean; error: unknown; isFetchedAfterMount: boolean };
const query: { current: PageQuery } = { current: { data: undefined, isLoading: true, error: null, isFetchedAfterMount: false } };

vi.mock("../../../../../../src/hooks/usePages", () => ({ usePage: () => query.current }));
vi.mock("../../../../../../src/hooks/usePageAnalytics", () => ({ useRecordPageView: () => undefined }));
vi.mock("../../../../../../src/hooks/useWorkspace", () => ({ useWorkspaceBySlug: () => ({ data: undefined }) }));
vi.mock("../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../../../../../src/components/pages/PageHeader", () => ({ PageHeader: ({ page }: { page: PageDTO }) => <h1>{page.title}</h1> }));
vi.mock("../../../../../../src/components/pages/doc/LazyPageDocEditor", () => ({
  LazyPageDocEditor: ({ page }: { page: PageDTO }) => <div data-testid="editor">{page.id}</div>,
}));

import PageDetailPage from "../page";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const PAGE = pageDTO([]);

function show(next: Partial<PageQuery>) {
  query.current = { data: undefined, isLoading: false, error: null, isFetchedAfterMount: true, ...next };
  return render(<PageDetailPage params={routeParams({ workspaceSlug: "acme", pageId: "page-1" })} />);
}

afterEach(cleanup);

describe("the page route and a read that fails", () => {
  it("shows the page", () => {
    show({ data: PAGE });
    expect(screen.getByTestId("editor").textContent).toBe("page-1");
  });

  it("keeps the page and its editor when a later read fails on the network, or the API answers that it is stopping", () => {
    const failures: unknown[] = [new TypeError("Failed to fetch"), new SyntaxError("Unexpected token < in JSON"), new ApiError("UNKNOWN", "Service Unavailable", 503), new ApiError("INTERNAL_ERROR", "Internal server error", 500)];
    for (const error of failures) {
      const view = show({ data: PAGE, error });
      expect(screen.getByTestId("editor").textContent).toBe("page-1");
      expect(screen.queryByText("Page not found")).toBeNull();
      view.unmount();
    }
  });

  it("keeps the page when the sign-in ended (T101)", () => {
    show({ data: PAGE, error: new ApiError("UNAUTHORIZED", "Unauthorized", 401) });
    expect(screen.getByTestId("editor")).toBeTruthy();
  });

  it("says the page is not found when the server says it is not there for this person, or when there is no page to show", () => {
    for (const status of [404, 403]) {
      const view = show({ data: PAGE, error: new ApiError("NOT_FOUND", "Page not found", status) });
      expect(screen.getByText("Page not found")).toBeTruthy();
      expect(screen.queryByTestId("editor")).toBeNull();
      view.unmount();
    }
    show({ data: undefined, error: new TypeError("Failed to fetch") });
    expect(screen.getByText("Page not found")).toBeTruthy();
  });
});
