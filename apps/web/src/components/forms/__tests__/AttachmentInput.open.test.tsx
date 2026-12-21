/** Opening an attachment opens only a safe address; anything else does nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AttachmentInput } from "../AttachmentInput";
import type { AttachmentItem } from "../AttachmentInput";

const openSpy = vi.fn();

beforeEach(() => {
  openSpy.mockReset();
  vi.spyOn(window, "open").mockImplementation((...args) => {
    openSpy(...args);
    return null;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const items: AttachmentItem[] = [
  { fileId: "1", fileName: "photo.png", mimeType: "image/png", size: 10, dataUrl: "data:image/png;base64,AAAA" },
  { fileId: "2", fileName: "page.html", mimeType: "text/html", size: 10, dataUrl: "data:text/html,<script>alert(1)</script>" },
  { fileId: "3", fileName: "pic.svg", mimeType: "image/svg+xml", size: 10, dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
  { fileId: "4", fileName: "stored.pdf", mimeType: "application/pdf", size: 10, storageUrl: "https://cdn.example.com/stored.pdf" },
  { fileId: "5", fileName: "run.txt", mimeType: "text/plain", size: 10, storageUrl: "javascript:alert(1)" },
  { fileId: "6", fileName: "plan.docx", mimeType: DOCX, size: 10, dataUrl: `data:${DOCX};base64,UEsD` },
];

describe("AttachmentInput open", () => {
  it("downloads data files and opens ordinary https links", () => {
    const downloads: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(`${this.download} ${this.href}`);
    });
    render(<AttachmentInput value={items} disabled onChange={() => {}} />);
    for (const name of ["photo.png", "page.html", "pic.svg", "stored.pdf", "run.txt", "plan.docx"]) {
      fireEvent.click(screen.getByTitle(new RegExp(`^Open ${name.replace(".", "\\.")}`)));
    }
    expect(openSpy.mock.calls.map((call) => call[0])).toEqual(["https://cdn.example.com/stored.pdf"]);
    expect(downloads).toEqual(["photo.png data:image/png;base64,AAAA", `plan.docx data:${DOCX};base64,UEsD`]);
    clickSpy.mockRestore();
  });
});
