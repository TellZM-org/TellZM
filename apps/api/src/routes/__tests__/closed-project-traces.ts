/** Finds what a person must never read, in an answer, a live event, a notification or an email (spec 086, SC-001). */
import type { ExampleWorld } from "./closed-project-example-world.js";

/** The word with a little of what stands around it. */
function around(text: string, word: string): string {
  const at = text.toLowerCase().indexOf(word.toLowerCase());
  return `${word} in ...${text.slice(Math.max(0, at - 70), at + word.length + 30)}...`;
}

const holds = (value: unknown, word: string): boolean => (JSON.stringify(value) ?? "").includes(word);

/** The entries that hold `word`: those of the innermost list, or `entry` itself when the word stands outside its lists. */
function entriesWith(entry: unknown, word: string): unknown[] {
  const lists: unknown[][] = [];
  const outside = JSON.stringify(entry, (_key, value: unknown) => {
    if (!Array.isArray(value)) return value;
    lists.push(value);
    return null;
  });
  const inside = lists.flat().filter((part) => holds(part, word)).flatMap((part) => entriesWith(part, word));
  return outside.includes(word) ? [entry, ...inside] : inside;
}

/**
 * What `text` tells `name` about closed projects. `asked` is what the person sent: their own words may come back.
 *
 * Lena may read the name and the ids of B, but only in an entry that is about her task.
 */
export function tracesOf(w: ExampleWorld, name: "lena" | "gina" | "nils", text: string, asked = ""): string[] {
  const ofB = [w.b.projectId, w.b.sectionId, w.b.fieldId];
  const herTask = ["ZZTASK", w.assignedId, w.assignedChildId, w.assignedGrandchildId];
  const never = ["ZZCLOSED", ...w.closedIds];
  if (name !== "lena") never.push("ZZBUDGET", ...ofB, ...herTask);
  if (name === "nils") never.push("ZZOPEN");
  const lower = text.toLowerCase();
  const found = never.filter((word) => !asked.includes(word) && lower.includes(word.toLowerCase())).map((word) => around(text, word));
  if (name !== "lena") return found;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text.split("\n").map((line) => ({ line }));
  }
  const alone = (word: string): boolean => entriesWith(parsed, word).some((entry) => !herTask.some((own) => holds(entry, own)));
  for (const word of ["ZZBUDGET", ...ofB]) {
    if (!asked.includes(word) && text.includes(word) && alone(word)) found.push(`without her task: ${around(text, word)}`);
  }
  return found;
}
