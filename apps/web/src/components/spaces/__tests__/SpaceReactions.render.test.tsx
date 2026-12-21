// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { post } = vi.hoisted(() => ({
  post: vi.fn().mockResolvedValue({}),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (opts: { mutationFn: (t: string) => Promise<unknown> }) => ({
    mutate: (t: string) => {
      void opts.mutationFn(t);
    },
    isPending: false,
  }),
}));

vi.mock("../../../lib/api-client", () => ({
  api: { post },
}));

import { SpaceReactions } from "../SpaceReactions";

describe("SpaceReactions", () => {
  it("opens emoji picker from + and posts a reaction", async () => {
    render(
      <SpaceReactions spaceId="s1" entryId="e1" counts={{}} userReactions={[]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "+" }));
    const option = screen.getByRole("option", { name: "thumbs up" });
    fireEvent.click(option);
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/spaces/s1/entries/e1/reactions", { reactionType: "thumbs_up" });
    });
  });
});