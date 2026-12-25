# Connecting an assistant

TellZM exposes a Model Context Protocol (MCP) server at `{{docs.mcpUrl}}` so you can connect Claude, ChatGPT, or another MCP-compatible client using OAuth 2.0 with PKCE — no API keys or shared secrets required.

## Before you connect

{{docs.planCondition}}**Workspace MCP Access**: in a team workspace, a workspace admin must enable **Enable MCP for this workspace** under **Settings → MCP Access**, and your workspace role must have the `use_mcp_tools` capability enabled under **Settings → Roles**. By default, **Owner**, **Admin**, **Supervisor**, and **Team Leader** have it enabled; **Member**, **Guest**, and new custom roles start disabled.

## Copy your MCP server URL

1. Open your workspace and go to **Settings → AI Assistants**.
2. Under **MCP server URL**, copy the URL shown (`{{docs.mcpUrl}}/<workspaceSlug>`).
3. *(Optional)* Before copying, choose a **Tool profile in URL**:
   - **None** (default): uses the plain URL and follows the tool profile you choose on the consent screen.
   - **Agent** (`?profile=agent`): lists only 4 dispatch tools (`whoami`, `query`, `batch`, `describe_tools`) for coding agents to reduce context overhead; reachable tools and permissions stay the same.
   - **Full** (`?profile=full`): lists the full tool catalogue.

## Connect from Claude (claude.ai)

1. Sign in to [claude.ai](https://claude.ai).
2. Click your avatar in the bottom-left corner and open **Settings → Integrations → Add custom integration** (or **Settings → Connectors**).
3. Paste your MCP server URL into the **Server URL** field and click **Continue**.
4. Sign in to TellZM if prompted, then complete the **Connect Claude to TellZM** consent screen (below).
5. In a chat, ask *"What workspace am I connected to?"* to confirm the connection.

## Connect from ChatGPT

1. Open ChatGPT and go to **Settings → Connectors → Add custom connector**.
2. Paste your MCP server URL and continue.
3. Complete the OAuth consent screen in TellZM.
4. Start a new conversation and verify the connector appears as connected.

> [!NOTE]
> Custom connectors in ChatGPT depend on your ChatGPT account and plan availability.

## Approve access on the consent screen

When your assistant redirects you to TellZM (`/oauth/authorize`):

1. **Check the destination host**: confirm the **Tokens will be sent to** host matches the assistant or tool you started from.
2. **Choose workspaces**: select which workspaces this connection can reach. Personal workspaces are hidden by default — tick **Personal** to include them. **Auto-include workspaces I create later** is off by default so newly created workspaces stay private unless you opt in.
3. **Choose a tool profile**: pick **Agent** (4 dispatch tools, suited for coding agents) or **Full** (lists every granted tool directly). Both profiles reach the same tools under the same permissions.
4. **Review permissions (scopes)**: toggle individual read and write scopes, or use **Grant all**, **Read-only**, or **Clear**.
5. Click **Approve** to return to your assistant.

The assistant always acts **as you**: it reaches the projects and tasks that you can open, and nothing else. For a project that is closed to you, it gets the same answer as for one that does not exist. If you are a guest, it can read and not change. See [Who can see a project](/docs/help/who-can-see-a-project).

## Manage or revoke a connection

Open **Settings → AI Assistants** and scroll to **Active connections**:

- **Inspect activity**: click **Activity** on a connection to view its recent tool calls, status, duration, and any error codes.
- **Change tool profile**: switch a connection between **Agent** and **Full** (takes effect the next time the assistant reconnects).
- **Revoke access**: click **Revoke** and confirm. Revocation takes effect immediately and the assistant's next tool call fails.

Workspace admins can also turn off **Enable MCP for this workspace** in **Settings → MCP Access** to block all MCP tool calls for the workspace without revoking existing connections.

## Custom MCP clients and n8n

For raw MCP endpoints, multi-workspace headers (`X-Tellzm-Workspace-Slug`), or n8n setup, see the [MCP server reference](/docs/mcp) and [n8n nodes](/docs/n8n).
