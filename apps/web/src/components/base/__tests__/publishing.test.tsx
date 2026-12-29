// @vitest-environment jsdom
/** Spec 088: a form of a table becomes public through its own route, and only for people who may write into the space. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BaseField, BaseView } from "@axon/shared-types";
import { ViewSettingsPanel } from "../ViewSettingsPanel";
import { ViewSwitcher } from "../ViewSwitcher";

vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));

const field: BaseField = { id: "f1", tableId: "t1", name: "Title", type: "text", config: { type: "text" }, position: 0, isPrimary: true, deletedAt: null };
const formView = (requiresAuth: boolean): BaseView => ({
  id: "v1", workspaceId: "w1", source: { kind: "custom", id: "t1" }, name: "Garden form", type: "form", privacy: "workspace",
  createdById: "me", createdAt: "", updatedAt: "", deletedAt: null,
  config: { filter: { op: "and", children: [] }, sort: [], groupBy: null, visibleFieldIds: ["f1"], typeConfig: { type: "form", requiresAuth, visibleFieldIds: ["f1"], ...(requiresAuth ? {} : { token: "abc" }) } },
});

const steps: string[] = [];
const onSave = vi.fn();
const publishing = (refusal?: string) => ({
  publish: vi.fn(async () => void steps.push("publish")),
  unpublish: vi.fn(async () => void steps.push("unpublish")),
  refusal,
});
const show = (view: BaseView, refusal?: string) =>
  render(<ViewSettingsPanel view={view} fields={[field]} open onOpenChange={() => {}} onSave={onSave} publishing={publishing(refusal)} />);
const signIn = () => screen.getByRole<HTMLInputElement>("checkbox", { name: "Require sign-in to submit" });
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save view" });
const savedForm = () => onSave.mock.calls[0]![0].config.typeConfig;

beforeEach(() => {
  steps.length = 0;
  onSave.mockReset().mockImplementation(async () => void steps.push("save"));
  vi.stubGlobal("confirm", () => true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("saves the settings and then publishes", async () => {
  show(formView(true));
  fireEvent.click(signIn());
  fireEvent.click(save());
  await waitFor(() => expect(steps).toEqual(["save", "publish"]));
  expect(savedForm().requiresAuth).toBe(true);
});

it("closes a public form with the ordinary save, and a new link comes from publishing again", async () => {
  show(formView(false));
  fireEvent.click(screen.getByRole("button", { name: "Rotate token" }));
  await waitFor(() => expect(steps).toEqual(["unpublish", "publish"]));
  steps.length = 0;
  fireEvent.click(signIn());
  fireEvent.click(save());
  await waitFor(() => expect(steps).toEqual(["save"]));
  expect(savedForm().requiresAuth).toBe(true);
});

it("without the contributor role a form is not made public, and a public one only closed", async () => {
  show(formView(true), "You need the contributor role in this space to do this");
  expect(signIn().disabled).toBe(true);
  expect(screen.getByRole("note").textContent).toContain("You need the contributor role");
  cleanup();
  show(formView(false), "You need the contributor role in this space to do this");
  expect(save().disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Rotate token" }).disabled).toBe(true);
  fireEvent.click(signIn());
  expect(save().disabled).toBe(false);
});

it("a view of somebody else offers neither sharing nor deleting", () => {
  render(
    <ViewSwitcher
      workspaceSlug="ws" tableId="t1" views={[formView(true)]} activeViewId="v1" source={{ kind: "custom", id: "t1" }} availableGroupByFields={[]} availableDateFields={[]}
      onCreate={vi.fn()} onDelete={vi.fn()} onDuplicate={vi.fn()} onTogglePrivacy={vi.fn()} mayDelete={() => false} maySetPrivacy={() => false}
    />,
  );
  fireEvent.click(screen.getAllByRole("button")[0]!);
  expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Make private/ })).toBeNull();
});
