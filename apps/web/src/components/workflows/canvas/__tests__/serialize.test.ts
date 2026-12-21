import { describe, expect, it } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { newAction, newBranch, newRule, newWait, type CanvasModel, type Step } from "../model";
import { fromCanvas, stepNodeId, toCanvas } from "../serialize";

// The canvas round trip (T050). For any model, reading a drawn canvas back must give the same
// model, byte for byte: every trigger and action with a sample config, a branch nested two
// levels with steps in both arms, a wait, two rules, and the layout.

/** A config with one value per field of the catalogue entry, so every field is in the round trip. */
function sampleConfig(fields: workflowV2.FieldDescriptor[]): Record<string, unknown> {
  return Object.fromEntries(
    fields.map((field) => [field.key, field.kind === "number" ? 3 : field.kind === "boolean" ? true : `sample ${field.key}`]),
  );
}

function roundTrip(model: CanvasModel): CanvasModel {
  const graph = toCanvas(model);
  return fromCanvas(graph.nodes, graph.edges, model);
}

function expectLossless(model: CanvasModel): void {
  const back = roundTrip(model);
  expect(back).toEqual(model);
  expect(JSON.stringify(back)).toBe(JSON.stringify(model));
}

function nestedModel(): CanvasModel {
  const deepAction = newAction("task.set_status");
  const innerBranch: Step = { ...newBranch(), then: [deepAction], else: [newWait()] };
  const outerBranch: Step = {
    ...newBranch(),
    then: [innerBranch, newAction("email.send")],
    else: [newAction("notification.send")],
  };
  return { rules: [{ ...newRule("nested"), steps: [outerBranch, newWait()] }] };
}

describe("toCanvas and fromCanvas", () => {
  it("round-trips every trigger type with its sample config", () => {
    const rules = workflowV2.TRIGGER_TYPES.map((type) => ({
      ...newRule(`trigger-${type}`),
      trigger: { type, config: sampleConfig(workflowV2.TRIGGERS[type].configFields) },
      steps: [newAction("task.set_status")],
    }));
    expectLossless({ rules });
  });

  it("round-trips every action type in a step", () => {
    const steps = workflowV2.ACTION_TYPES.map((type) => ({
      ...newAction(type),
      config: sampleConfig(workflowV2.ACTIONS[type].configFields),
    }));
    expectLossless({ rules: [{ ...newRule("actions"), steps }] });
  });

  it("round-trips a branch nested two levels, with steps in both arms", () => {
    expectLossless(nestedModel());
  });

  it("round-trips a wait", () => {
    expectLossless({ rules: [{ ...newRule("wait"), steps: [{ ...newWait(), duration: { amount: 3, unit: "days" } }] }] });
  });

  it("round-trips two rules, each with its own flow", () => {
    const first = { ...newRule("first"), steps: [newAction("task.set_priority")] };
    const second = { ...newRule("second"), isActive: true, runOnWorkflowChanges: true, steps: [newWait()] };
    expectLossless({ rules: [first, second] });
  });

  it("keeps the layout a drag wrote", () => {
    const wait = newWait();
    const model: CanvasModel = {
      rules: [{ ...newRule("layout"), steps: [wait], layout: { trigger: { x: 10, y: 20 }, [wait.id]: { x: 500, y: -40 } } }],
    };
    const graph = toCanvas(model);
    expect(graph.nodes.find((node) => node.id === "trigger:layout")?.position).toEqual({ x: 10, y: 20 });
    expect(graph.nodes.find((node) => node.id === stepNodeId("layout", wait.id))?.position).toEqual({ x: 500, y: -40 });
    expectLossless(model);
  });

  it("writes a moved node's position, and leaves the others alone", () => {
    const wait = newWait();
    const model: CanvasModel = { rules: [{ ...newRule("moved"), steps: [wait] }] };
    const graph = toCanvas(model);
    const nodes = graph.nodes.map((node) =>
      node.id === stepNodeId("moved", wait.id) ? { ...node, position: { x: 777, y: 64 } } : node,
    );
    const next = fromCanvas(nodes, graph.edges, model);
    expect(next.rules[0]?.layout).toEqual({ [wait.id]: { x: 777, y: 64 } });
    expect(next.rules[0]?.steps).toEqual(model.rules[0]?.steps);
  });

  it("gives a missing layout deterministic positions, and keeps the layout missing", () => {
    const model = nestedModel();
    const first = toCanvas(model).nodes.map((node) => node.position);
    const second = toCanvas(model).nodes.map((node) => node.position);
    expect(second).toEqual(first);
    for (const position of first) {
      expect(Number.isFinite(position.x)).toBe(true);
      expect(Number.isFinite(position.y)).toBe(true);
    }
    expect(roundTrip(model).rules[0]?.layout).toEqual({});
  });

  it("keeps a step that no edge reaches, at the end of its list", () => {
    const a = newAction("task.set_status");
    const b = newWait();
    const model: CanvasModel = { rules: [{ ...newRule("orphan"), steps: [a, b] }] };
    const graph = toCanvas(model);
    // Drop the edge into `b`: the chain reaches `a` and stops, so `b` has no edge to follow.
    const edges = graph.edges.filter((edge) => edge.target !== stepNodeId("orphan", b.id));
    const back = fromCanvas(graph.nodes, edges, model);
    expect(back.rules[0]?.steps.map((step) => step.id)).toEqual([a.id, b.id]);
  });
});
