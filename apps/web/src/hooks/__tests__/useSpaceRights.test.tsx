import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BaseField, ProjectedRecord, SpaceViewerAccessDTO } from "@axon/shared-types";
import { ApiError, api } from "../../lib/api-client";
import { useSpaceMutation, useSpaceRights } from "../useSpaces";

const toast = vi.fn();
vi.mock("../../components/ui/Toast", () => ({ useToast: () => ({ toast }) }));

const ASSIGNEE = { id: "f1", name: "Assignee", type: "user" } as BaseField;
const entry = (createdById: string, assignee?: string) =>
  ({ id: "e", createdById, isReadOnly: false, values: assignee ? { f1: { userId: assignee } } : {} }) as unknown as ProjectedRecord;

function inClient<T>(use: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(use, {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function rightsOf(viewerAccess: SpaceViewerAccessDTO) {
  vi.spyOn(api, "get").mockImplementation(async (path: string) =>
    (path.startsWith("/spaces/") ? { id: "s", fields: [ASSIGNEE], viewerAccess } : { id: "me" }) as never,
  );
  return inClient(() => useSpaceRights("s")).result;
}

const entries = { own: entry("me"), theirs: entry("other"), assigned: entry("other", "me") };

describe("what the space screens offer", () => {
  it("nothing before the space is known", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}) as never);
    const { result } = inClient(() => useSpaceRights("s"));
    expect([result.current.canContribute, result.current.canManage, result.current.canEdit(entries.own)]).toEqual([false, false, false]);
  });

  it.each([
    { role: "viewer", edit: [false, false, false], remove: [false, false, false] },
    { role: "contributor", edit: [true, false, true], remove: [true, false, false] },
    { role: "manager", edit: [true, true, true], remove: [true, true, true] },
  ] as const)("$role: own, somebody else's and assigned entries", async ({ role, edit, remove }) => {
    const rights = rightsOf({ role, canContribute: role !== "viewer", canManage: role === "manager" });
    const all = Object.values(entries);
    await waitFor(() => {
      expect(rights.current.canManage).toBe(role === "manager");
      expect(all.map((e) => rights.current.canEdit(e))).toEqual(edit);
      expect(all.map((e) => rights.current.canDelete(e))).toEqual(remove);
    });
  });

  it("a refused change says the server's reason", async () => {
    const { result } = inClient(() =>
      useSpaceMutation({
        mutationFn: async () => {
          throw new ApiError("FORBIDDEN", "Your role in this space does not allow this", 403);
        },
        onSuccess: () => {},
      }),
    );
    result.current.mutate(undefined);
    await waitFor(() => expect(toast).toHaveBeenCalledWith("error", "Your role in this space does not allow this"));
  });
});
