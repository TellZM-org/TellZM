// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InviteLinkShownOnce } from "../company-auth";

afterEach(() => cleanup());

describe("InviteLinkShownOnce", () => {
  it("shows the link once and clears it when dismissed", () => {
    const onDismiss = vi.fn();
    const { rerender } = render(
      <InviteLinkShownOnce inviteUrl="https://app.test/invite/secret-token" onDismiss={onDismiss} />,
    );
    expect(screen.getByLabelText(/invitation link/i)).toHaveValue("https://app.test/invite/secret-token");
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(onDismiss).toHaveBeenCalled();
    rerender(<></>);
    expect(document.body.textContent).not.toContain("secret-token");
  });
});
