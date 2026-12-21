# AI assistants (MCP)

TellZM exposes a Model Context Protocol (MCP) server at **`https://<your name>/mcp`** so Claude, ChatGPT, or another MCP client can work in your workspaces using OAuth — not shared API keys.

The built-in proxy forwards `/mcp` and OAuth paths to the API. You do not open a separate port for MCP.

## Connect an assistant

1. Sign in to TellZM and open a workspace.
2. Go to **Settings → AI Assistants**.
3. Copy the **MCP server URL** (`https://<your name>/mcp/<workspaceSlug>`).
4. In your assistant, add a custom MCP / connector integration and paste that URL.
5. Complete the **Connect … to TellZM** consent screen (workspaces, tool profile, permissions).

Step-by-step for common clients and how to revoke access: [Connecting an assistant](/docs/help/connecting-an-assistant).

Developers can read the [MCP server reference](/docs/mcp) for headers, OAuth and tool behaviour.

## Private network names

MCP and OAuth URLs use the same `DOMAIN` and `SCHEME` as the web app (`MCP_PUBLIC_ORIGIN` is derived in `compose.yaml`). For a name that only works on your LAN:

- `setup.sh` usually sets `CERTIFICATE=tls internal` so HTTPS works with a server-side certificate.
- Every device that runs the assistant must trust that certificate (or use a name and TLS setup your assistants accept).
- Assistants must reach `<your name>` from their network — the same as users reaching the web UI.

If assistants run outside your network, publish a name and ports they can reach, or use a VPN.

## Workspace access

In team workspaces, an admin may need to enable **Enable MCP for this workspace** under **Settings → MCP Access**, and your role needs the `use_mcp_tools` capability. Personal workspaces follow the same consent rules described in the help page.

## Related pages

- [Connecting an assistant](/docs/help/connecting-an-assistant)
- [Settings](/docs/self-hosting/settings)
