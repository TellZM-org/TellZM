/**
 * Spec 086, FR-020: a new way to the content of projects cannot be added without a decision about "View Projects".
 *
 * Found are reads of the tables below (Prisma and raw SQL) and relations to a project, task, section or page that are
 * read along with another row. Each file stands in `project-readers.ts` with the number of places and how it asks the
 * rule. After a change of a file: check that the new place asks too, then correct the number.
 */
import { describe, expect, it } from "vitest";
import { PROJECT_READERS } from "./project-readers.js";
import { countInSources, differences } from "./scan.js";

const TABLES =
  "project|projectMember|projectView|projectLink|section|task|taskLink|taskTag|taskWatcher|checklistItem|comment|attachment|timeEntry|" +
  "recurringRule|customField|customFieldValue|activityLog|processTemplate|processErrorLog|page|pageBlock|pageComment|pageVersion";
const SQL_TABLES = TABLES.split("|").map((t) => t[0]!.toUpperCase() + t.slice(1)).join("|");
const READ = new RegExp(
  [
    `\\.(?:${TABLES})\\s*\\.\\s*(?:findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|aggregate|groupBy)\\s*\\(`,
    `(?:FROM|JOIN)\\s+"(?:${SQL_TABLES})"`,
    `\\b(?:project|projects|task|tasks|section|page|pages)\\s*:\\s*\\{\\s*(?:select|include)\\b`,
  ].join("|"),
  "g",
);

describe("files that read the content of projects", () => {
  const found = countInSources(READ, (file) => file.startsWith("services/project-access/"));

  it("all stand in the list, with the right number of places", () => {
    expect(differences(found, PROJECT_READERS)).toEqual([]);
  });

  it("say how they ask the rule", () => {
    const vague = Object.entries(PROJECT_READERS).filter(([, [, how]]) => !/^(asks|caller|system)(: .{8,})?$/.test(how) || /^(system|caller)$/.test(how));
    expect(vague.map(([file]) => file)).toEqual([]);
  });
});
