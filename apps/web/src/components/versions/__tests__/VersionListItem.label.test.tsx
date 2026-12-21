import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { VersionListItem } from "../VersionListItem";
import type { EntitySnapshotDTO } from "@axon/shared-types";

function snapshot(overrides: Partial<EntitySnapshotDTO>): EntitySnapshotDTO {
  return {
    id: "snap-1",
    workspaceId: "ws-1",
    entityType: "PAGE",
    entityId: "page-1",
    sequence: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    authorId: "u-1",
    authorName: "Dana",
    source: "USER",
    label: null,
    isPinned: false,
    ...overrides,
  };
}

describe("VersionListItem labels", () => {
  it('shows "Before restoring" for a pre-restore safety snapshot', () => {
    render(
      <VersionListItem snapshot={snapshot({ label: "pre-restore: abc" })} isSelected={false} onClick={() => {}} />,
    );
    expect(screen.getByText("Before restoring")).toBeInTheDocument();
  });
});
