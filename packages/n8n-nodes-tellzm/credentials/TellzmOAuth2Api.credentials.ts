// Tellzm OAuth2 API credential. The user creates this credential in n8n and
// clicks "Sign in with OAuth2" — n8n initiates the standard OAuth + PKCE
// flow against tellzm.com, the user picks a workspace + scopes on the
// consent page, and the token round-trips back into the credential.
//
// No CLI step. No manual OAuth client registration. A single shared
// `client_id` is baked into the package; the platform side accepts any
// `<n8n-host>/rest/oauth2-credential/callback` URL as a valid redirect
// for this client (see OAuthClient.allowAnyN8nCallback).

import type {
  ICredentialTestRequest,
  ICredentialType,
  INodeProperties,
} from "n8n-workflow";
import { CLOUD_ADDRESS, CLOUD_ENDPOINTS } from "../nodes/Tellzm/helpers/tellzmUrls.js";

/**
 * The same rule as `endpointsFor`, as n8n expressions: n8n fills hidden fields by itself, without
 * running code of ours. The test compares both.
 */
function credentialExpression(source: "$self" | "$credentials", cloud: string, selfHosted: string): string {
  const address = `(${source}["tellzmAddress"] || "").trim().replace(/\\/+$/, "")`;
  return `={{ ["", "${CLOUD_ADDRESS}"].includes(${address}) ? "${cloud}" : ${selfHosted.replace("ADDRESS", address)} }}`;
}

const SHARED_CLIENT_ID = "mcp_n8n_tellzm_shared";

const SCOPE_DEFAULTS = [
  "tasks.read", "tasks.write",
  "projects.read", "projects.write",
  "routines.read", "routines.write",
  "base.read", "base.write",
  "reports.read", "reports.write",
  "pages.read", "pages.write",
  "forms.read", "forms.write",
  "calendar.read", "calendar.write",
  "apps.read", "apps.write",
  "teams.read", "teams.write",
  "diagrams.read", "diagrams.write",
  "audit.read",
].join(" ");

export class TellzmOAuth2Api implements ICredentialType {
  name = "tellzmOAuth2Api";
  extends = ["oAuth2Api"];
  displayName = "TellZM OAuth2 API";
  documentationUrl = "https://tellzm.com/docs/n8n/credentials";

  properties: INodeProperties[] = [
    {
      displayName: "TellZM address",
      name: "tellzmAddress",
      type: "string",
      default: CLOUD_ADDRESS,
      placeholder: "https://tellzm.example.com",
      description:
        "The address people open in the browser. Leave it as it is for the TellZM cloud; for a self-hosted TellZM, for example https://tellzm.example.com.",
    },
    {
      displayName: "Grant Type",
      name: "grantType",
      type: "hidden",
      default: "pkce",
    },
    {
      displayName: "Client ID",
      name: "clientId",
      type: "hidden",
      default: SHARED_CLIENT_ID,
    },
    {
      // PKCE public client — no secret required. Hidden so users don't see
      // an empty field they think they need to fill in.
      displayName: "Client Secret",
      name: "clientSecret",
      type: "hidden",
      default: "",
    },
    {
      displayName: "Authorization URL",
      name: "authUrl",
      type: "hidden",
      default: credentialExpression("$self", CLOUD_ENDPOINTS.authUrl, 'ADDRESS + "/oauth/authorize"'),
    },
    {
      displayName: "Access Token URL",
      name: "accessTokenUrl",
      type: "hidden",
      default: credentialExpression("$self", CLOUD_ENDPOINTS.accessTokenUrl, 'ADDRESS + "/api/oauth/token"'),
    },
    {
      displayName: "Scope",
      name: "scope",
      type: "string",
      default: SCOPE_DEFAULTS,
      description:
        "Space-separated scopes. Trim to limit what this credential can do. See https://tellzm.com/docs/n8n/credentials for the full scope list.",
    },
    {
      displayName: "Auth URI Query Parameters",
      name: "authQueryParameters",
      type: "hidden",
      default: credentialExpression(
        "$self",
        `resource=${encodeURIComponent(CLOUD_ENDPOINTS.resource)}`,
        '"resource=" + encodeURIComponent(ADDRESS + "/mcp")',
      ),
    },
    {
      displayName: "Authentication",
      name: "authentication",
      type: "hidden",
      default: "header",
    },
  ];

  // Test Connection probes /mcp/whoami; success returns workspace + scopes.
  test: ICredentialTestRequest = {
    request: {
      baseURL: credentialExpression("$credentials", CLOUD_ENDPOINTS.apiBase, 'ADDRESS + "/api"'),
      url: "/mcp/whoami",
      method: "GET",
    },
  };
}
