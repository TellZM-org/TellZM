/**
 * Guard (spec 080): the action modules register themselves on import. The worker imports them, but the API
 * process does not import the worker, so every API-side user of the registry must import the modules itself.
 * This bit twice: the dry run said "This action is not available yet", and the save's authority analysis found
 * no module and passed every step unchecked. This file imports only API-side services (never the worker), so a
 * missing import fails here. Vitest runs each file in its own module graph.
 */
import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import "../authority.service.js";
import "../test.service.js";
import { getActionModule } from "../../../lib/workflow/actions/registry.js";

describe("the action modules are loaded in the API process", () => {
  it("every catalogue action is registered without the worker", () => {
    // Exhaustive: a new catalogue action without a registered module fails here (whole-branch review M1).
    for (const type of workflowV2.ACTION_TYPES) {
      expect(getActionModule(type), `${type} is not registered in the API process`).toBeDefined();
    }
  });
});
