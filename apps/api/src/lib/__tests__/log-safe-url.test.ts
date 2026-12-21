import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { Writable } from "node:stream";
import { answerUnknownRoute, requestForLog, safeUrlForLog } from "../log-safe-url.js";

it("a request leaves its address in the log, and neither its secrets nor its headers", async () => {
  let log = "";
  const stream = new Writable({ write: (part, _encoding, done) => { log += String(part); done(); } });
  const app = Fastify({ logger: { stream, serializers: { req: requestForLog } } });
  app.get("/invites/:token", async () => "ok");
  app.setNotFoundHandler(answerUnknownRoute);
  const headers = { authorization: "Bearer planted-pass", cookie: "tellzm_session=planted-session" };
  await app.inject({ url: "/invites/planted-invitation?code=planted-code", headers });
  await app.inject({ url: "/nowhere/invites/planted-invitation", headers });
  await app.close();
  expect(log).toContain('"url":"/invites/[hidden]?code=');
  expect(log).not.toContain("planted");
});

describe("safeUrlForLog", () => {
  it("masks invitation paths including prefixes and suffix actions", () => {
    expect(safeUrlForLog("/invites/abc123xyz4567890123456789012345678901234567")).toBe(
      "/invites/[hidden]",
    );
    expect(safeUrlForLog("/api/invites/tok/accept")).toBe("/api/invites/[hidden]/accept");
    expect(safeUrlForLog("/invites/secret?foo=1")).toBe("/invites/[hidden]?foo=1");
  });

  it("masks secret query parameters", () => {
    const oauth = safeUrlForLog("/oauth/token?code=secret-code&state=opaque");
    const params = new URLSearchParams(oauth.split("?")[1] ?? "");
    expect(params.get("code")).toBe("[hidden]");
    expect(params.get("state")).toBe("[hidden]");

    const socket = safeUrlForLog("/socket.io/?EIO=4&transport=polling&token=jwt-here");
    expect(new URLSearchParams(socket.split("?")[1] ?? "").get("token")).toBe("[hidden]");
  });

  it("masks other public-capability path tokens", () => {
    expect(safeUrlForLog("/forms/public/formtok/submit")).toBe("/forms/public/[hidden]/submit");
    expect(safeUrlForLog("/v/share-view")).toBe("/v/[hidden]");
    expect(safeUrlForLog("/forms/views/view-tok/relations/f1")).toBe("/forms/views/[hidden]/relations/f1");
    expect(safeUrlForLog("/api/formula-apis/fx-tok/run")).toBe("/api/formula-apis/[hidden]/run");
    expect(safeUrlForLog("/data-apis/dt-key/records")).toBe("/data-apis/[hidden]/records");
    expect(safeUrlForLog("/exports/job-uuid/download")).toBe("/exports/[hidden]/download");
  });

  it("leaves non-secret paths unchanged", () => {
    expect(safeUrlForLog("/workspaces/ws1/members")).toBe("/workspaces/ws1/members");
    expect(safeUrlForLog("/health")).toBe("/health");
    expect(safeUrlForLog("/exports/job-uuid")).toBe("/exports/job-uuid");
    expect(safeUrlForLog("/forms/f1/fields")).toBe("/forms/f1/fields");
  });
});
