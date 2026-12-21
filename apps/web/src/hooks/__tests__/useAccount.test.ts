import { describe, it, expect } from "vitest";
import {
  exportJobStorageKey,
  readStoredExportJobId,
  storeExportJobId,
  clearStoredExportJobId,
  exportStatusView,
  pollIntervalMs,
  shouldStopPolling,
  formatExportBytes,
  soleOwnerCompanies,
  exportErrorMessage,
} from "../useAccount";
import { ApiError } from "../../lib/api-client";
import type { ExportJobDTO } from "@axon/shared-types";

describe("exportJobStorageKey", () => {
  it("scopes the key to the export scope and target id", () => {
    expect(exportJobStorageKey("USER", "u1")).toBe("axon.export.job.USER.u1");
    expect(exportJobStorageKey("WORKSPACE", "w1")).toBe("axon.export.job.WORKSPACE.w1");
  });

  it("gives different targets different keys", () => {
    expect(exportJobStorageKey("WORKSPACE", "w1")).not.toBe(
      exportJobStorageKey("WORKSPACE", "w2"),
    );
  });

  it("stores, reads and clears the job id under that key", () => {
    storeExportJobId("WORKSPACE", "w1", "job-1");
    expect(readStoredExportJobId("WORKSPACE", "w1")).toBe("job-1");
    expect(localStorage.getItem("axon.export.job.WORKSPACE.w1")).toBe("job-1");
    clearStoredExportJobId("WORKSPACE", "w1");
    expect(readStoredExportJobId("WORKSPACE", "w1")).toBeNull();
  });

  it("treats an unreadable or missing key as no job", () => {
    localStorage.setItem("axon.export.job.USER.u9", "");
    expect(readStoredExportJobId("USER", "u9")).toBeNull();
    expect(readStoredExportJobId("USER", "never-stored")).toBeNull();
  });
});

function job(status: ExportJobDTO["status"], extra?: Partial<ExportJobDTO>): ExportJobDTO {
  return {
    id: "j1",
    scope: "USER",
    targetId: "u1",
    status,
    sizeBytes: null,
    error: null,
    createdAt: "2026-12-12T00:00:00.000Z",
    completedAt: null,
    expiresAt: null,
    downloadUrl: null,
    ...extra,
  };
}

describe("exportStatusView", () => {
  it("shows the queued and running states as in-progress", () => {
    expect(exportStatusView(job("QUEUED"))!.inProgress).toBe(true);
    expect(exportStatusView(job("RUNNING"))!.inProgress).toBe(true);
    expect(exportStatusView(job("QUEUED"))!.tone).toBe("info");
    expect(exportStatusView(job("RUNNING"))!.tone).toBe("info");
  });

  it("shows DONE with a size and an available download", () => {
    const v = exportStatusView(job("DONE", { sizeBytes: 2048, downloadUrl: "/exports/j1/download" }))!;
    expect(v.inProgress).toBe(false);
    expect(v.tone).toBe("success");
    expect(v.downloadable).toBe(true);
    expect(v.message).toContain("2 KB");
  });

  it("shows FAILED with the job's error text", () => {
    const v = exportStatusView(job("FAILED", { error: "archive write failed" }))!;
    expect(v.tone).toBe("error");
    expect(v.message).toContain("archive write failed");
  });

  it("shows EXPIRED without a download", () => {
    const v = exportStatusView(job("EXPIRED"))!;
    expect(v.tone).toBe("error");
    expect(v.downloadable).toBe(false);
  });

  it("has nothing to show without a job", () => {
    expect(exportStatusView(null)).toBeNull();
    expect(exportStatusView(undefined)).toBeNull();
  });
});

describe("pollIntervalMs", () => {
  it("polls while the job is queued or running", () => {
    expect(pollIntervalMs("QUEUED")).toBeGreaterThan(0);
    expect(pollIntervalMs("RUNNING")).toBeGreaterThan(0);
  });

  it("stops once the job reaches a final state", () => {
    expect(pollIntervalMs("DONE")).toBe(false);
    expect(pollIntervalMs("FAILED")).toBe(false);
    expect(pollIntervalMs("EXPIRED")).toBe(false);
    expect(pollIntervalMs(undefined)).toBe(false);
  });

  it("agrees with shouldStopPolling", () => {
    expect(shouldStopPolling("RUNNING")).toBe(false);
    expect(shouldStopPolling("DONE")).toBe(true);
  });
});

describe("formatExportBytes", () => {
  it("formats bytes, KB and MB", () => {
    expect(formatExportBytes(0)).toBe("0 B");
    expect(formatExportBytes(512)).toBe("512 B");
    expect(formatExportBytes(2048)).toBe("2 KB");
    expect(formatExportBytes(5 * 1024 * 1024)).toBe("5 MB");
  });

  it("has nothing to show before the archive exists", () => {
    expect(formatExportBytes(null)).toBeNull();
  });
});

describe("soleOwnerCompanies", () => {
  it("reads the company list out of SOLE_OWNER details", () => {
    const err = new ApiError("SOLE_OWNER", "blocked", 409, {
      companies: [{ companyId: "c1", name: "Acme" }],
    });
    expect(soleOwnerCompanies(err)).toEqual([{ companyId: "c1", name: "Acme" }]);
  });

  it("returns nothing when details carry no company list", () => {
    expect(soleOwnerCompanies(new ApiError("SOLE_OWNER", "blocked", 409, undefined))).toEqual([]);
    expect(soleOwnerCompanies(new ApiError("SOLE_OWNER", "blocked", 409, { companies: "no" }))).toEqual([]);
    expect(soleOwnerCompanies(new ApiError("VALIDATION", "nope", 400, { companies: [{ companyId: 1 }] }))).toEqual([]);
  });
});

describe("exportErrorMessage", () => {
  it("maps SOLE_OWNER to a message naming each blocking company", () => {
    const err = new ApiError("SOLE_OWNER", "blocked", 409, {
      companies: [
        { companyId: "c1", name: "Acme" },
        { companyId: "c2", name: "Beta" },
      ],
    });
    const msg = exportErrorMessage(err);
    expect(msg).toContain("Acme");
    expect(msg).toContain("Beta");
    expect(msg).toContain("another owner");
  });

  it("maps CLERK_ERROR to try again — nothing was closed", () => {
    const msg = exportErrorMessage(new ApiError("CLERK_ERROR", "provider down", 502));
    expect(msg).toContain("try again");
    expect(msg).toContain("not been closed");
  });

  it("maps SUBSCRIPTION_ACTIVE to cancel first", () => {
    const msg = exportErrorMessage(new ApiError("SUBSCRIPTION_ACTIVE", "live sub", 409));
    expect(msg).toContain("subscription");
    expect(msg.toLowerCase()).toContain("cancel");
  });

  it("maps EXPORT_IN_PROGRESS to wait for the running export", () => {
    const msg = exportErrorMessage(new ApiError("EXPORT_IN_PROGRESS", "running", 409));
    expect(msg).toContain("already");
  });

  it("maps VALIDATION to the confirmation not matching", () => {
    const msg = exportErrorMessage(new ApiError("VALIDATION", "The email does not match this account", 400));
    expect(msg).toContain("does not match");
  });

  it("maps FORBIDDEN to owner or admin required", () => {
    const msg = exportErrorMessage(new ApiError("FORBIDDEN", "Requires a workspace OWNER or ADMIN", 403));
    expect(msg).toContain("owner or admin");
  });

  it("falls back to the server's message for unknown codes", () => {
    const msg = exportErrorMessage(new ApiError("SOMETHING_ELSE", "odd failure", 500));
    expect(msg).toBe("odd failure");
  });

  it("uses a non-API error's own message (e.g. network failure)", () => {
    expect(exportErrorMessage(new Error("Failed to fetch"))).toBe("Failed to fetch");
    expect(exportErrorMessage("boom")).toContain("Something went wrong");
  });
});
