/**
 * Spec 086 (T010, contracts/realtime.md): `emitToWorkspace` reaches everybody in the workspace. An event with a name or
 * an id of something in a project goes through `emitToProject`, which reaches only people who can open it.
 *
 * Every file that calls `emitToWorkspace` stands here with the number of places and why everybody may hear it.
 */
import { describe, expect, it } from "vitest";
import { countInSources, differences } from "../../services/project-access/__tests__/scan.js";

const ALLOWED: Record<string, readonly [sites: number, how: string]> = {
  "cloud/billing/services/catalog.service.ts": [1, "plan of the company"],
  "cloud/billing/services/effective-plan.service.ts": [1, "plan of the company"],
  "ee/companies/workspace-move.service.ts": [1, "plan of the company"],
  "index.ts": [1, "ids of versions of workflows; versions of pages and boards go to their project"],
  "routes/base-fields.route.ts": [5, "ids of tables and fields"],
  "routes/base-records.route.ts": [3, "ids of tables and records"],
  "routes/base-tables.route.ts": [4, "ids of tables"],
  "routes/base-views.route.ts": [2, "ids of views"],
  "routes/diagrams.route.ts": [1, "ids of boards in the library"],
  "routes/portal.route.ts": [1, "id of the portal"],
  "routes/spaces.route.ts": [5, "entries of a space, which every member reads"],
  "routes/wiki.route.ts": [2, "id of the wiki"],
  "services/apps/socket-emit.ts": [1, "ids of apps and their parts and entries"],
  "services/diagram/board-live.ts": [1, "id of a board outside projects"],
  "services/calendar/socket-emit.ts": [1, "entries of calendars, not of projects"],
  "services/formula/socket-emit.ts": [1, "id of the formula"],
  "services/mcp/tools/types.ts": [1, "ids of spaces and boards"],
  "services/page/page-live.ts": [1, "id of a page outside projects"],
  "services/reports/snapshots/socket-emit.ts": [1, "id of the report"],
  "services/soft-delete.service.ts": [1, "ids of routines and reports"],
  "services/workflow/socket-emit.ts": [1, "id of the workflow"],
};

describe("events for the whole workspace", () => {
  it("are sent only from the files in the list", () => {
    const found = countInSources(/\bemitToWorkspace\??\.?\s*\(/g, (file) => file === "lib/socket-service.ts");
    expect(differences(found, ALLOWED)).toEqual([]);
  });
});
