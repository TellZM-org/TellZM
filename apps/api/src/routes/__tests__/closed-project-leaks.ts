/**
 * What closed-project.leak.test.ts proves for requests and closed-project.tools.leak.test.ts for assistant tools (spec
 * 086, SC-001): asks everything that only reads, as the owner and as three people who cannot open some projects, before
 * and after a busy day in the closed projects. Everything is asked once; the tests then look at the answers.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { busyDay, exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { tracesOf } from "./closed-project-traces.js";

const LIMITED = ["lena", "gina", "nils"] as const;
export type Name = "olaf" | (typeof LIMITED)[number];

/** `asked` is all that the person sent. */
export type Call = { asked: string; ask: () => Promise<{ ok: boolean; body: string }> };
type Answered = { asked: string; ok: boolean; body: string };
type Answers = Record<Name, Map<string, Answered[]>>;

type Lines = readonly (readonly [pattern: string, reason: string])[];
export type Reasons = {
  /** Shows a closed thing to everybody on purpose. */
  onPurpose?: Lines;
  /** Settings that name what they use by its id, so that they can be saved again. The id stands there without a name and opens nothing. */
  bareIds?: readonly (readonly [pattern: string, key: string, reason: string])[];
  /** Has more entries after a busy day: they stay, without content. */
  growing?: Lines;
  /** Refuses the owner of the workspace too, in a test. */
  refused?: Lines;
  /** Marked "filtered", but the example holds nothing of a project. */
  nothingClosed?: Lines;
  /** Holds only what the caller made, took or was given, or hides more than the closed part. With " as gina": only for her. */
  onlyOwn?: Lines;
};

const fits = (name: string, pattern: string): boolean => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** Without times and the counter of the test's own calls, and with every list in one order: many come without one. */
function steady(body: string): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted).sort((a, b) => ((JSON.stringify(a) ?? "") < (JSON.stringify(b) ?? "") ? -1 : 1));
    if (typeof value === "string") return value.split("\n").sort().join("\n");
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, inside]) => [key, key === "requestCount" ? "-" : sorted(inside)]));
  };
  const text = body.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "time");
  try {
    return JSON.stringify(sorted(JSON.parse(text)));
  } catch {
    return text;
  }
}

/** What differs first, with a little of what stands around it. */
function difference(one: string, other: string): string | null {
  if (one === other) return null;
  const at = [...one].findIndex((letter, index) => letter !== other[index]);
  const part = (text: string): string => text.slice(Math.max(0, at - 80), at + 40);
  return `${part(one)} <> ${part(other)}`;
}

export function proveNoLeaks(input: {
  /** All requests or tools, with the value of project-content.ts. */
  names: ReadonlyMap<string, string>;
  reasons: Reasons;
  /** Runs before the first question. */
  prepare: (w: ExampleWorld) => Promise<void>;
  /** Throws when an id has no example. */
  callsFor: (w: ExampleWorld, person: Name, name: string) => Call[];
}): void {
  const { reasons } = input;
  const isIn = (lines: Lines | undefined, name: string): boolean => (lines ?? []).some(([pattern]) => fits(name, pattern));
  const all = [...input.names.keys()];
  const answering = all.filter((name) => !isIn(reasons.refused, name));

  let w: ExampleWorld;
  let before: Answers;
  let after: Answers;

  async function askAll(person: Name): Promise<Map<string, Answered[]>> {
    const answers = new Map<string, Answered[]>();
    const waiting: (() => Promise<void>)[] = [];
    for (const name of all) {
      let calls: Call[];
      try {
        calls = input.callsFor(w, person, name);
      } catch (missing) {
        // Read by the test "the owner gets an answer".
        calls = [{ asked: "", ask: async () => ({ ok: false, body: String(missing) }) }];
      }
      const answered = calls.map(({ asked }): Answered => ({ asked, ok: false, body: "" }));
      answers.set(name, answered);
      waiting.push(...calls.map(({ ask }, i) => async () => void Object.assign(answered[i]!, await ask())));
    }
    const work = async (): Promise<void> => {
      for (let next = waiting.shift(); next; next = waiting.shift()) await next();
    };
    await Promise.all(Array.from({ length: 6 }, work));
    return answers;
  }
  // One person after the other: the test's sign-in is one for the whole app.
  const askEverybody = async (): Promise<Answers> => ({ olaf: await askAll("olaf"), lena: await askAll("lena"), gina: await askAll("gina"), nils: await askAll("nils") });

  beforeAll(async () => {
    w = await exampleWorld();
    await input.prepare(w);
    before = await askEverybody();
    await busyDay(w);
    after = await askEverybody();
  }, 120_000);

  /** The answer without the ids that may stand in it. */
  const searched = (name: string, body: string): string =>
    (reasons.bareIds ?? [])
      .filter(([pattern]) => fits(name, pattern))
      .reduce((text, [, key]) => text.replace(new RegExp(`("${key}": ?")[a-z0-9]+`, "g"), "$1-"), body);

  describe("no answer shows a closed project", () => {
    it.each(all.filter((name) => !isIn(reasons.onPurpose, name)))("%s", (name) => {
      const found = LIMITED.flatMap((person) =>
        [before, after].flatMap((answers) =>
          answers[person].get(name)!.flatMap(({ asked, body }) => tracesOf(w, person, searched(name, body), asked).map((trace) => `${person}, ${asked}: ${trace}`)),
        ),
      );
      expect(found).toEqual([]);
    });
  });

  describe("more work in a closed project changes no answer, no figure and no total", () => {
    it.each(answering.filter((name) => !isIn(reasons.onPurpose, name) && !isIn(reasons.growing, name)))("%s", (name) => {
      const changed = LIMITED.flatMap((person) =>
        before[person].get(name)!.flatMap((call, i) => {
          const other = difference(`${call.ok} ${steady(call.body)}`, `${after[person].get(name)![i]!.ok} ${steady(after[person].get(name)![i]!.body)}`);
          return other ? [`${person}, ${call.asked}: ${other}`] : [];
        }),
      );
      expect(changed).toEqual([]);
    });
  });

  describe("the examples prove something", () => {
    it.each(answering)("%s: the owner gets an answer", (name) => {
      const answers = before.olaf.get(name)!;
      expect(answers.filter(({ ok }) => ok), answers[0]?.body).not.toEqual([]);
    });

    it.each(answering.filter((name) => ["filtered", "open", "task", "page"].includes(input.names.get(name)!) && !isIn(reasons.nothingClosed, name)))(
      "%s: the owner sees what the others do not",
      (name) => {
        const more = before.olaf.get(name)!.filter(({ ok, body, asked }) => ok && tracesOf(w, "gina", body, asked).length > 0);
        const refused = LIMITED.flatMap((person) => before[person].get(name)!).filter(({ ok }) => !ok);
        expect(more.length + refused.length).toBeGreaterThan(0);
      },
    );

    it("shows Lena and Gina what is open to them, so that nothing passes by being empty", () => {
      const empty = new Set<string>();
      for (const name of answering.filter((one) => !isIn(reasons.onlyOwn, one))) {
        for (const { ok, body, asked } of before.olaf.get(name)!) {
          if (!ok || !body.includes("ZZOPEN")) continue;
          for (const person of ["lena", "gina"] as const) {
            const theirs = before[person].get(name)!.find((one) => one.asked === asked);
            const asPerson = `${name} as ${person}`;
            if (theirs?.ok && !theirs.body.includes("ZZOPEN") && !isIn(reasons.onlyOwn, asPerson)) empty.add(asPerson);
          }
        }
      }
      expect([...empty]).toEqual([]);
    });

    it("has no reason that fits nothing, and none for a refusal that is gone", () => {
      const answered = all.filter((name) => isIn(reasons.refused, name) && before.olaf.get(name)!.some(({ ok }) => ok));
      expect(answered).toEqual([]);
      // The public copy has not all routes; the full one checks that every reason still fits something.
      if (!HAS_CLOUD_TREE) return;
      const patterns = Object.values(reasons).flatMap((lines) => lines.map(([pattern]) => pattern.replace(/ as \w+$/, "")));
      expect(patterns.filter((pattern) => !all.some((name) => fits(name, pattern)))).toEqual([]);
    });
  });
}
