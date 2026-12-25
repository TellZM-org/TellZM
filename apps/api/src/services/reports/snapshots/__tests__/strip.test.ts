import { describe, expect, it } from "vitest";
import { fillNames, FORMER_MEMBER, listsRecords, MAX_TILE_BYTES, numberOf, peopleIn, settingsKey, stripFigures } from "../strip.js";

const PROJECTS = { sourceKind: "projects", metric: "x" } as const;
const names = new Map([["u1", "New Name"]]);

describe("figures without names", () => {
  it("takes the name out of a breakdown and gives the present one back", () => {
    const live = { series: [{ label: "Old Name", value: 2, userId: "u1" }, { label: "gone@example.test", value: 1, userId: "u2" }, { label: "Unassigned", value: 4 }] };
    const saved = stripFigures(PROJECTS, live);
    expect(JSON.stringify(saved)).not.toMatch(/Old Name|gone@/);
    expect(peopleIn(saved)).toEqual(["u1", "u2"]);
    expect(fillNames(saved, names)).toEqual({
      series: [{ label: "New Name", value: 2, userId: "u1" }, { label: FORMER_MEMBER, value: 1, userId: "u2" }, { label: "Unassigned", value: 4 }],
    });
  });

  it("does the same for a ranking", () => {
    const saved = stripFigures(PROJECTS, { entries: [{ rank: 1, userId: "u1", name: "Old Name", value: 3 }] });
    expect(JSON.stringify(saved)).not.toContain("Old Name");
    expect(fillNames(saved, names)).toEqual({ entries: [{ rank: 1, userId: "u1", name: "New Name", value: 3 }] });
  });

  it("does the same for a pivot table grouped by assignee, also when two people share a name", () => {
    const saved = stripFigures({ sourceKind: "routines", metric: "pivot" }, {
      rows: [{ assignee: "Same Name", calls: 5 }, { assignee: "Unassigned", calls: 1 }],
      people: { "Same Name": ["u1", "u2"] },
    });
    expect(JSON.stringify(saved)).not.toContain("Same Name");
    expect(peopleIn(saved)).toEqual(["u1", "u2"]);
    expect(fillNames(saved, names)).toEqual({ rows: [{ assignee: `New Name, ${FORMER_MEMBER}`, calls: 5 }, { assignee: "Unassigned", calls: 1 }] });
  });
});

describe("what is saved", () => {
  it("leaves out the small trend line and keeps the comparison", () => {
    expect(stripFigures(PROJECTS, { value: 3, sparkline: [1, 2], previousValue: 2 })).toEqual({ value: 3, previousValue: 2 });
  });
  it("saves no list of records and nothing too large", () => {
    const list = { sourceKind: "data_tables", metric: "records_table" } as const;
    expect(listsRecords(list)).toBe(true);
    expect(stripFigures(list, { rows: [{ a: 1 }] })).toBeNull();
    expect(stripFigures(PROJECTS, { text: "x".repeat(MAX_TILE_BYTES) })).toBeNull();
  });
});

describe("the number of a tile", () => {
  it.each([
    ["NUMBER_TILE", { value: 0 }, 0],
    ["PROGRESS_BAR", { value: 60, max: 100 }, 60],
    ["GOAL_TRACKER", { current: 7, value: 1 }, 7],
    ["CALCULATED", { value: null }, null],
    ["NUMBER_TILE", { series: [] }, null],
    ["BAR_CHART", { value: 5 }, null],
  ])("%s %j is %s", (kind, data, expected) => expect(numberOf(kind, data)).toBe(expected));
});

describe("the fingerprint of the settings", () => {
  const config = { metric: "a", timeRange: { preset: "7d" }, sourceIds: ["1"] };
  it("does not depend on the order or on how the tile is drawn", () => {
    expect(settingsKey("X", { sourceIds: ["1"], timeRange: { preset: "7d" }, metric: "a", showSparkline: false })).toBe(settingsKey("X", config));
  });
  it("changes with the kind, the period and the sources", () => {
    const keys = [settingsKey("X", config), settingsKey("Y", config), settingsKey("X", { ...config, timeRange: { preset: "30d" } }), settingsKey("X", { ...config, sourceIds: ["2"] })];
    expect(new Set(keys).size).toBe(4);
  });
});
