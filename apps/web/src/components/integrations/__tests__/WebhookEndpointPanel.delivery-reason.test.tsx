import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { WebhookEndpointPanel } from "../WebhookEndpointPanel";
import type { WebhookEndpoint } from "../WebhookEndpointPanel";

const endpoint: WebhookEndpoint = {
  id: "e1",
  name: "Out",
  secret: "sec",
  url: "https://example.com/h",
  events: ["*"],
  isInbound: false,
  isActive: true,
  requireSignature: true,
  createdAt: new Date().toISOString(),
};

describe("WebhookEndpointPanel delivery list", () => {
  it("shows the stored refusal reason when there is no status code", () => {
    render(
      <WebhookEndpointPanel
        endpoints={[endpoint]}
        deliveries={{
          e1: [
            {
              id: "d1",
              event: "workflow.action",
              statusCode: null,
              response: "That address is not allowed.",
              attempt: 1,
              deliveredAt: null,
              createdAt: new Date().toISOString(),
            },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Toggle Out details/i }));
    expect(screen.getByText("That address is not allowed.")).toBeInTheDocument();
  });

  it("says that the content is hidden from somebody who cannot open what was sent", () => {
    const delivery = { event: "task.updated", attempt: 1, deliveredAt: null, createdAt: new Date().toISOString(), response: null, contentHidden: true as const };
    render(
      <WebhookEndpointPanel
        endpoints={[{ ...endpoint, id: "e2", name: "Closed" }]}
        deliveries={{ e2: [{ ...delivery, id: "d1", statusCode: 200 }, { ...delivery, id: "d2", statusCode: null }] }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Toggle Closed details/i }));
    expect(screen.getAllByText("You cannot open what was sent")).toHaveLength(2);
    expect(screen.queryByText("Refused")).toBeNull();
  });
});
