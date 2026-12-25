/**
 * Asks everything about a closed thing and about an invented one, and compares the answers (spec 086, FR-007). Used by
 * the closed-project.*authz.test.ts files.
 */
import { resetDb } from "../../__tests__/setup.js";
import { ask, type Assistant, type KeptRows, TOOLS } from "./closed-project-app.js";
import { inventedThings, type ExampleWorld, type Things } from "./closed-project-example-world.js";
import { callsOfTool, requestsFor } from "./closed-project-examples.js";
import type { FastifyInstance } from "fastify";

export type Name = "olaf" | "lena" | "gina" | "nils";
export type Result = { status: number; text: string };
export type Sent = { sent: string; refusal?: string; mixed?: true; send: () => Promise<Result> };

/** Whoever asks, with a project that is closed to them. */
const CLOSED_TO = [["lena", "c"], ["nils", "a"], ["gina", "b"]] as const;

/** Every call of a request ("GET /tasks/:taskId") or of a tool, by its name in the examples. A tool answers 200 or 400. */
export function callsAs(input: { app?: FastifyInstance; assistants?: Record<Name, Assistant>; w: ExampleWorld }) {
  const { app, assistants, w } = input;
  /** `rewrite` changes what is sent, as JSON. */
  return (name: string, person: Name, things: Things, rewrite: (json: string) => string = (json) => json): Sent[] => {
    const changed = <T,>(value: T): T => (value === undefined ? value : (JSON.parse(rewrite(JSON.stringify(value))) as T));
    const tool = TOOLS.find((one) => one.name === name);
    if (tool) {
      return changed(callsOfTool(tool, things, w, w[person])).map((args) => ({
        sent: JSON.stringify(args),
        send: async () => {
          const { ok, text } = await assistants![person].call(name, args);
          return { status: ok ? 200 : 400, text };
        },
      }));
    }
    return changed(requestsFor(name, things, w, w[person])).map((request) => ({
      sent: `${request.url} ${JSON.stringify(request.body) ?? ""}`,
      ...(request.refusal ? { refusal: request.refusal } : {}),
      ...(request.mixed ? { mixed: true as const } : {}),
      send: async () => {
        const { status, body } = await ask(app!, w[person], request);
        return { status, text: body };
      },
    }));
  };
}
export type CallsAs = ReturnType<typeof callsAs>;

/** The answer with the names of ids in place of the ids. */
function named({ status, text }: Result, things: Things): string {
  const ids = Object.entries(things).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 10);
  return `${status} ${ids.reduce((left, [name, id]) => left.replaceAll(id, `<${name}>`), text)}`;
}

type Case = { name: string; run: () => Promise<string | null> };

/**
 * What is wrong, by name: an answer that differs from the one for an invented id, or that `refused` does not take for a
 * refusal, or a table that changed. Everything is asked once and side by side, because nothing should change; only when
 * something did, one after the other, to find out what did it.
 */
export async function wrongRefusals(input: {
  names: readonly string[];
  w: ExampleWorld;
  kept: KeptRows;
  calls: CallsAs;
  refused?: (name: string, result: Result) => boolean;
}): Promise<Map<string, string[]>> {
  const { names, w, kept, calls, refused = () => true } = input;
  const wrong = new Map<string, string[]>();
  const note = (name: string, text: string): void => void wrong.set(name, [...(wrong.get(name) ?? []), text]);

  for (const [person, project] of CLOSED_TO) {
    const things = w[project];
    // A wiki stays in the list whatever its pages are, so its id is known.
    const invented = inventedThings(things, ["wikiId"]);
    const cases = names.flatMap((name): Case[] => {
      const others = calls(name, person, invented);
      return calls(name, person, things).map(({ sent, send }, i) => ({
        name,
        run: async () => {
          const answer = await send();
          const [closed, other] = [named(answer, things), named(await others[i]!.send(), invented)];
          if (closed !== other) return `${person}, ${sent}: ${closed} <> invented: ${other}`;
          return refused(name, answer) ? null : `${person}, ${sent}: ${closed}`;
        },
      }));
    });
    const waiting = [...cases];
    const work = async (): Promise<void> => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const problem = await next.run();
        if (problem) note(next.name, problem);
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    if ((await kept.changed()).length === 0) continue;

    await startAgain(kept);
    for (const { name, run } of cases) {
      await run();
      const changed = await kept.changed();
      if (changed.length === 0) continue;
      note(name, `${person} changed ${changed.join(", ")}`);
      await startAgain(kept);
    }
  }
  return wrong;
}

export async function startAgain(kept: KeptRows): Promise<void> {
  await resetDb();
  await kept.restore();
}

/** Which calls do not work, and why, each begun with the same rows. One that ends where its example says is fine. */
export async function failing(calls: readonly Sent[], kept: KeptRows): Promise<string[]> {
  const problems: string[] = [];
  for (const [i, { sent, refusal, send }] of calls.entries()) {
    if (i > 0) await startAgain(kept);
    const { status, text } = await send();
    if (refusal ? !text.includes(refusal) : status >= 300) problems.push(`${sent}: ${status} ${text}`);
  }
  return problems;
}
