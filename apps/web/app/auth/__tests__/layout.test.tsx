// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../../src/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/lib/api-client")>();
  return { ...actual, api: { ...actual.api, get } };
});
vi.mock("@edition/auth", () => ({
  useAuth: () => ({ isSignedIn: true, isLoaded: true, userId: "u1", getToken: async () => "token" }),
  useUser: () => ({ isSignedIn: true, isLoaded: true, user: { id: "u1" } }),
}));

import { EnrolTwoStepPage } from "../../../src/edition/enrol-two-step-page";
import AuthLayout from "../layout";

afterEach(cleanup);

// The page crashed in the browser while its own test passed: that test brought the query client with it.
it("gives the two-step page all it needs to ask the API", async () => {
  get.mockImplementation((path: string) =>
    path === "/auth/two-step" ? Promise.resolve({ enabled: false, required: true, recoveryCodesLeft: 0 }) : new Promise(() => {}),
  );
  render(<AuthLayout><EnrolTwoStepPage /></AuthLayout>);
  expect(await screen.findByText(/A company you belong to requires two-step sign-in/)).toBeInTheDocument();
});
