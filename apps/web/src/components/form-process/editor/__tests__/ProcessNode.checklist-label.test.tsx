import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import { ProcessNode } from "../editor-rendering";

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return { ...actual, Handle: () => null, BaseEdge: () => null, EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) => <>{children}</> };
});
import type { SpecNode } from "../FormProcessEditor";

afterEach(cleanup);

describe("ProcessNode stage kind label", () => {
  it('shows "checklist:" once for checklist stages', () => {
    const node: SpecNode = {
      ref: "n1",
      formId: "",
      label: "Verify site",
      nodeType: "checklist",
      processChecklistId: "cl-1",
      ownerResolver: { type: "user", userId: "u1" },
    };
    const props = {
      id: "n1",
      data: {
        node,
        formName: "Safety walk",
        stageType: "intermediate",
        incomingCount: 1,
        issueCount: 0,
        isSelected: false,
        backEdgeSource: false,
        backEdgeMode: false,
        memberNames: { u1: "Sam Rivera" },
      },
      type: "processNode",
      selected: false,
      zIndex: 0,
      isConnectable: true,
      dragging: false,
      selectable: true,
      deletable: true,
      draggable: true,
    } as unknown as NodeProps;
    render(<ProcessNode {...props} />);
    expect(screen.getByText(/checklist: Safety walk/)).toBeTruthy();
    expect(screen.queryByText(/form: form:/)).toBeNull();
    expect(screen.getByText(/owner: Sam Rivera/)).toBeTruthy();
  });
});