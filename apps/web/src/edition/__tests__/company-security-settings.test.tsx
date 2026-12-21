// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AUTH_ADMIN_REQUIRE_TWO_STEP } from "@axon/shared-types";

const { get, put, ask, company } = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  ask: vi.fn(),
  company: { id: "co_1", slug: "acme", name: "Acme", callerRole: "OWNER" },
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useParams: () => ({ companySlug: "acme" }),
}));
vi.mock("../../hooks/useCompanyBySlug", () => ({ useCompanyBySlug: () => ({ data: company }) }));
vi.mock("../../hooks/useCompanyMembers", () => ({
  useCompanyMembers: () => ({
    data: [
      { userId: "a", isActive: true, pending: false, user: { name: "With Codes", email: "a@example.test" } },
      { userId: "b", isActive: true, pending: false, user: { name: "Without Codes", email: "b@example.test" } },
    ],
  }),
}));
vi.mock("../../lib/question", () => ({ ask }));
vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get, put } };
});

import { ApiError } from "../../lib/api-client";
import { CompanySecuritySettingsPage } from "../company-auth";

let required: boolean;

beforeEach(() => {
  for (const mock of [get, put, ask]) mock.mockReset();
  company.callerRole = "OWNER";
  required = false;
  get.mockImplementation(() =>
    Promise.resolve({
      twoStepRequired: required,
      members: [
        { userId: "a", hasPassword: true, twoStep: true },
        { userId: "b", hasPassword: true, twoStep: false },
      ],
    }),
  );
});
afterEach(cleanup);

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CompanySecuritySettingsPage />
    </QueryClientProvider>,
  );
}

describe("CompanySecuritySettingsPage", () => {
  it("is for owners and administrators", () => {
    company.callerRole = "MEMBER";
    open();
    expect(screen.getByText(/do not have access/i)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });

  it("names who is not ready, then shows what the server stored", async () => {
    ask.mockResolvedValue(true);
    put.mockImplementation(() => {
      required = true;
      return Promise.resolve({ required });
    });
    open();
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
    const { message } = ask.mock.calls[0]![0] as { message: string };
    expect(message).toContain("Without Codes");
    expect(message).not.toContain("With Codes");
    expect(put).toHaveBeenCalledWith("/companies/co_1/two-step-requirement", { required: true });
  });

  it("stays off and says why when the owner has no two-step of their own", async () => {
    ask.mockResolvedValue(true);
    put.mockRejectedValue(new ApiError(AUTH_ADMIN_REQUIRE_TWO_STEP, "refused", 409));
    open();
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/on your own account/i);
    expect(screen.getByRole("switch")).not.toBeChecked();
  });

  it("changes nothing when the question is answered with no", async () => {
    ask.mockResolvedValue(false);
    open();
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(put).not.toHaveBeenCalled();
  });
});
