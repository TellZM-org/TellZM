/**
 * Spec 078 T225 (+ T239 items 1 and 2) — integration.service.ts save-time
 * guards.
 *
 *  - validateRestConfigUrl skipped the save-time URL check whenever `baseUrl`
 *    was empty — but the generic-rest adapter requests exactly
 *    `baseUrl + endpoint`, so a full URL smuggled into `endpoint` was stored
 *    unjudged (the connect-time guard still refused a private address, but
 *    the user got no message while typing). The composed URL is now checked
 *    whenever it is non-empty, `baseUrl` or not.
 *  - `ENCRYPTION_KEY` was read ONCE at module import into a const and used by
 *    updateIntegration and testConnection, so a key set later in a running
 *    process was not seen there (createIntegration already read the env at
 *    call time — the two paths disagreed). All reads are now per call.
 *  - Nothing validated the key's format: crypto.ts only throws deep inside
 *    encryptCredentials, surfacing as a 500. A malformed key now answers
 *    CONFIG_ERROR from the service.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

const KEY_A = "b7f1e2c3d4a5968778695a4b3c2d1e0fb7f1e2c3d4a5968778695a4b3c2d1e0f";
const KEY_B = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env["ENCRYPTION_KEY"] ??= KEY_A;

import { prisma } from "../../__tests__/setup.js";
import { createIntegration, updateIntegration } from "../integration.service.js";
import { decryptCredentials } from "../../lib/crypto.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let workspaceId: string;
let ownerId: string;
let integrationId: string;

beforeEach(async () => {
  process.env["ENCRYPTION_KEY"] = KEY_A;
  const s = sfx();
  const owner = await prisma.user.create({
    data: { clerkId: `c_ik_${s}`, email: `ik-${s}@local`, name: "Key Owner" },
  });
  ownerId = owner.id;
  const ws = await prisma.workspace.create({
    data: {
      name: `WS ik ${s}`,
      slug: `ws-ik-${s}`,
      company: { create: { name: `Co ik ${s}`, slug: `co-ik-${s}` } },
      members: { create: { userId: owner.id, role: "OWNER", isActive: true } },
    },
  });
  workspaceId = ws.id;
});

afterEach(async () => {
  process.env["ENCRYPTION_KEY"] = KEY_A;
});

async function seedIntegration() {
  const created = await createIntegration(prisma, workspaceId, ownerId, {
    provider: "GITHUB",
    name: `int-${sfx()}`,
    config: { baseUrl: "https://api.github.com" },
    credentials: { token: "tok" },
  });
  expect("error" in created).toBe(false);
  if ("error" in created) throw new Error("seed failed");
  integrationId = created.data.id;
  return created.data.id;
}

describe("save-time URL check covers an empty baseUrl (T225 / T239-1)", () => {
  it("createIntegration refuses a full URL smuggled into endpoint while baseUrl is empty", async () => {
    const result = await createIntegration(prisma, workspaceId, ownerId, {
      provider: "GENERIC_REST",
      name: "smuggled",
      config: { baseUrl: "", endpoint: "http://10.0.0.5/internal" },
      credentials: {},
    });
    expect("error" in result && result.error).toBe("VALIDATION_ERROR");
    expect(await prisma.integration.count({ where: { workspaceId } })).toBe(0);
  });

  it("updateIntegration refuses the same smuggle on a config patch", async () => {
    await seedIntegration();
    const result = await updateIntegration(prisma, integrationId, ownerId, {
      config: { baseUrl: "", endpoint: "http://169.254.169.254/latest/meta-data/" },
    });
    expect("error" in result && result.error).toBe("VALIDATION_ERROR");
  });

  it("control: a public baseUrl still saves", async () => {
    const result = await createIntegration(prisma, workspaceId, ownerId, {
      provider: "GENERIC_REST",
      name: "public",
      config: { baseUrl: "https://api.example.com", endpoint: "/v1/items" },
      credentials: {},
    });
    expect("error" in result).toBe(false);
  });
});

describe("ENCRYPTION_KEY is read at call time and validated (T225 / T239-2)", () => {
  it("a key set later in the running process is used by updateIntegration", async () => {
    const id = await seedIntegration();

    process.env["ENCRYPTION_KEY"] = KEY_B;
    const result = await updateIntegration(prisma, id, ownerId, {
      credentials: { token: "rotated" },
    });
    expect("error" in result).toBe(false);

    const row = await prisma.integration.findUniqueOrThrow({ where: { id } });
    const decrypted = decryptCredentials(row.credentials as string, KEY_B);
    expect(decrypted).toEqual({ token: "rotated" });
  });

  it("updateIntegration refuses a malformed key with CONFIG_ERROR instead of a deep crypto throw", async () => {
    const id = await seedIntegration();
    process.env["ENCRYPTION_KEY"] = "not-hex-at-all";

    const result = await updateIntegration(prisma, id, ownerId, {
      credentials: { token: "x" },
    });
    expect("error" in result && result.error).toBe("CONFIG_ERROR");
    const row = await prisma.integration.findUniqueOrThrow({ where: { id } });
    // The stored credentials are unchanged.
    expect(decryptCredentials(row.credentials as string, KEY_A)).toEqual({ token: "tok" });
  });

  it("createIntegration refuses a malformed key with CONFIG_ERROR", async () => {
    process.env["ENCRYPTION_KEY"] = "0102";
    const result = await createIntegration(prisma, workspaceId, ownerId, {
      provider: "GITHUB",
      name: "bad key",
      config: {},
      credentials: { token: "tok" },
    });
    expect("error" in result && result.error).toBe("CONFIG_ERROR");
    expect(await prisma.integration.count({ where: { workspaceId } })).toBe(0);
  });
});
