# MCP server

TellZM exposes a [Model Context Protocol](https://modelcontextprotocol.io/) server at `{{docs.mcpUrl}}` so AI assistants like Claude can act on your workspaces directly. The same surface powers the `n8n-nodes-tellzm` community package.

## What you get

- 300+ tools across Tasks, Projects, Forms, Pages, Data Tables, Calendars, Routines, Spaces, Apps, Diagrams, Reports, and the MCP catalog itself
- OAuth 2.0 + PKCE authentication
- Per-credential rate limiting (600 req/min sliding window)
- Multi-workspace policy: include or exclude specific workspaces, decide whether future workspaces are auto-included
- HMAC-signed outbound webhooks for event triggers

## Endpoints

| Endpoint | What it does |
|---|---|
| `{{docs.appUrl}}/oauth/authorize` | OAuth 2.0 authorization (browser flow) |
| `{{docs.apiUrl}}/oauth/token` | Token exchange + refresh |
| `{{docs.mcpEndpoint}}` | The MCP JSON-RPC surface |
| `{{docs.apiUrl}}/mcp/whoami` | Returns your credential's workspace list + scopes |
| `{{docs.apiUrl}}/mcp/catalog` | Public list of every available tool module |
| `{{docs.mcpMetadataUrl}}` | OAuth metadata (RFC 9728) |

## Connecting from Claude

In Claude's Settings → Connectors, add a new MCP connector pointed at `{{docs.mcpUrl}}`. Claude walks the user through the same OAuth + consent flow described in [n8n credentials](/docs/n8n/credentials).

## Connecting from your own client

The server speaks standard MCP over Streamable HTTP. Use the official MCP SDKs ([TypeScript](https://github.com/modelcontextprotocol/typescript-sdk), [Python](https://github.com/modelcontextprotocol/python-sdk)). After completing the OAuth handshake, point a `StreamableHTTPClientTransport` at `{{docs.mcpEndpoint}}` and pass the access token as `Authorization: Bearer <token>`.

## Multi-workspace requests

Pass the target workspace's slug in the request header:

```http
X-Tellzm-Workspace-Slug: acme
```

The server validates the slug against your credential's authorized list. If you omit the header, requests run against the credential's default workspace.
