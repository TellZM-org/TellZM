import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { BaseField } from "@axon/shared-types";

vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "tok" }),
}));

const { default: PublicSharePage } = await import("../page");

describe("shared table view file column", () => {
  it("shows attachment filenames instead of raw JSON", async () => {
    const fields: BaseField[] = [
      {
        id: "f1",
        tableId: "t1",
        name: "File",
        type: "attachment",
        config: { type: "attachment" },
        position: 0,
        isPrimary: false,
        deletedAt: null,
      },
    ];
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          view: { id: "v1", name: "Share" },
          fields,
          records: [
            {
              id: "r1",
              values: {
                f1: [{ attachmentId: "a1", url: "/u", filename: "plan.pdf", sizeBytes: 1 }],
              },
            },
          ],
        },
      }),
    }) as typeof fetch;

    render(<PublicSharePage />);
    await waitFor(() => expect(screen.getByText("plan.pdf")).toBeInTheDocument());
  });
});
