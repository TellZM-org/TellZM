import type { EditionPorts } from "../ports.js";
import { communityAuth } from "./auth.js";
import { communityCompanies } from "./companies.js";
import { communityDemo } from "./demo.js";
import { communityEntitlements } from "./entitlements.js";
import { communityPolicy } from "./policy.js";
import { communitySite } from "./site.js";
import { communityFiles } from "./files.js";

export const communityPorts: EditionPorts = {
  auth: communityAuth,
  companies: communityCompanies,
  entitlements: communityEntitlements,
  policy: communityPolicy,
  demo: communityDemo,
  site: communitySite,
  files: communityFiles,
};
