// @vitest-environment jsdom
// Review additions (orchestrator, 2026-12-12) for feature 078 T131. Both
// behaviours below were broken in the first version of the page while every
// gate passed: a started export never appeared until the page was reloaded,
// and an export that had failed could not be started again.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ExportJobDTO } from "@axon/shared-types";

const getMock = vi.fn();
vi.mock("../../lib/api-client", async (orig) => {
  const actual = await orig<typeof import("../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: (path: string) => getMock(path) } };
});

import { canStartExport, exportJobStorageKey, useExportJob } from "../useAccount";

function job(status: ExportJobDTO["status"], over: Partial<ExportJobDTO> = {}): ExportJobDTO {
  return {
    id: "job_1",
    scope: "USER",
    targetId: "usr_1",
    status,
    sizeBytes: null,
    error: null,
    createdAt: "2026-12-12T00:00:00.000Z",
    completedAt: null,
    expiresAt: null,
    downloadUrl: null,
    ...over,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  getMock.mockReset();
  window.localStorage.clear();
});

describe("useExportJob", () => {
  it("shows a job the person has just started, without a page reload", async () => {
    getMock.mockResolvedValue(job("QUEUED"));
    const { result } = renderHook(() => useExportJob("USER", "usr_1"), { wrapper });
    expect(result.current.storedJobId).toBeNull();

    act(() => result.current.track("job_1"));

    expect(window.localStorage.getItem(exportJobStorageKey("USER", "usr_1"))).toBe("job_1");
    await waitFor(() => expect(result.current.data?.status).toBe("QUEUED"));
    expect(getMock).toHaveBeenCalledWith("/exports/job_1");
  });

  it("follows the newer job when a second export replaces a failed one", async () => {
    window.localStorage.setItem(exportJobStorageKey("USER", "usr_1"), "job_old");
    getMock.mockImplementation(async (path: string) =>
      path.endsWith("job_old") ? job("FAILED", { id: "job_old", error: "boom" }) : job("RUNNING", { id: "job_new" }),
    );
    const { result } = renderHook(() => useExportJob("USER", "usr_1"), { wrapper });
    await waitFor(() => expect(result.current.data?.status).toBe("FAILED"));

    act(() => result.current.track("job_new"));

    await waitFor(() => expect(result.current.data?.id).toBe("job_new"));
    expect(window.localStorage.getItem(exportJobStorageKey("USER", "usr_1"))).toBe("job_new");
  });
});

describe("canStartExport", () => {
  it("allows a first export", () => {
    expect(canStartExport(null, undefined)).toBe(true);
  });
  it("waits while a stored job has not loaded yet", () => {
    expect(canStartExport("job_1", undefined)).toBe(false);
  });
  it("refuses while an export is queued or running", () => {
    expect(canStartExport("job_1", job("QUEUED"))).toBe(false);
    expect(canStartExport("job_1", job("RUNNING"))).toBe(false);
  });
  it("allows starting again after a failed or expired export", () => {
    expect(canStartExport("job_1", job("FAILED"))).toBe(true);
    expect(canStartExport("job_1", job("EXPIRED"))).toBe(true);
  });
  it("allows a fresh export when an older archive is ready", () => {
    expect(canStartExport("job_1", job("DONE", { downloadUrl: "/exports/job_1/download" }))).toBe(true);
  });
});
