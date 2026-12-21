import { describe, expect, it } from "vitest";
import type { BaseField, ProjectedRecord } from "@axon/shared-types";
import { applyGroupBy } from "../helpers/applyGroupBy";
import { applySearch } from "../helpers/applySearch";
import { recordsToCsv } from "../helpers/csvExport";

const options = [{ id: "opt_1", label: "Late", color: "#f00" }, { id: "opt_2", label: "Done", color: "#0f0" }];
const field = (id: string, name: string, config: BaseField["config"]): BaseField =>
  ({ id, tableId: "t", name, type: config.type, config, position: 0, isPrimary: false, deletedAt: null });
const state = field("s", "State", { type: "select", options });
const tags = field("g", "Tags", { type: "multi_select", options });
const record = (id: string, values: ProjectedRecord["values"]): ProjectedRecord =>
  ({ id, sourceRef: { kind: "custom", id: "t" }, values, isReadOnly: false }) as ProjectedRecord;
const records = [record("a", { s: "opt_2", g: ["opt_1", "opt_2"] }), record("b", { s: "opt_1", g: null })];

const person = field("u", "Owner", { type: "user" });
const attached = field("f", "File", { type: "attachment" });
const when = field("w", "When", { type: "datetime" });

describe("options are shown by their label", () => {
  it("in a CSV file", () => {
    expect(recordsToCsv([state, tags], records).split("\r\n")).toEqual(["State,Tags", "Done,Late;Done", "Late,"]);
  });

  it("in a CSV file — person, attachment filename and datetime keep time", () => {
    const iso = "2026-03-10T20:00:00.000Z";
    const row = record("z", {
      u: { userId: "user_1" },
      f: [{ attachmentId: "a1", url: "/u", filename: "spec.pdf", sizeBytes: 1 }],
      w: iso,
    });
    const csv = recordsToCsv([person, attached, when], [row], undefined, {
      user_1: "Alex Example",
    });
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("Owner,File,When");
    expect(lines[1]).toContain("Alex Example");
    expect(lines[1]).toContain("spec.pdf");
    expect(lines[1]).toContain(new Date(iso).toLocaleString());
  });

  it("in groups, in the order of the field", () => {
    expect(applyGroupBy(records, { fieldId: "s" }, [state], "month").map((g) => g.label)).toEqual(["Late", "Done"]);
  });

  it("in the search", () => {
    expect(applySearch(records, "done", [state]).records.map((r) => r.id)).toEqual(["a"]);
  });
});
