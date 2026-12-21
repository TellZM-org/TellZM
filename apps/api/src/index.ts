// Error-reporter instrumentation FIRST — before any route module loads
// (spec 078 T100, research R17). In production the start command preloads it
// via `node --import ./dist/lib/instrument.js dist/index.js`; this import
// covers `tsx watch` dev boots and a bare `node dist/index.js`. The ESM
// module cache makes the double load a single execution, so the reporter
// initialises exactly once, and only when SENTRY_DSN is set.
import "./lib/instrument.js";
import * as Sentry from "@sentry/node";
import { errorReply } from "./lib/error-reply.js";
import Fastify from "fastify";
import { answerUnknownRoute, requestForLog, safeUrlForLog } from "./lib/log-safe-url.js";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";

import dbPlugin from "./plugins/db.plugin.js";
import redisPlugin from "./plugins/redis.plugin.js";
import authPlugin from "./plugins/auth.plugin.js";
import securityHeadersPlugin from "./plugins/security-headers.plugin.js";
import fillerBudgetPlugin from "./plugins/filler-budget.plugin.js";
import policyEnforcementPlugin from "./plugins/policy-enforcement.plugin.js";
import { registerRealtime } from "./plugins/realtime.js";
import { flushLiveDocuments } from "./plugins/socket-page-room.js";
import { closeSocketTransports, refuseNewSocketConnections } from "./plugins/socket.plugin.js";
import { LIVE_DRAIN_LIMIT_MS, closeServerPromptly, drainWithin } from "./lib/shutdown.js";
import { PAGE_DOCUMENT_BODY_MAX_BYTES } from "@axon/shared-types";
import { startThrottleFlusher } from "./services/data-table-api/data-table-api-throttle-aggregator.js";
import { parseUrlEncodedForm } from "./lib/urlencoded-form-parser.js";
import { setSnapshotEmitter } from "./services/entity-snapshot/entity-snapshot.service.js";
import { setRealtimeSocketService } from "./lib/realtime-slot.js";
import rateLimitPlugin from "./plugins/rate-limit.plugin.js";
import adminAuthPlugin from "./plugins/admin-auth.plugin.js";
import permissionPlugin from "./plugins/permission.plugin.js";
import projectSlugResolverPlugin from "./plugins/project-slug-resolver.plugin.js";
import { registerHealthRoutes } from "./lib/health.js";
import { closeAllWorkers } from "./lib/worker-factory.js";
import { fireAndForget } from "./lib/fire-and-forget.js";
import { closeAllQueues } from "./lib/queues.js";
import { registerRoutes } from "./routes/register-routes.js";
import { loadEdition, registerEditionPlugins } from "./edition/load.js";
import hiddenRoutesPlugin from "./edition/hidden-routes.plugin.js";
import { assertPublicUrls } from "./lib/public-urls.js";

assertPublicUrls();

const loadedEdition = await loadEdition();

if (loadedEdition.modules.some((mod) => mod.name === "community")) {
  const { checkInstallation } = await import("./services/installation-state.service.js");
  await checkInstallation();
}

// A worker takes jobs as soon as its module loads, and jobs ask the edition for plan limits. So the
// workers load here, after the edition, and never through a static import at the top of this file.
await import("./workers/start.js");

// 5 MB body cap so the inline attachment audit-log payload (base64-encoded
// files up to ~2 MB plus envelope) fits comfortably. Default is 1 MB.
//
// trustProxy: 1 — external traffic reaches the API through exactly ONE proxy
// hop everywhere it runs: the hosting platform's edge on production, the
// reverse proxy on UAT. Trusting that one hop makes request.ip the address
// the proxy saw — the visitor's own address on UAT, but an edge node shared
// by many visitors on production. That is why every address used to key a
// limit or record a caller comes from clientAddress()
// (lib/client-address.ts), which prefers the platform header named by
// CLIENT_IP_HEADER and falls back to request.ip. trustProxy: true would
// trust the whole X-Forwarded-For chain and let clients forge their IP —
// never use it here.
// The body limit is also the largest page a REST save can send: the page editor refuses a paste past it (T084).
const fastify = Fastify({
  logger: { serializers: { req: requestForLog } },
  bodyLimit: PAGE_DOCUMENT_BODY_MAX_BYTES,
  trustProxy: 1,
});

// Set before any register(): a plugin copies its parent's error handler when it
// is registered, so a handler set later reaches none of the routes (they then
// answered with Fastify's own {statusCode,error,message}; spec 081 proof walk).
fastify.setErrorHandler(async (err, request, reply) => {
  const answer = errorReply(err, process.env["NODE_ENV"] === "production");
  if (answer.statusCode >= 500) {
    fastify.log.error({ err, requestId: request.id }, "Unhandled error");
    Sentry.captureException(err, { extra: { requestId: request.id, url: safeUrlForLog(request.url) } });
  }
  return reply.status(answer.statusCode).send(answer.body);
});

// Parse application/x-www-form-urlencoded so the OAuth 2.0 token + revoke
// endpoints can accept the standard form-encoded bodies Claude / ChatGPT
// send per RFC 6749 §3.2 and §4.1.3. This also covers the SAML ACS route
// (saml.route.ts) — the IdP POSTs SAMLResponse the same way. The parsing
// logic lives in lib/urlencoded-form-parser.ts so the SAML route test can
// register the exact same parser on its own standalone Fastify instance
// instead of drifting from production behavior (see that file's header
// comment). Do NOT also register @fastify/formbody here: it registers a
// parser for the same content type on this same root instance and Fastify
// throws FST_ERR_CTP_ALREADY_PRESENT at boot.
fastify.addContentTypeParser(
  "application/x-www-form-urlencoded",
  { parseAs: "string" },
  (_req, body, done) => {
    try {
      done(null, parseUrlEncodedForm(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  },
);

// Register plugins
await fastify.register(cors, {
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
  // X-Auth-Policy-Warning (policy-enforcement.plugin.ts, warn mode) must be
  // readable by the web app's JS across the tellzm.com -> api.tellzm.com
  // cross-origin boundary. Without an explicit exposedHeaders entry, browsers
  // strip every response header except the small CORS-safelisted set, so the
  // banner this header is meant to drive can never render.
  exposedHeaders: ["X-Auth-Policy-Warning"],
});
// Hard upper bound — per-workspace policy clamps lower. Without this
// Fastify rejects multipart > 1 MB by default.
await fastify.register(multipart, {
  limits: { fileSize: 200 * 1024 * 1024, files: 1 },
});
// Spec 078 T184 (research R43) — the same basic security headers the web app
// sends, from one onSend hook. See plugins/security-headers.plugin.ts and
// __tests__/headers.test.ts.
await fastify.register(securityHeadersPlugin);
// One budget of table filler cells for everything a request normalises (spec 079 T097 fix round 5).
await fastify.register(fillerBudgetPlugin);
await fastify.register(dbPlugin);
await fastify.register(redisPlugin);
// Before authPlugin: a hidden route answers 404 also to a caller who is not signed in (spec 081).
await fastify.register(hiddenRoutesPlugin);
await fastify.register(authPlugin);
// 067 — turn the realtime layer on only when REALTIME_ENABLED=true. Placed
// after dbPlugin so the connect handler's fastify.prisma is available.
await registerRealtime(fastify);
const stopThrottleFlusher = startThrottleFlusher(fastify.prisma);
fastify.addHook("onClose", async () => {
  await stopThrottleFlusher();
});
await fastify.register(policyEnforcementPlugin);
// Edition plugins (e.g. cloud demo restrictions) before routes, same slot as before.
await registerEditionPlugins(fastify);
await fastify.register(rateLimitPlugin);
await fastify.register(adminAuthPlugin);
await fastify.register(permissionPlugin);
await fastify.register(projectSlugResolverPlugin);

// Register routes — the full table lives in routes/register-routes.ts so the
// access-manifest test can build the same list in isolation (spec 078 T021).
await registerRoutes(fastify);

// Wire the entity-snapshot service's socket emitter. Uses the "emitter slot"
// pattern (see services/entity-snapshot/entity-snapshot.service.ts) instead
// of injecting fastify into the service — keeps the service Fastify-agnostic
// while still emitting snapshot:created / snapshot:restored / snapshot:pinned
// to the workspace room. Defensive: the socket plugin may not be registered
// in every deploy (socket-less stacks), so we read socketService off fastify
// lazily inside the closure and no-op if it's missing.
setSnapshotEmitter((event, room, payload) => {
  const socketService = (
    fastify as unknown as { socketService?: import("./lib/socket-service.js").SocketService }
  ).socketService;
  if (!socketService) return;
  // The emitter contract hands us a pre-formed `workspace:{id}` room name to
  // keep the service decoupled from SocketService's API. Extract the
  // workspaceId and route through socketService.emitToWorkspace so we get
  // the same path the rest of the codebase uses (exclude-self semantics,
  // consistent room naming, etc.).
  if (room.startsWith("whiteboard:")) {
    socketService.emitToWhiteboard(room.slice("whiteboard:".length), event, payload);
    return;
  }
  if (!room.startsWith("workspace:")) {
    fastify.log.warn({ event, room }, "[entity-snapshot] non-workspace room — skipping emit");
    return;
  }
  const workspaceId = room.slice("workspace:".length);
  socketService.emitToWorkspace(workspaceId, event, payload);
});

// Wire the realtime slot (spec 080 T020, R5). Services, the billing workers and
// the task and workflow publishers read it lazily, so none of them holds a
// reference to fastify. It yields undefined when REALTIME_ENABLED is off.
setRealtimeSocketService(() => {
  return (
    fastify as unknown as { socketService?: import("./lib/socket-service.js").SocketService }
  ).socketService;
});

// Unknown routes answer in the envelope too
fastify.setNotFoundHandler(answerUnknownRoute);

// The error handler is set where the server is made, before any plugin: every
// plugin keeps the handler its parent had when it was registered.

// Health probes (spec 078 T105, research R19) — /health 503s when a
// dependency is degraded, the probe budget is one second, and /health/ready
// + /health/live are public (auth.plugin.ts PUBLIC_ROUTES). The handlers
// live in lib/health.ts so __tests__/health.test.ts can exercise them on a
// bare app; the routes remain index.ts-registered (access-manifest
// INLINE_HEALTH_KEYS).
registerHealthRoutes(fastify);

const port = Number(process.env["PORT"] ?? 4000);
const host = process.env["HOST"] ?? "0.0.0.0";

const start = async () => {
  try {
    await loadedEdition.startWorkers();
    await fastify.listen({ port, host });
    void import("./services/data-table-api/data-table-api-warmup.js")
      .then(({ warmupDataTableApis }) => warmupDataTableApis(fastify.prisma))
      .catch(() => {});
    // Boot-time idempotent seed of app templates (feature 056-app-builder).
    // Failures log a warning but don't crash startup — the gallery just won't
    // show the seeded templates until the next successful boot.
    try {
      const { seedTemplates } = await import("./services/apps/template.service.js");
      const result = await seedTemplates(fastify.prisma);
      fastify.log.info(
        `App templates seeded: ${result.seeded} new, ${result.updated} updated, ${result.unchanged} unchanged`,
      );
    } catch (seedErr) {
      fastify.log.warn({ err: seedErr }, "App template seed failed (non-fatal)");
    }
    void import("./services/page/page-gallery-bootstrap.js")
      .then(({ ensurePageGallerySeeded }) => ensurePageGallerySeeded(fastify.prisma))
      .catch((err: unknown) => {
        fastify.log.warn({ err }, "Page gallery seed failed (non-fatal)");
      });
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

// R18 — shutdown closes workers (25 s budget), queues and the server before
// exiting. A re-entry guard keeps a second signal (or an uncaught exception
// during the drain) from running two shutdowns at once.
let shuttingDown = false;
const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  fastify.log.info(`Received ${signal}, shutting down gracefully...`);
  // Spec 079 (T061): open pages first, while the database and Redis are still
  // up. The page rooms stop taking joins and typing (people's tabs keep what
  // was not acknowledged and join the next process), every live document is
  // projected into its rows and saved, its fence released so the next process
  // can take the page, and nothing more is sent to the sockets. Bounded: a
  // drain that hangs must not hold the deploy (LIVE_DRAIN_LIMIT_MS).
  // Each step says when it is done and how long it took (spec 079 T084, item 4): a platform that kills the
  // process before the end shows in the log which step it was in.
  const shutdownStarted = Date.now();
  let stepStarted = shutdownStarted;
  const stepDone = (step: string, extra: Record<string, unknown> = {}): void => {
    const now = Date.now();
    fastify.log.info({ step, ms: now - stepStarted, totalMs: now - shutdownStarted, ...extra }, `Shutdown: ${step} done`);
    stepStarted = now;
  };
  // No new socket connection from here on (T084, fourth round): a tab that reconnects while this process is
  // leaving is refused at the handshake and tries again, by when the next process answers.
  refuseNewSocketConnections();
  const drained = await drainWithin(flushLiveDocuments, LIVE_DRAIN_LIMIT_MS, {
    error: (obj, msg) => fastify.log.error(obj, msg),
  });
  stepDone("live page drain", { outcome: drained });
  // The tabs go now, not after the workers: they reconnect to the next process (T084).
  closeSocketTransports();
  stepDone("socket connections");
  try {
    // Every BullMQ worker registered by lib/worker-factory.ts closes here, all
    // at once, within the 25-second drain point (T104).
    await closeAllWorkers(25000);
  } catch (err) {
    fastify.log.error({ err }, "Worker drain failed — continuing shutdown");
  }
  stepDone("workers");
  try {
    await closeServerPromptly(fastify);
  } catch (err) {
    fastify.log.error({ err }, "Server close failed — continuing shutdown");
  }
  stepDone("server");
  // Queues close last: a request that was still being answered while the
  // workers drained can enqueue its job until the server has closed.
  try {
    await closeAllQueues();
  } catch (err) {
    fastify.log.error({ err }, "Queue close failed — continuing shutdown");
  }
  stepDone("queues");
  // Give in-flight error reports (e.g. the uncaughtException report below)
  // time to leave before the process disappears.
  try {
    await Sentry.flush(2000);
  } catch {
    // best-effort — never block exit on the reporter
  }
  process.exit(exitCode);
};

process.on("SIGINT", () => fireAndForget(shutdown("SIGINT"), "shutdown:sigint"));
process.on("SIGTERM", () => fireAndForget(shutdown("SIGTERM"), "shutdown:sigterm"));

// R18 — a stray rejection is reported and the process KEEPS SERVING: one
// dangling promise is not undefined process state, and killing the API for
// it would turn a blip into an outage.
process.on("unhandledRejection", (reason) => {
  fastify.log.error({ err: reason }, "Unhandled rejection — reported, continuing to serve");
  Sentry.captureException(reason, { tags: { kind: "unhandledRejection" } });
});

// R18 — an uncaught exception DOES mean undefined process state: report,
// drain, exit 1 (the container platform restarts from a known state).
process.on("uncaughtException", (err) => {
  fastify.log.error({ err }, "Uncaught exception — draining and exiting");
  Sentry.captureException(err, { tags: { kind: "uncaughtException" } });
  fireAndForget(shutdown("uncaughtException", 1), "shutdown:uncaughtException");
});

fireAndForget(start(), "start");
