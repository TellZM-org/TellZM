/** closed-project.names.authz.test.ts for the assistant (spec 086, FR-008). */
import { projectContentOfTool } from "../../lib/project-content.js";
import { TOOLS } from "./closed-project-app.js";
import { proveNaming } from "./closed-project-naming.js";
import { NAMING_TOOLS, STAYING_TOOLS } from "./closed-project-names.js";

const filtered = TOOLS.filter(({ name }) => projectContentOfTool(name)?.[0] === "filtered");
const writes = ({ requiredScope }: (typeof TOOLS)[number]): boolean => requiredScope?.endsWith(".write") ?? false;

proveNaming({
  filtered: filtered.filter(writes).map(({ name }) => name),
  reading: filtered.filter((tool) => !writes(tool)).map(({ name }) => name),
  naming: Object.keys(NAMING_TOOLS),
  staying: Object.keys(STAYING_TOOLS),
  others: [
    [/_base_record$|^bulk_records$|_space_entry$/, "the values of an entry of a table"],
    [/_report(_widget)?$/, "stores what to count; each figure asks the rule when it is made and when it is read"],
    [/form_process/, "a step of a run, which stays in its list"],
    [/^(update_app|update_app_component|reorder_app_components|create_app_instance|install_app_template)$/, "the app itself: its texts and order"],
    [/^move_whiteboard_to_folder$|_library(_whiteboard_permissions?)?$/, "boards of the library, outside every project"],
  ],
});
