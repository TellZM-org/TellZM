/**
 * The http.request action module (spec 080, T119, R17, US9 scenario 5).
 *
 * A local receiver on 127.0.0.1 stands in for the customer's web address. It is listed in
 * OUTBOUND_ALLOWED_HOSTS for these tests only; the private-address test removes the list.
 * Runs against the test database; the demo check is replaced by a spy.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { classifyFailure } from "../../failure-class.js";
import { sealHeaderValue } from "../../header-secrets.js";
import { httpRequest } from "../http-request.js";
import { contextFor, seedWork, type Seeded } from "./action-fixtures.js";

const spies = vi.hoisted(() => ({ demo: { sandbox: false, user: false } }));

vi.mock("../../../../edition/demo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../edition/demo.js")>()),
  isDemoWorkspace: async () => spies.demo.sandbox,
  isDemoUser: async () => spies.demo.user,
}));

type Hit = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };
type Reply = { status: number; body: string; contentType: string; hang: boolean };

const hits: Hit[] = [];
/** Replies given in order, before `reply` answers every later request. */
const queue: Reply[] = [];
let reply: Reply;
let origin = "";
let server: http.Server;

const DEFAULT_REPLY: Reply = {
  status: 200,
  body: JSON.stringify({ items: [{ name: "first" }], total: 3 }),
  contentType: "application/json",
  hang: false,
};

beforeAll(async () => {
  process.env["ENCRYPTION_KEY"] ??= "ab".repeat(32);
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      hits.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const current = queue.shift() ?? reply;
      if (current.hang) return; // never answers: the step's 10 s deadline is what ends it
      res.writeHead(current.status, { "content-type": current.contentType });
      res.end(current.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let world: TwoWorkspaceWorld;
let seed: Seeded;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  spies.demo.sandbox = false;
  spies.demo.user = false;
  hits.length = 0;
  queue.length = 0;
  reply = { ...DEFAULT_REPLY };
  process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
});

afterEach(() => {
  delete process.env["OUTBOUND_ALLOWED_HOSTS"];
});

/** A valid config that calls the local receiver at `path`. */
function call(path: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { method: "POST", url: `${origin}${path}`, ...extra };
}

async function run(config: unknown, stepId = "call") {
  return httpRequest.run(await contextFor(seed, config, { stepId }));
}

describe("http.request: authority and plan", () => {
  it("the owner with manage_integrations may make the call", async () => {
    const authority = await httpRequest.authority(
      { prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId },
      call("/hook"),
    );
    expect(authority).toEqual({ allowed: true });
  });

  it("a dry run names the method and the host, and sends nothing", async () => {
    const outcome = await httpRequest.plan(await contextFor(seed, call("/hook?key=secret-in-query")));

    expect(outcome).toEqual({
      status: "succeeded",
      details: { dryRun: true, method: "POST", host: "127.0.0.1" },
    });
    expect(hits).toHaveLength(0);
  });

  it("a dry run of an address that is a placeholder names no host", async () => {
    const outcome = await httpRequest.plan(
      await contextFor(seed, { method: "GET", url: "{{task.title}}/hook" }),
    );
    expect(outcome).toMatchObject({ status: "succeeded", details: { dryRun: true, method: "GET", host: null } });
  });
});

describe("http.request: the call and its outputs", () => {
  it("calls the address and keeps the answer paths in the step outputs", async () => {
    const outcome = await run(call("/hook", { responsePaths: ["items[0].name", "total"] }));

    expect(outcome.status).toBe("succeeded");
    expect(outcome.outputs).toEqual({ status: 200, body: { items: [{ name: "first" }], total: 3 } });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ method: "POST", url: "/hook" });
  });

  it("a later step reads a kept value as steps.<stepId>.body.<path>", async () => {
    const outcome = await run(call("/hook", { responsePaths: ["items[0].name", "total"] }), "fetch");

    const rendered = workflowV2.renderTemplate(
      "{{steps.fetch.body.items[0].name}} / {{steps.fetch.body.total}}",
      { steps: { fetch: outcome.outputs ?? {} } },
      { escape: "none", timeZone: "UTC", now: new Date() },
    );
    expect(rendered).toBe("first / 3");
  });

  it("an answer that is not JSON exposes no values", async () => {
    reply = { ...DEFAULT_REPLY, body: "<html>not json</html>", contentType: "text/html" };

    const outcome = await run(call("/hook", { responsePaths: ["total"] }));

    expect(outcome.status).toBe("succeeded");
    expect(outcome.outputs).toEqual({ status: 200, body: {} });
  });

  it("a 404 is a permanent failure", async () => {
    reply = { ...DEFAULT_REPLY, status: 404, body: "{}" };

    const outcome = await run(call("/missing"));

    expect(outcome.status).toBe("failed");
    expect(outcome.details).toMatchObject({ httpStatus: 404 });
    expect(classifyFailure(outcome)).toBe("permanent");
  });

  it("a 503 is a temporary failure", async () => {
    reply = { ...DEFAULT_REPLY, status: 503, body: "{}" };
    const outcome = await run(call("/busy"));
    expect(outcome.status).toBe("failed");
    expect(classifyFailure(outcome)).toBe("temporary");
  });

  it("a 429 is a temporary failure", async () => {
    reply = { ...DEFAULT_REPLY, status: 429, body: "{}" };
    const outcome = await run(call("/slow"));
    expect(outcome.status).toBe("failed");
    expect(classifyFailure(outcome)).toBe("temporary");
  });

  it("a timeout is a temporary failure", async () => {
    reply = { ...DEFAULT_REPLY, hang: true };

    const outcome = await run(call("/hangs"));

    expect(outcome.status).toBe("failed");
    expect(classifyFailure(outcome)).toBe("temporary");
  }, 20_000);
});

describe("http.request: addresses and headers", () => {
  it("a private address is refused unless its host is in OUTBOUND_ALLOWED_HOSTS", async () => {
    delete process.env["OUTBOUND_ALLOWED_HOSTS"];

    const outcome = await run(call("/hook"));

    expect(outcome.status).toBe("failed");
    expect(classifyFailure(outcome)).toBe("permanent");
    expect(hits).toHaveLength(0);
  });

  it("the stored header value is decrypted and sent", async () => {
    const config = call("/hook", { headers: [{ name: "X-Api-Key", value: sealHeaderValue("token-123") }] });

    const outcome = await run(config);

    expect(outcome.status).toBe("succeeded");
    expect(hits[0]?.headers["x-api-key"]).toBe("token-123");
  });

  it("a header value that was not stored encrypted fails the step and sends nothing", async () => {
    const outcome = await run(call("/hook", { headers: [{ name: "X-Api-Key", value: "plain-text" }] }));

    expect(outcome.status).toBe("failed");
    expect(classifyFailure(outcome)).toBe("permanent");
    expect(hits).toHaveLength(0);
  });

  it("the outcome never carries a header value", async () => {
    const outcome = await run(call("/hook", { headers: [{ name: "X-Api-Key", value: sealHeaderValue("token-123") }] }));

    expect(JSON.stringify(outcome)).not.toContain("token-123");
  });
});

describe("http.request: retries, final outcomes and idempotency", () => {
  it("a receiver answering 503 twice then 200 is tried three times and the step succeeds (T093)", async () => {
    queue.push({ ...DEFAULT_REPLY, status: 503, body: "{}" }, { ...DEFAULT_REPLY, status: 503, body: "{}" });

    const first = await run(call("/flaky"), "send");
    const second = await run(call("/flaky"), "send");
    const third = await run(call("/flaky"), "send");

    expect(classifyFailure(first)).toBe("temporary");
    expect(classifyFailure(second)).toBe("temporary");
    expect(third).toMatchObject({ status: "succeeded" });
    expect(third.details).not.toMatchObject({ alreadySent: true });
    expect(hits).toHaveLength(3);
  });

  it("a 429 is not recorded either: the retry sends again", async () => {
    queue.push({ ...DEFAULT_REPLY, status: 429, body: "{}" });

    const first = await run(call("/slow"), "send");
    const retried = await run(call("/slow"), "send");

    expect(classifyFailure(first)).toBe("temporary");
    expect(retried).toMatchObject({ status: "succeeded" });
    expect(hits).toHaveLength(2);
  });

  it("a 400 is tried once: a repeat of the step reports it and sends nothing", async () => {
    reply = { ...DEFAULT_REPLY, status: 400, body: "{}" };

    const first = await run(call("/bad"), "send");
    const repeat = await run(call("/bad"), "send");

    expect(classifyFailure(first)).toBe("permanent");
    expect(classifyFailure(repeat)).toBe("permanent");
    expect(repeat.details).toMatchObject({ alreadySent: true, httpStatus: 400 });
    expect(hits).toHaveLength(1);
  });

  it("every request carries Idempotency-Key <runId>:<stepId>, which a configured header cannot replace", async () => {
    const config = call("/hook", {
      headers: [{ name: "idempotency-key", value: sealHeaderValue("client-chosen") }],
    });

    await run(config, "call");

    expect(hits).toHaveLength(1);
    expect(hits[0]?.headers["idempotency-key"]).toBe(`${seed.runId}:call`);
  });

  it("a step that succeeded is not sent again when it runs again", async () => {
    await run(call("/hook"), "once");
    const again = await run(call("/hook"), "once");

    expect(hits).toHaveLength(1);
    expect(again).toMatchObject({ status: "succeeded", details: { alreadySent: true } });
  });

  it("a demo sandbox blocks the call", async () => {
    spies.demo.sandbox = true;

    const outcome = await run(call("/hook"));

    expect(outcome).toMatchObject({ status: "skipped", details: { reason: "demo_sandbox_restricted" } });
    expect(hits).toHaveLength(0);
  });
});
