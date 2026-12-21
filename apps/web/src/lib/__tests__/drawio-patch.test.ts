import { describe, expect, it } from "vitest";
import { ArrivedPatches } from "../drawio-patch";

const from = (clientId: string, seq: number, actorId = "ada") => ({ actorId, clientId, seq });

describe("ArrivedPatches", () => {
  it("takes each change of an editor once, in order", () => {
    const arrived = new ArrivedPatches();
    expect([1, 2, 2, 1, 3].map((seq) => arrived.accept(from("a", seq)))).toEqual([true, true, false, false, true]);
  });

  it("the same person after a reload or in a second tab counts from 1 again, and every change arrives", () => {
    const arrived = new ArrivedPatches();
    for (const seq of [1, 2, 3]) arrived.accept(from("first-tab", seq));
    expect([1, 2].map((seq) => arrived.accept(from("second-tab", seq)))).toEqual([true, true]);
  });

  it("a tab of an earlier version has no id, and its changes arrive also after its reload", () => {
    const arrived = new ArrivedPatches();
    expect([5, 6, 1, 2].map((seq) => arrived.accept({ actorId: "ada", seq }))).toEqual([true, true, true, true]);
  });

  it("a save is here already when all its changes arrived", () => {
    const arrived = new ArrivedPatches();
    arrived.accept(from("a", 1));
    arrived.accept(from("a", 2));
    expect(arrived.haveAllOf({ id: "a", seq: 2 })).toBe(true);
    expect(arrived.haveAllOf({ id: "b", seq: 0 })).toBe(true);
  });

  it.each([
    ["the last change is still missing", [1], 2],
    ["one in the middle is missing", [1, 3], 3],
    ["the diagram was opened after the first changes", [4, 5], 5],
    ["nothing of this editor arrived", [], 1],
  ])("is not when %s; the diagram is fetched then, and the next save counts from there", (_case, seqs, saved) => {
    const arrived = new ArrivedPatches();
    for (const seq of seqs) arrived.accept(from("a", seq));
    expect(arrived.haveAllOf({ id: "a", seq: saved })).toBe(false);
    arrived.accept(from("a", saved + 1));
    expect(arrived.haveAllOf({ id: "a", seq: saved + 1 })).toBe(true);
  });

  it("a save that does not say what it contains is never here already", () => {
    expect(new ArrivedPatches().haveAllOf(undefined)).toBe(false);
  });
});
