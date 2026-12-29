/** Spec 088, net 4: see no-right-proof.ts. A changing request that touches project content has a line in no-right-doors.ts. */
import { vi } from "vitest";
import { ACCESS_MANIFEST } from "../../lib/access-manifest.js";
import { projectContentOfRoute } from "../../lib/project-content.js";
import { REQUESTS } from "./closed-project-examples.js";
import { NAMING_REQUESTS, STAYING_REQUESTS } from "./closed-project-names.js";
import { DOORS_OF_ROUTES } from "./no-right-doors.js";
import { proveDoors } from "./no-right-proof.js";

// Read once, when the file storage is loaded.
vi.hoisted(() => {
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-no-right-${process.pid}`;
});

const contentOf = (route: string) => projectContentOfRoute(route)?.[0] ?? "no";

proveDoors({
  doors: Object.keys(ACCESS_MANIFEST).filter((route) => !route.startsWith("GET ") && contentOf(route) !== "no"),
  lines: DOORS_OF_ROUTES,
  // The ids in the address are enough for a part of a project; the others need an example.
  hasExample: (route) => ["open", "task", "page"].includes(contentOf(route)) || route in REQUESTS || route in NAMING_REQUESTS || route in STAYING_REQUESTS,
});
