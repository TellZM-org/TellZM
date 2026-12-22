import type { FastifyCorsOptions } from "@fastify/cors";

/** Who may call the API from a browser on another address, and how. The server and its tests use the same options. */
export const corsOptions: FastifyCorsOptions = {
  origin: (origin, cb) => {
    // Allow no-origin requests (curl, server-to-server).
    if (!origin) return cb(null, true);
    const appUrl = process.env["APP_URL"];
    const allowed = [
      ...(appUrl ? [appUrl] : []),
      "http://localhost:3000",
      // MCP web clients
      "https://claude.ai",
      "https://www.claude.ai",
      "https://chat.openai.com",
      "https://chatgpt.com",
    ];
    if (allowed.includes(origin)) return cb(null, true);
    return cb(new Error("Not allowed by CORS"), false);
  },
  credentials: true,
  // Without this line @fastify/cors allows GET, HEAD and POST only, and a browser refuses every other call of the web app.
  methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
  // X-Auth-Policy-Warning (policy-enforcement.plugin.ts, warn mode) must be
  // readable by the web app's JS across the tellzm.com -> api.tellzm.com
  // cross-origin boundary. Without an explicit exposedHeaders entry, browsers
  // strip every response header except the small CORS-safelisted set, so the
  // banner this header is meant to drive can never render.
  exposedHeaders: ["X-Auth-Policy-Warning"],
};
