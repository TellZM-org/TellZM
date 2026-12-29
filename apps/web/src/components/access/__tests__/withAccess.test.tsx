// @vitest-environment jsdom
/** Spec 088: a list opened by its address without the right says so, instead of "nothing here yet". */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const me = vi.hoisted(() => ({ data: undefined as undefined | { capabilities: Record<string, unknown>; isGuest?: boolean } }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "ws" }) }));
vi.mock("../../../hooks/useWorkspace", () => ({ useWorkspaceBySlug: () => ({ data: { id: "w1" } }) }));
vi.mock("../../../hooks/useCapabilities", () => ({ useMyCapabilities: () => me }));

import { withAccess } from "../withAccess";

const Reports = withAccess({ capability: "view_reports" }, ({ title }: { title: string }) => <p>{title}: nothing yet</p>);
const Workflows = withAccess({ notForGuests: true }, () => <p>workflows</p>);
const list = () => screen.queryByText("Reports: nothing yet");
afterEach(() => { cleanup(); me.data = undefined; });

it.each([["none"], [false]])("names the missing right (%s)", (value) => {
  me.data = { capabilities: { view_reports: value } };
  render(<Reports title="Reports" />);
  expect(list()).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain('Your role does not include "View Reports"');
});

it.each([["own"], ["workspace"], [true]])("shows the page with the right (%s)", (value) => {
  me.data = { capabilities: { view_reports: value } };
  render(<Reports title="Reports" />);
  expect(list()).not.toBeNull();
});

it("shows the page while the rights are not known", () => {
  render(<Reports title="Reports" />);
  expect(list()).not.toBeNull();
});

it("closes to guests what is not for them", () => {
  me.data = { capabilities: {}, isGuest: true };
  render(<Workflows />);
  expect(screen.queryByText("workflows")).toBeNull();
  cleanup();
  me.data = { capabilities: {}, isGuest: false };
  render(<Workflows />);
  expect(screen.getByText("workflows")).toBeTruthy();
});
