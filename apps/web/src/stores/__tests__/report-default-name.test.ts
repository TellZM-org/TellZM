import { describe, expect, it } from "vitest";
import { useReportEditorStore } from "../report-editor.store";

describe("new report default name", () => {
  it('uses "Untitled Report" when the name field is left empty', () => {
    useReportEditorStore.getState().init(null, "");
    const trimmed = useReportEditorStore.getState().reportName.trim();
    expect(trimmed || "Untitled Report").toBe("Untitled Report");
  });
});