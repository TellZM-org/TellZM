# @axon/mcp-cli

Stdio bridge for the Axon remote MCP server. Lets Claude Desktop (and any
other stdio-only MCP client) talk to Axon as if it were a local process —
the CLI forwards every JSON-RPC message over HTTPS to `mcp.tellzm.com`
with the user's OAuth-issued Bearer token.

## Install

From the monorepo root:

```bash
npm install -g @axon/mcp-cli
# or, from this package:
npm run build && npm link
```

## Usage

### One-time setup

```bash
axon-mcp connect
```

This opens your browser to the Axon OAuth consent screen, captures the
callback on a local loopback port, exchanges the code for tokens, and
saves them to `~/.config/axon-mcp/connection.json` (chmod 600).

By default the CLI talks to `https://mcp.tellzm.com`. Override with:

```bash
axon-mcp connect --url https://tellzm.example.com/mcp
# or
AXON_MCP_URL=https://tellzm.example.com/mcp axon-mcp connect
```

### Run as a stdio MCP server

Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "axon": {
      "command": "axon-mcp",
      "args": ["serve"]
    }
  }
}
```

On every incoming JSON-RPC message, the CLI forwards it to
`POST https://mcp.tellzm.com/` and writes the response back to stdout.
Access tokens are refreshed automatically when they're within 60 seconds
of expiry; a 401 from the server triggers one refresh retry before the
error is propagated upstream.

## What's running where

```
┌──────────────────┐       stdio        ┌────────────┐       HTTPS/Bearer       ┌──────────────────────┐
│  Claude Desktop  │ <───────JSON-RPC──>│  axon-mcp  │ <──────POST / ─────────> │  mcp.tellzm.com MCP  │
└──────────────────┘                    └────────────┘                          └──────────────────────┘
```

The CLI is a thin proxy — every tool call, scope check, rate limit,
audit record, and permission enforcement happens on the Axon server.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `No connection found. Run axon-mcp connect first.` | You never completed the OAuth flow. Run `axon-mcp connect`. |
| `Token refresh failed` | Your refresh token was revoked (either from the Axon UI or because it expired after 90 days). Re-run `axon-mcp connect`. |
| Claude Desktop says "server not responding" | Make sure `axon-mcp` is on your PATH and your config points at it. Check `which axon-mcp`. |
| OAuth callback times out | The local loopback server binds to `127.0.0.1` on a random port. If a firewall blocks it, use the Claude Desktop remote integration directly instead: `https://mcp.tellzm.com`. |

## Storage

- `~/.config/axon-mcp/connection.json` — the only file this CLI writes.
  Contains your plaintext access + refresh tokens, `0600` permissions.
  Delete it to force re-auth on next `connect`.
