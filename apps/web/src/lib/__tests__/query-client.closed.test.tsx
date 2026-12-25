// @vitest-environment jsdom
/** Spec 086 T073: what closes while it is on the screen goes away, also where a screen reads only the data. */
import { Suspense } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeParams } from "../../__tests__/route-params";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const nav = vi.hoisted(() => ({ params: {} as Record<string, string>, path: "/" }));
vi.mock("next/navigation", () => ({
  useParams: () => nav.params,
  usePathname: () => nav.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("../socket", () => ({ useSocketEvent: vi.fn(), useSocketReconnect: vi.fn(), getSocket: () => null }));
vi.mock("../api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api-client")>()), api }));
vi.mock("@edition/auth", () => ({ useSignOut: () => vi.fn(), useUser: () => ({ user: null, isLoaded: true }), useAuth: () => ({ isSignedIn: true }) }));
vi.mock("../../components/layout/NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("../../components/process/StartProcessPalette", () => ({ StartProcessPalette: () => null }));
vi.mock("../../components/whiteboard/WhiteboardEditor", () => ({ WhiteboardEditor: () => <p>Secret board</p>, default: () => <p>Secret board</p> }));

import WhiteboardPage from "../../../app/(app)/[workspaceSlug]/whiteboards/[whiteboardId]/page";
import ProcessPage from "../../../app/(app)/[workspaceSlug]/processes/[processId]/page";
import ProcessDashboardPage from "../../../app/(app)/[workspaceSlug]/processes/[processId]/dashboard/page";
import { TopBar } from "../../components/layout/TopBar";
import { VersionHistoryPanel } from "../../components/versions/VersionHistoryPanel";
import { useVersionsStore } from "../../stores/versions.store";
import { ApiError } from "../api-client";
import { createQueryClient } from "../query-client";

const gone = () => new ApiError("NOT_FOUND", "Not found", 404);
let isClosed: boolean;
let client: QueryClient;

beforeEach(() => {
  isClosed = false;
  client = createQueryClient();
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue([]));
});
afterEach(cleanup);

/** `path` answers with `open` until the thing closes. Everything else is an empty list. */
function answer(answers: Record<string, unknown>) {
  api.get.mockImplementation(async (path: string) => {
    if (!(path in answers)) return [];
    if (isClosed) throw gone();
    return answers[path];
  });
}

async function show(ui: React.ReactNode) {
  await act(async () => {
    render(<QueryClientProvider client={client}><Suspense>{ui}</Suspense></QueryClientProvider>);
  });
}

async function close() {
  isClosed = true;
  await act(async () => { await client.invalidateQueries(); });
}

describe("the data of a query", () => {
  const key = ["thing"];
  const load = (error: unknown) => client.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(error), staleTime: 0, retry: false }).catch(() => {});

  it.each([
    ["not there", gone(), undefined],
    ["refused", new ApiError("FORBIDDEN", "No", 403), undefined],
    ["the sign-in rule of a company", new ApiError("AUTH_POLICY_VIOLATION", "Two steps", 403), "old"],
    ["a proxy that finds no API", new ApiError("UNKNOWN", "Request failed (404)", 404), "old"],
    ["a broken server", new ApiError("INTERNAL", "Broken", 500), "old"],
    ["no answer", new TypeError("Failed to fetch"), "old"],
  ])("%s", async (_name, error, left) => {
    client.setQueryData(key, "old");
    await load(error);
    expect(client.getQueryData(key)).toBe(left);
    expect(client.getQueryState(key)?.error).toBe(error);
  });

  it("a refused change leaves the data, and what a change writes ahead of the server stays", async () => {
    client.setQueryData(key, "old");
    const change = client.getMutationCache().build(client, {
      mutationFn: () => Promise.reject(gone()),
      onMutate: () => void client.setQueryData(key, "ahead"),
    });
    await change.execute(undefined).catch(() => {});
    expect(client.getQueryData(key)).toBe("ahead");
  });

  it("comes back when the thing opens again", async () => {
    client.setQueryData(key, "old");
    await load(gone());
    await client.fetchQuery({ queryKey: key, queryFn: () => "new" });
    expect(client.getQueryState(key)).toMatchObject({ data: "new", status: "success", error: null });
  });
});

describe("screens that were open when the project closed", () => {
  it("the history of a page and the preview of a version", async () => {
    const version = { id: "s1", sequence: 7, label: "Secret label", isPinned: false, createdAt: new Date().toISOString(), createdBy: null, author: null, payload: {} };
    api.get.mockImplementation(async (path: string) => {
      if (isClosed) throw gone();
      return path.endsWith("/versions") ? { items: [version], nextCursor: null } : { ...version, entityType: "PAGE" };
    });
    useVersionsStore.setState({ openFor: { entityType: "PAGE", entityId: "p1" }, selectedSnapshotId: "s1" });
    await show(<VersionHistoryPanel />);
    expect(await screen.findByText("Version v7 preview")).toBeTruthy();
    expect(await screen.findByText("Secret label")).toBeTruthy();
    await close();
    await waitFor(() => expect(document.body.textContent).not.toMatch(/Secret|v7/));
    expect(screen.getByText(/This history is not available/)).toBeTruthy();
    expect(screen.queryByText("Save checkpoint…")?.closest(".hidden")).toBeTruthy();
    useVersionsStore.setState({ openFor: null, selectedSnapshotId: null });
  });

  it.each([["the page of a process", ProcessPage], ["its dashboard", ProcessDashboardPage]])("%s", async (_name, Page) => {
    nav.params = { workspaceSlug: "main", processId: "x1" };
    const person = { id: "u", name: "Secret owner", email: "owner@example.test", avatarUrl: null };
    answer({
      "/process-templates/x1": {
        id: "x1", projectId: "p1", project: { id: "p1", name: "Secret process", slug: "s", workspaceId: "w", _count: { tasks: 0 } },
        archivedAt: null, slaHours: 24, triggerType: "MANUAL", ownerTeam: { id: "t", name: "Secret team", color: null }, responsibleUser: person,
      },
      "/process-templates/x1/dashboard?days=30": {
        template: { id: "x1", slaHours: 24 }, trend: [], topFailureCategories: [], flaggedChecklistItems: [],
        current: { queueDepth: 0, overdueCount: 0, errorRate: 0, reworkRate: 0, slaCompliancePct: 100, avgCycleTimeSec: 0, healthPct: 100 },
      },
    });
    await show(<Page />);
    expect((await screen.findAllByText("Secret process")).length).toBeGreaterThan(0);
    await close();
    expect(await screen.findByText("Process not found.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Secret");
  });

  it("the name in the header", async () => {
    nav.params = { workspaceSlug: "main", projectId: "p1" };
    nav.path = "/main/projects/p1/board";
    answer({ "/projects/p1": { id: "p1", name: "Secret project" } });
    await show(<TopBar />);
    expect(await screen.findByText("Secret project")).toBeTruthy();
    await close();
    await waitFor(() => expect(screen.queryByText("Secret project")).toBeNull());
  });

  it("a board opened by its own address", async () => {
    nav.params = { workspaceSlug: "main", whiteboardId: "b1" };
    answer({ "/whiteboards/b1": { id: "b1", title: "Secret board", kind: "whiteboard", scene: {}, workspaceId: "w" } });
    await show(<WhiteboardPage params={routeParams({ workspaceSlug: "main", whiteboardId: "b1" })} />);
    expect((await screen.findAllByText("Secret board")).length).toBeGreaterThan(0);
    await close();
    expect(await screen.findByText(/Whiteboard not found/)).toBeTruthy();
    expect(screen.queryByText("Secret board")).toBeNull();
  });
});
