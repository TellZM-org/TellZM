/**
 * Spec 078 T066 — WebhookEndpointPanel signing guidance and warnings.
 *
 * Cases:
 *   P1 — an unsigned inbound endpoint (requireSignature=false) renders the
 *        "Accepts unsigned requests" warning badge and the refusal sentence
 *        with the date from meta (a full ISO timestamp renders date-only).
 *   P2 — with no date configured the sentence says the date will be announced.
 *   P3 — a signed endpoint renders the "Signature required" badge and no
 *        warning.
 *   P4 — the copyable signing example never contains the endpoint's real
 *        secret (only the $SECRET placeholder).
 *   P5 — the "How to sign requests" control is a reachable button that
 *        toggles the instructions with the keyboard (Enter).
 *   P6 — when the API withheld the secret (secretHidden, secret null) the
 *        panel shows the "only people who can edit integrations" notice in
 *        place of the reveal and copy controls.
 *   P7 — the withheld state never renders a secret value anywhere.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { WebhookEndpointPanel } from "../WebhookEndpointPanel";
import type { WebhookEndpoint } from "../WebhookEndpointPanel";

const SECRET = "whsig_panelfixture_secret_0123456789";

function endpoint(
  overrides: Partial<WebhookEndpoint> = {},
): WebhookEndpoint {
  return {
    id: "ep-1",
    name: "Legacy inbound",
    secret: SECRET,
    url: null,
    events: ["inbound"],
    isInbound: true,
    isActive: true,
    requireSignature: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function expandRow(name: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`toggle ${name}`, "i") }));
}

afterEach(() => {
  cleanup();
});

describe("WebhookEndpointPanel — signature guidance (spec 078 T066)", () => {
  it("P1: unsigned endpoint warns with the cut-over date from meta", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[endpoint()]}
        signatureCutoverDate="2027-03-01T00:00:00.000Z"
      />,
    );

    expect(screen.getByText("Accepts unsigned requests")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Unsigned requests will be refused from 2027-03-01\. Sign your requests before then\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Signature required")).not.toBeInTheDocument();
  });

  it("P2: unsigned endpoint without a configured date says the date will be announced", () => {
    render(
      <WebhookEndpointPanel endpoints={[endpoint()]} signatureCutoverDate={null} />,
    );

    expect(screen.getByText("Accepts unsigned requests")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Unsigned requests will be refused from a date that will be announced\. Sign your requests before then\./,
      ),
    ).toBeInTheDocument();
  });

  it("P3: signed endpoint shows the Signature required badge and no warning", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[endpoint({ requireSignature: true, name: "Strict inbound" })]}
        signatureCutoverDate="2027-03-01T00:00:00.000Z"
      />,
    );

    expect(screen.getByText("Signature required")).toBeInTheDocument();
    expect(screen.queryByText("Accepts unsigned requests")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/will be refused from/),
    ).not.toBeInTheDocument();
  });

  it("P4: the signing example never contains the endpoint's real secret", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[endpoint({ requireSignature: true, name: "Strict inbound" })]}
      />,
    );
    expandRow("Strict inbound");
    fireEvent.click(screen.getByRole("button", { name: /how to sign requests/i }));

    const example = screen.getByTestId("signing-example");
    expect(example.textContent).toContain("$SECRET");
    expect(example.textContent).toContain("openssl dgst -sha256 -hmac");
    expect(example.textContent).not.toContain(SECRET);
    // The instructions never leak the real secret anywhere either.
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("P5: the How to sign control toggles with the keyboard", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[endpoint({ requireSignature: true, name: "Strict inbound" })]}
      />,
    );
    expandRow("Strict inbound");

    const toggle = screen.getByRole("button", { name: /how to sign requests/i });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("signing-example")).not.toBeInTheDocument();

    fireEvent.keyDown(toggle, { key: "Enter" });

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("signing-example")).toBeInTheDocument();

    fireEvent.keyDown(toggle, { key: " " });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("signing-example")).not.toBeInTheDocument();
  });

  it("P6: a withheld secret shows the edit-integrations notice and no reveal or copy controls", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[
          endpoint({ requireSignature: true, name: "Hidden receiver", secret: null, secretHidden: true }),
        ]}
      />,
    );
    expandRow("Hidden receiver");

    expect(
      screen.getByText("Only people who can edit integrations can see the signing secret"),
    ).toBeInTheDocument();
    expect(screen.queryByTitle("Show secret")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Hide secret")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Copy secret")).not.toBeInTheDocument();
  });

  it("P7: a withheld secret never renders a secret value", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[
          endpoint({ requireSignature: true, name: "Hidden receiver", secret: null, secretHidden: true }),
        ]}
      />,
    );
    expandRow("Hidden receiver");

    fireEvent.click(screen.getByRole("button", { name: /how to sign requests/i }));

    expect(document.body.textContent).not.toContain(SECRET);
    // The signing example stays the $SECRET placeholder for a viewer too.
    expect(screen.getByTestId("signing-example").textContent).toContain("$SECRET");
  });
});
