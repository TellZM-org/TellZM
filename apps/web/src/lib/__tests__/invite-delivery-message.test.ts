import { describe, expect, it } from "vitest";
import { noEmailMessage } from "../invite-delivery-message";

describe("noEmailMessage", () => {
  it("asks to pass the link on when no mail was sent", () => {
    expect(noEmailMessage({ emailQueued: false, inviteUrl: "https://app.test/invite/x" })).toBe(
      "No email was sent. Copy the invitation link and give it to them.",
    );
  });
});