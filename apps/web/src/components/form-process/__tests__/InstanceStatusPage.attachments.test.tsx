/** The attachment history links a file only when its stored address is safe. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("../../../hooks/useAttachmentEvents", () => ({
  useAttachmentEvents: () => ({
    data: [
      { id: "e1", stageRef: "s1", fieldKey: "f", action: "added", fileId: "1", fileName: "photo.png", mimeType: "image/png", size: 10, dataUrl: "data:image/png;base64,AAAA", createdAt: "2026-12-01T00:00:00.000Z" },
      { id: "e2", stageRef: "s1", fieldKey: "f", action: "added", fileId: "2", fileName: "page.html", mimeType: "text/html", size: 10, dataUrl: "data:text/html,<script>alert(1)</script>", createdAt: "2026-12-01T00:00:00.000Z" },
      { id: "e3", stageRef: "s1", fieldKey: "f", action: "added", fileId: "3", fileName: "stored.pdf", mimeType: "application/pdf", size: 10, storageUrl: "https://cdn.example.com/stored.pdf", createdAt: "2026-12-01T00:00:00.000Z" },
      { id: "e4", stageRef: "s1", fieldKey: "f", action: "added", fileId: "4", fileName: "run.js", mimeType: "text/plain", size: 10, storageUrl: "javascript:alert(1)", createdAt: "2026-12-01T00:00:00.000Z" },
    ],
  }),
}));

import { AttachmentHistorySection } from "../InstanceStatusPage";

afterEach(cleanup);

describe("InstanceStatusPage attachment history", () => {
  it("links safe files and shows the others as text", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <AttachmentHistorySection instanceId="i1" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /attachment history/i }));
    expect(screen.getByRole("link", { name: "photo.png" })).toHaveAttribute("href", "data:image/png;base64,AAAA");
    expect(screen.getByRole("link", { name: "stored.pdf" })).toHaveAttribute("href", "https://cdn.example.com/stored.pdf");
    expect(screen.queryByRole("link", { name: "page.html" })).toBeNull();
    expect(screen.queryByRole("link", { name: "run.js" })).toBeNull();
    expect(screen.getByText("page.html")).toBeInTheDocument();
    expect(container.querySelector('a[href^="javascript"], a[href^="data:text/html"]')).toBeNull();
  });
});
