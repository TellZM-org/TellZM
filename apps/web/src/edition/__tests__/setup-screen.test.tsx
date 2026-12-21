// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { replace, tellTabsSignedIn } = vi.hoisted(() => ({ replace: vi.fn(), tellTabsSignedIn: vi.fn() }));
const router = { replace };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../local-auth/session", () => ({ tellTabsSignedIn }));
vi.mock("@edition/product", async () => import("../product"));
vi.mock("@edition/runtime-site", async () => import("../runtime-site"));

import { SetupScreen } from "../setup/SetupScreen";
import { useSetupRedirect } from "../setup/use-setup-redirect";

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refusal = (status: number, code: string, details?: unknown) =>
  answer(status, { success: false, error: { code, message: "English of the API", details } });
let required: boolean;
let post: () => Response | Promise<Response>;
const posted: unknown[] = [];

beforeEach(() => {
  required = true;
  post = () => answer(200, { success: true, data: { signedIn: true, slug: "team-1a2b3c" } });
  posted.length = 0;
  replace.mockReset();
  tellTabsSignedIn.mockReset();
  vi.stubGlobal("location", { assign: vi.fn() });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/setup/status")) return answer(200, { success: true, data: { required } });
    posted.push(JSON.parse(String(init?.body)));
    return post();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const FILLED = {
  "Setup code": " K7QF-9XWT \n MPLA ",
  Name: "Ada",
  "E-mail": "ada@example.test",
  Password: "correct horse battery",
  "Company name": "Acme",
  "First workspace": "Team",
};
const field = (label: string) =>
  label === "E-mail" ? screen.getByRole("textbox", { name: /e-?mail/i }) : screen.getByLabelText(label);

async function send(values: Partial<typeof FILLED> = {}) {
  render(<SetupScreen />);
  await screen.findByLabelText("Setup code");
  for (const [label, value] of Object.entries({ ...FILLED, ...values })) {
    fireEvent.change(field(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Finish the setup" }));
}

describe("the setup screen", () => {
  it("sends the code without the spaces of a paste, then opens the app", async () => {
    await send();
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("/team-1a2b3c"));
    expect(posted).toEqual([
      {
        code: "K7QF-9XWTMPLA",
        name: "Ada",
        email: "ada@example.test",
        password: "correct horse battery",
        companyName: "Acme",
        workspaceName: "Team",
      },
    ]);
    expect(tellTabsSignedIn).toHaveBeenCalled();
  });

  it("a wrong code and a refused password stand beside their field, which has the focus", async () => {
    post = () => refusal(401, "SETUP_CODE_INVALID");
    await send();
    expect(await screen.findByText(/not the setup code/)).toBeTruthy();
    expect(document.activeElement).toBe(field("Setup code"));

    post = () => refusal(422, "AUTH_PASSWORD_REJECTED", { reasons: ["too_short"] });
    fireEvent.click(screen.getByRole("button", { name: "Finish the setup" }));
    expect(await screen.findByText(/12 characters/)).toBeTruthy();
    expect(document.activeElement).toBe(field("Password"));
  });

  it("an empty field is named and nothing is sent", async () => {
    await send({ "Company name": "  " });
    await waitFor(() => expect(document.activeElement).toBe(field("Company name")));
    expect(posted).toEqual([]);
  });

  it("too many tries: says when to try again", async () => {
    post = () => refusal(429, "AUTH_TOO_MANY_ATTEMPTS", { retryAfterSeconds: 60 });
    await send();
    expect((await screen.findByRole("alert")).textContent).toMatch(/too many/i);
  });

  it("finished by somebody else in the meantime: leads to the sign-in", async () => {
    post = () => {
      required = false;
      return refusal(404, "NOT_FOUND");
    };
    await send();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  });

  it("already set up: leads to the sign-in", async () => {
    required = false;
    render(<SetupScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  });

  it("the API does not answer: stays, says so, and tries again when asked", async () => {
    const working = fetch;
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));
    render(<SetupScreen />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", working);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Setup code")).toBeTruthy();
  });
});

describe("the sign-in page of an installation that is not set up", () => {
  function SignIn() {
    useSetupRedirect();
    return null;
  }

  it("leads to the setup, and only then", async () => {
    render(<SignIn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/setup"));
    cleanup();
    replace.mockReset();
    required = false;
    render(<SignIn />);
    await new Promise((r) => setTimeout(r, 20));
    expect(replace).not.toHaveBeenCalled();
  });
});
