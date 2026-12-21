#!/usr/bin/env node
/**
 * axon-mcp — local stdio bridge for the Axon remote MCP server.
 *
 * Two commands:
 *
 *   axon-mcp connect [--url https://mcp.tellzm.com]
 *     Run the OAuth 2.0 + PKCE flow via a local loopback callback.
 *     Saves the resulting tokens to ~/.config/axon-mcp/connection.json.
 *
 *   axon-mcp serve
 *     Run as a stdio MCP server: reads JSON-RPC lines from stdin,
 *     forwards each one to the remote /mcp endpoint with the stored
 *     Bearer token, and writes responses to stdout. Refreshes tokens
 *     automatically when the access token expires.
 *
 * This is a thin proxy — the Axon remote server does all the real
 * work (initialize, tools/list, tools/call, auth, rate limiting).
 */
import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { exec } from "node:child_process";
import { stdin, stdout, stderr, exit, argv, env } from "node:process";
import { createInterface } from "node:readline";

const CONFIG_DIR = join(homedir(), ".config", "axon-mcp");
const CONFIG_FILE = join(CONFIG_DIR, "connection.json");
const DEFAULT_URL = "https://mcp.tellzm.com";

type StoredConnection = {
  serverUrl: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // ms epoch
  scopes: string[];
};

function loadConnection(): StoredConnection | null {
  if (!existsSync(CONFIG_FILE)) return null;
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as StoredConnection;
  } catch {
    return null;
  }
}

function saveConnection(conn: StoredConnection): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
  writeFileSync(CONFIG_FILE, JSON.stringify(conn, null, 2), { mode: 0o600 });
}

// ─── OAuth: PKCE helpers ────────────────────────────────────────

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? `open "${url}"`
      : process.platform === "win32"
        ? `start "" "${url}"`
        : `xdg-open "${url}"`;
  exec(cmd, () => undefined);
}

// ─── connect command ───────────────────────────────────────────

async function cmdConnect(serverUrl: string): Promise<void> {
  stderr.write(`Axon MCP — connecting to ${serverUrl}\n`);

  // 1. Dynamic client registration
  stderr.write("Registering local client…\n");
  const registerResp = await fetch(`${serverUrl}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "axon-mcp CLI",
      redirect_uris: ["http://127.0.0.1:0/callback"], // placeholder, replaced below
      token_endpoint_auth_method: "none",
    }),
  });
  if (!registerResp.ok) {
    stderr.write(`register failed: ${registerResp.status} ${await registerResp.text()}\n`);
    exit(1);
  }
  const registered = (await registerResp.json()) as { client_id: string };

  // 2. Local loopback server to catch the redirect
  const state = base64url(randomBytes(16));
  const { verifier, challenge } = pkcePair();

  const capture = new Promise<{ code: string; state: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404);
        res.end();
        return;
      }
      const code = url.searchParams.get("code");
      const returnedState = url.searchParams.get("state");
      const err = url.searchParams.get("error");
      if (err) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          `<html><body><h2>Authorization failed</h2><p>${err}</p><p>You can close this tab.</p></body></html>`,
        );
        server.close();
        reject(new Error(err));
        return;
      }
      if (!code || !returnedState || returnedState !== state) {
        res.writeHead(400, { "content-type": "text/html" });
        res.end("<html><body>Invalid callback</body></html>");
        server.close();
        reject(new Error("invalid callback"));
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        "<html><body><h2>Connected to Axon ✓</h2><p>You can close this tab and return to your terminal.</p></body></html>",
      );
      server.close();
      resolve({ code, state: returnedState });
    });
    server.listen(0, "127.0.0.1");
    server.on("listening", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind loopback"));
        return;
      }
      const redirectUri = `http://127.0.0.1:${addr.port}/callback`;

      // 3. Re-register with the ACTUAL redirect URI
      void fetch(`${serverUrl}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "axon-mcp CLI",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
        }),
      })
        .then((r) => r.json() as Promise<{ client_id: string }>)
        .then((reg) => {
          (registered as { client_id: string }).client_id = reg.client_id;
          const authorizeUrl = new URL(`${serverUrl}/oauth/authorize`);
          authorizeUrl.searchParams.set("response_type", "code");
          authorizeUrl.searchParams.set("client_id", reg.client_id);
          authorizeUrl.searchParams.set("redirect_uri", redirectUri);
          authorizeUrl.searchParams.set(
            "scope",
            "tasks.read tasks.write projects.read projects.write routines.read routines.write datapoints.read datapoints.write",
          );
          authorizeUrl.searchParams.set("state", state);
          authorizeUrl.searchParams.set("code_challenge", challenge);
          authorizeUrl.searchParams.set("code_challenge_method", "S256");
          stderr.write(`\nOpening browser for authorization.\nIf it doesn't open, visit:\n  ${authorizeUrl.toString()}\n\n`);
          openBrowser(authorizeUrl.toString());
        })
        .catch((e) => reject(e));
    });
  });

  const { code } = await capture;
  stderr.write("Authorization code received, exchanging for tokens…\n");

  // 4. Token exchange
  const tokenResp = await fetch(`${serverUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: registered.client_id,
      redirect_uri: `http://127.0.0.1:${new URL(`${serverUrl}/oauth/token`).port || "0"}/callback`,
      code_verifier: verifier,
    }).toString(),
  });
  if (!tokenResp.ok) {
    stderr.write(`token exchange failed: ${tokenResp.status} ${await tokenResp.text()}\n`);
    exit(1);
  }
  const tokens = (await tokenResp.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    scope: string;
  };

  const conn: StoredConnection = {
    serverUrl,
    clientId: registered.client_id,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    scopes: tokens.scope.split(" ").filter(Boolean),
  };
  saveConnection(conn);
  stderr.write(`\n✓ Saved connection to ${CONFIG_FILE}\n`);
  stderr.write(`  Scopes: ${conn.scopes.join(", ")}\n\n`);
  stderr.write("Add this to your Claude Desktop config:\n\n");
  stderr.write(JSON.stringify(
    { mcpServers: { axon: { command: "axon-mcp", args: ["serve"] } } },
    null,
    2,
  ));
  stderr.write("\n");
  exit(0);
}

// ─── serve command ─────────────────────────────────────────────

async function refreshTokens(conn: StoredConnection): Promise<StoredConnection> {
  const resp = await fetch(`${conn.serverUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: conn.refreshToken,
      client_id: conn.clientId,
    }).toString(),
  });
  if (!resp.ok) {
    throw new Error(`refresh failed: ${resp.status} ${await resp.text()}`);
  }
  const t = (await resp.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    scope: string;
  };
  const next: StoredConnection = {
    ...conn,
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: Date.now() + t.expires_in * 1000,
    scopes: t.scope.split(" ").filter(Boolean),
  };
  saveConnection(next);
  return next;
}

async function cmdServe(): Promise<void> {
  let conn = loadConnection();
  if (!conn) {
    stderr.write(
      "No connection found. Run `axon-mcp connect` first.\n",
    );
    exit(1);
    return;
  }

  // Refresh proactively if we're within 60s of expiry.
  if (conn.expiresAt - Date.now() < 60_000) {
    try {
      conn = await refreshTokens(conn);
    } catch (e) {
      stderr.write(
        `Token refresh failed: ${e instanceof Error ? e.message : String(e)}\nRun \`axon-mcp connect\` to re-authorize.\n`,
      );
      exit(1);
      return;
    }
  }

  const rl = createInterface({ input: stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;

    let response: unknown;
    try {
      // Refresh if expired right before the call
      if (conn && conn.expiresAt - Date.now() < 5_000) {
        conn = await refreshTokens(conn);
      }
      const resp = await fetch(`${conn!.serverUrl}/`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${conn!.accessToken}`,
        },
        body: line,
      });
      // If the access token got revoked or expired between refresh and call, retry once.
      if (resp.status === 401 && conn) {
        try {
          conn = await refreshTokens(conn);
          const retry = await fetch(`${conn.serverUrl}/`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${conn.accessToken}`,
            },
            body: line,
          });
          response = await retry.json();
        } catch {
          response = {
            jsonrpc: "2.0",
            error: { code: -32000, message: "Unauthorized — run `axon-mcp connect` to re-authorize" },
            id: null,
          };
        }
      } else {
        response = await resp.json();
      }
    } catch (e) {
      response = {
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: e instanceof Error ? e.message : "Unknown transport error",
        },
        id: null,
      };
    }

    stdout.write(`${JSON.stringify(response)}\n`);
  }
}

// ─── Entry ────────────────────────────────────────────────────

async function main() {
  const cmd = argv[2];
  if (cmd === "connect") {
    const urlIdx = argv.indexOf("--url");
    const serverUrl =
      urlIdx >= 0 && argv[urlIdx + 1] ? argv[urlIdx + 1]! : env["AXON_MCP_URL"] ?? DEFAULT_URL;
    await cmdConnect(serverUrl);
    return;
  }
  if (cmd === "serve") {
    await cmdServe();
    return;
  }
  stderr.write(
    [
      "axon-mcp — Axon MCP stdio bridge",
      "",
      "Usage:",
      "  axon-mcp connect [--url https://mcp.tellzm.com]  Run OAuth and save tokens",
      "  axon-mcp serve                                    Run as a stdio MCP server",
      "",
      `Config: ${CONFIG_FILE}`,
      "",
    ].join("\n"),
  );
  exit(1);
}

main().catch((e) => {
  stderr.write(`Fatal: ${e instanceof Error ? e.message : String(e)}\n`);
  exit(1);
});
