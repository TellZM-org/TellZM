/**
 * Who writes records of tables (spec 088). A table can be the one behind a space, where the role in the space decides,
 * so every file that writes a record stands below: the number of places, and the function that asks the role, or the
 * reason why none is asked. A write is `.baseRecord.create|update|…(` on any client, or a call of `createRecord`,
 * `patchRecord` and the others of base-record.service.ts, which ask nobody themselves. The test fails on a new file, on
 * a number that changed, and on a line that writes nothing any more.
 *
 * A person asks with `spaceWriteRefusal` or `spaceRecordWriteRefusal`; what writes by itself asks its maker with
 * `makerRefusal` (services/space/maker-right.service.ts).
 */
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const DEV = "script for developers";
const GTD = "the person's own list, never the table of a space";

/** `asks`: these words stand in the file. `because`: nobody is asked there, and why. */
type Writer = { places: number } & ({ asks: string[] } | { because: string });

const WRITERS: Record<string, Writer> = {
  // People, through a route, a page or the assistant.
  "routes/base-records.route.ts": { places: 5, asks: ["requireRecordAccess"] },
  "routes/spaces.route.ts": { places: 3, asks: ["refuseWrite"] },
  "services/mcp/tools/base.tools.ts": { places: 5, asks: ["assertTableWrite"] },
  "services/mcp/tools/spaces.tools.ts": { places: 3, asks: ["assertSpaceWrite"] },
  "services/mcp/tools/space-media.tools.ts": { places: 1, asks: ["assertTableWrite"] },
  "services/page/page-button.service.ts": { places: 1, asks: ["spaceRecordWriteRefusal"] },
  // Makers of something that writes by itself.
  "services/data-table-api/data-table-api-write.service.ts": { places: 3, asks: ["makerRefusal"] },
  "services/base/base-form-view.service.ts": { places: 3, asks: ["makerRefusal"] },
  "services/form-automation.service.ts": { places: 2, asks: ["makerRefusal"] },
  "services/page/page-form.service.ts": { places: 2, asks: ["makerRefusal", "spaceWriteRefusal"] },
  "services/page/page-template-action.service.ts": { places: 2, asks: ["spaceWriteRefusal"] },
  "services/form-process/engine.service.ts": { places: 2, asks: ["makerRefusal"] },
  "services/google-sheets/pull.service.ts": { places: 3, asks: ["makerRefusal"] },
  "lib/integration/field-mapper.ts": { places: 4, asks: ["makerRefusal"] },
  "lib/workflow/actions/record-create.ts": { places: 1, asks: ["tableWriteAccess"] },
  "lib/workflow/actions/record-update.ts": { places: 1, asks: ["tableWriteAccess", "spaceWriteRefusal"] },
  "lib/workflow/actions/space-entry-set-field.ts": { places: 1, asks: ["checkSpaceAccess", "spaceWriteRefusal"] },
  // Nobody is asked here.
  "services/base/base-record.service.ts": { places: 15, because: "the writes themselves: each caller stands in this list" },
  "services/base/base-field.service.ts": { places: 1, because: "values follow the new type of their column; changing it asks for a manager" },
  "services/base/base-table.service.ts": { places: 2, because: "records go into the bin and back with their table" },
  "services/form.service.ts": { places: 5, because: "a form's own table of answers, never the one of a space" },
  "services/gtd.service.ts": { places: 1, because: GTD },
  "services/mcp/tools/gtd.tools.ts": { places: 4, because: GTD },
  "lib/workflow/action-executor.ts": { places: 1, because: "only wires of apps run here, and this action has no line in their table, so it is refused at the save and at the run" },
  "services/workspace-duplication/cloners/tables.cloner.ts": { places: 1, because: "copy of a workspace: the right is asked for the whole copy" },
  "workers/soft-delete-purge.worker.ts": { places: 1, because: "removes for good what lies in the bin" },
  "cloud/demo/services/seed-workspace.ts": { places: 2, because: "makes the demo" },
  "scripts/seed-authz-pair.ts": { places: 1, because: DEV },
  "scripts/backfill-space-status-lifecycle.ts": { places: 1, because: DEV },
  "scripts/test-mode-switching.ts": { places: 11, because: DEV },
};

const WRITE = new RegExp(
  "\\.baseRecord\\s*\\.\\s*(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\\s*\\(" +
    "|(?<!function )\\b(?:createRecord|patchRecord|deleteRecord|restoreRecord|upsertRecord|bulkOperate)\\s*\\(",
  "g",
);

const sources = new Map<string, string>();
(function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (name.endsWith(".ts")) sources.set(path.relative(SRC, full).split(path.sep).join("/"), readFileSync(full, "utf8"));
  }
})(SRC);

it("every writer of records is known, with who is asked", () => {
  const problems: string[] = [];
  for (const [file, text] of sources) {
    const places = (text.match(WRITE) ?? []).length;
    const known = WRITERS[file];
    if (places !== (known?.places ?? 0)) problems.push(`${file}: ${places} place(s), the list says ${known?.places ?? 0}`);
    if (known && "asks" in known) {
      for (const question of known.asks) if (!text.includes(question)) problems.push(`${file}: does not ask ${question}`);
    }
  }
  for (const file of Object.keys(WRITERS)) {
    // The published copy has neither the folders of an edition nor every script.
    if (HAS_CLOUD_TREE && !sources.has(file)) problems.push(`${file}: does not exist`);
  }
  expect(problems).toEqual([]);
});

it("is not raw SQL", () => {
  const raw = /(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+"BaseRecord"/;
  expect([...sources].filter(([, text]) => raw.test(text)).map(([file]) => file)).toEqual([]);
});

it("a form becomes public in one place, publishForm", () => {
  const places = [...sources].flatMap(([file, text]) => (text.match(/requiresAuth["'\]]*\s*[:=]\s*false/g) ?? []).map(() => file));
  expect(places).toEqual(["services/base/base-view.service.ts"]);
  const view = sources.get("services/base/base-view.service.ts")!;
  const publish = view.slice(view.indexOf("export async function publishForm("));
  expect(publish.slice(0, publish.indexOf("\n}\n"))).toContain("requiresAuth = false");
});
