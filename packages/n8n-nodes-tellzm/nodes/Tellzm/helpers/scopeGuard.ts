// Fail-fast scope check. Avoids hitting the API at all when the credential
// doesn't carry the required scope — the user gets an actionable n8n error
// before the network round-trip.

import type { IExecuteFunctions, IHookFunctions, ILoadOptionsFunctions } from "n8n-workflow";
import { NodeOperationError } from "n8n-workflow";

type Ctx = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;

/**
 * Read the granted scope set from the active credential and throw if the
 * required scope isn't there. Called by every action handler before its
 * apiRequest invocation.
 *
 * Scopes are stored as a space-separated string on the credential (n8n's
 * default oauth2Api format), so we tokenize before checking.
 */
export async function assertScope(this: Ctx, required: string): Promise<void> {
  const creds = (await this.getCredentials("tellzmOAuth2Api")) as { scope?: string };
  const granted = new Set((creds.scope ?? "").split(/\s+/).filter(Boolean));
  if (!granted.has(required)) {
    throw new NodeOperationError(
      this.getNode(),
      `This operation requires the "${required}" scope, but the credential doesn't have it.`,
      {
        description:
          "Edit the Axon OAuth2 API credential, add the missing scope to the Scope field, and reconnect.",
      },
    );
  }
}
