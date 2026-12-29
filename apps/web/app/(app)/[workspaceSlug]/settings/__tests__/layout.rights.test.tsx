// @vitest-environment jsdom
/** Spec 088: the menu of the settings shows only pages that the role opens. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { routeParams } from "../../../../../src/__tests__/route-params";

const mine = vi.hoisted(() => ({ rights: [] as string[] }));
vi.mock("next/navigation", () => ({ usePathname: () => "/ws/settings/general" }));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../../../src/hooks/useWorkspace", () => ({ useWorkspaceBySlug: () => ({ data: { id: "w1" } }) }));
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({ hasCapability: (right: string) => mine.rights.includes(right) }),
}));

import SettingsLayout from "../layout";

afterEach(cleanup);

const GATED = { Permissions: "manage_members", Uploads: "manage_integrations", "Board Defaults": "access_settings" };

it.each(Object.entries(GATED))("%s needs %s", (label, right) => {
  const menu = (rights: string[]) => {
    mine.rights = rights;
    render(<SettingsLayout params={routeParams({ workspaceSlug: "ws" })}><div /></SettingsLayout>);
    const shown = screen.queryByRole("link", { name: label }) !== null;
    cleanup();
    return shown;
  };
  expect(menu([])).toBe(false);
  expect(menu(Object.values(GATED).filter((other) => other !== right))).toBe(false);
  expect(menu([right])).toBe(true);
});
