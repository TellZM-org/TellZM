/**
 * Spec 086, FR-008: see closed-project-naming.ts. A changing request marked "filtered" in project-content.ts has an
 * example in closed-project-names.ts, or a line below that says why it needs none.
 */
import { loadEdition } from "../../edition/load.js";
import { accessManifest } from "../../lib/access-manifest.js";
import { projectContentOfRoute } from "../../lib/project-content.js";
import { proveNaming } from "./closed-project-naming.js";
import { NAMING_REQUESTS, STAYING_REQUESTS } from "./closed-project-names.js";

await loadEdition();
const filtered = Object.keys(accessManifest()).filter((route) => projectContentOfRoute(route)?.[0] === "filtered");

proveNaming({
  filtered: filtered.filter((route) => !route.startsWith("GET ")),
  reading: filtered.filter((route) => route.startsWith("GET ")),
  naming: Object.keys(NAMING_REQUESTS),
  staying: Object.keys(STAYING_REQUESTS),
  others: [
    [/^\w+ \/(apps|app-templates)\//, "the app itself: its texts, people and order"],
    [/^\w+ \/whiteboards\/:\w+\/(folder|permissions|transfer)/, "boards of the library, outside every project"],
    [/^POST \/workspaces\/:workspaceId\/(whiteboards-library|diagrams-library|reports)$/, "makes a new thing outside every project"],
    [/^POST \/(reports\/:reportId\/(data|export\/csv)|workspaces\/:workspaceId\/pages\/search\/advanced)$/, "only reads: closed-project.leak.test.ts"],
    [/^\w+ \/reports\//, "stores what to count; each figure asks the rule when it is made and when it is read"],
    [/^\w+ \/workflows\/:workflowId\/(rules|approvals|runs|addresses)\//, "a switch or an address of the workflow, which stays in its list"],
    [/^\w+ \/integrations\/google\//, "Google Sheets is not set up in a test; it writes into tables"],
    [/^\w+ \/integrations\//, "names what another program sends, no project"],
    [/^\w+ \/webhook-(endpoints|subscriptions)/, "each delivery is asked when it is made: closed-project.live.leak.test.ts"],
    [/^POST \/templates\//, "makes a new project from a plan"],
    [/^\w+ \/notifications\//, "the caller's own"],
    [/^\w+ \/workspaces\/:workspaceId\/members\//, "a person; only their open invitation names projects, and the list of members shows it"],
    [/^\w+ \/system-tables\//, "always refused: read only"],
    [/^\w+ \/base-(records|tables)\//, "the values of an entry of a table"],
    [/^\w+ \/spaces\/:spaceId\/entries/, "the entry itself"],
    [/^POST \/workspaces\/:workspaceId\/pages\/import$/, "not built yet"],
    [/^\w+ \/page-templates\//, "a template is a copy without a project"],
    [/^DELETE \/portals\/:portalId\/guests\/:guestId$/, "a visitor of a portal, which stays in its list"],
    [/^POST \/forms\/public\//, "the answers of a stranger"],
    [/^\w+ \/form-process-instances\//, "a step of a run, which stays in its list"],
  ],
});
