import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { workflowV2 } from "@axon/shared-types";
import { SelectionPanel } from "../SelectionPanel";
import { newRule, type CanvasModel } from "../model";
import { CHAINING_HELP, CHAINING_LABEL } from "../chaining-copy";

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

const OWNER = "owner-1";

/** Every rule in these tests has the id "r1", so its selection key is "r1". */
function renderTrigger(model: CanvasModel, onChange = vi.fn()) {
  const ruleKey = "r1";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SelectionPanel
        model={model}
        selection={{ kind: "trigger", ruleKey }}
        onChange={onChange}
        workspaceId="ws-1"
      />
    </QueryClientProvider>,
  );
  return { onChange };
}

function chainingSwitch(): HTMLInputElement {
  return screen.getByRole("switch", { name: CHAINING_LABEL }) as HTMLInputElement;
}

afterEach(cleanup);

describe("the trigger's chaining switch", () => {
  it("is off by default and explains what on and off mean", () => {
    renderTrigger({ rules: [newRule("r1")] });

    const control = chainingSwitch();
    expect(control.checked).toBe(false);
    expect(control.getAttribute("aria-describedby")).not.toBeNull();
    expect(document.getElementById(control.getAttribute("aria-describedby") ?? "")?.textContent).toBe(CHAINING_HELP);
  });

  it("is on when the rule already runs for other workflows' changes", () => {
    renderTrigger({ rules: [{ ...newRule("r1"), runOnWorkflowChanges: true }] });

    expect(chainingSwitch().checked).toBe(true);
  });

  it("reports the edited model with the value turned on, without changing the one it was given", () => {
    const model: CanvasModel = { rules: [newRule("r1")] };
    const { onChange } = renderTrigger(model);

    fireEvent.click(chainingSwitch());

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]?.[0] as CanvasModel;
    expect(next.rules[0]?.runOnWorkflowChanges).toBe(true);
    expect(model.rules[0]?.runOnWorkflowChanges).toBe(false);
  });

  it("turning it off again reports the value as false", () => {
    const { onChange } = renderTrigger({ rules: [{ ...newRule("r1"), runOnWorkflowChanges: true }] });

    fireEvent.click(chainingSwitch());

    const next = onChange.mock.calls[0]?.[0] as CanvasModel;
    expect(next.rules[0]?.runOnWorkflowChanges).toBe(false);
  });

  it("is serialized into the saved definition, so the draft differs from the saved one", () => {
    const saved = [newRule("r1")];
    const { onChange } = renderTrigger({ rules: saved });

    fireEvent.click(chainingSwitch());

    const edited = (onChange.mock.calls[0]?.[0] as CanvasModel).rules;
    const before = workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: saved });
    const after = workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: edited });

    expect(after).not.toBe(before);
    expect(after).toContain('"runOnWorkflowChanges":true');
    expect(before).toContain('"runOnWorkflowChanges":false');
  });

  it("cannot be changed when the workflow is read-only", () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <SelectionPanel
          model={{ rules: [newRule("r1")] }}
          selection={{ kind: "trigger", ruleKey: "r1" }}
          onChange={vi.fn()}
          workspaceId="ws-1"
          readOnly
        />
      </QueryClientProvider>,
    );

    expect(chainingSwitch().disabled).toBe(true);
  });
});
