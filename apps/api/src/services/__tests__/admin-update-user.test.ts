import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { AdminUpdateUserSchema } from "@axon/shared-types";
import { updateUser } from "../admin.service.js";

beforeEach(async () => {
  await resetDb();
});

describe("updateUser", () => {
  it("ignores deletedAt — archival uses the archive routes", async () => {
    expect(
      AdminUpdateUserSchema.parse({ name: "Renamed", deletedAt: new Date().toISOString() }),
    ).toEqual({ name: "Renamed" });

    const user = await prisma.user.create({
      data: { clerkId: "local_au", email: "au@example.test", name: "AU" },
    });
    const result = await updateUser(prisma, user.id, { name: "Renamed" });
    if (!("data" in result)) throw new Error("expected success");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.name).toBe("Renamed");
    expect(row.deletedAt).toBeNull();
  });
});
