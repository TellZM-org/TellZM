import { z } from "zod";

// Admin endpoint for registering OAuthClient rows, used by the
// @axon/register-oauth-client CLI. Since hotfix 078 (H6) the route requires a
// platform admin signed in interactively; workspace owners can no longer
// self-register a client (anyone can create a workspace and own it).
// See feature 060 Decision 12 for the original design.

export const RegisterOAuthClientSchema = z.object({
  name: z.string().min(1).max(200),
  redirectUris: z
    .array(z.string().url())
    .min(1, "At least one redirect URI is required")
    .max(5, "At most 5 redirect URIs are allowed"),
  isPublic: z.boolean().default(true),
});

export type RegisterOAuthClientInput = z.input<typeof RegisterOAuthClientSchema>;

export type OAuthClientRegisteredDTO = {
  clientId: string;
  clientSecret?: string;
  name: string;
  redirectUris: string[];
  isPublic: boolean;
  createdAt: string;
};
