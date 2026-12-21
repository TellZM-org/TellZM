import { describe, it, expect } from "vitest";
import {
  deleteThumbnail,
  readThumbnail,
  writeThumbnail,
} from "../thumbnail-storage.service.js";

describe("thumbnail storage (object store, disk fallback)", () => {
  it("writeThumbnail then readThumbnail round-trips", async () => {
    await writeThumbnail("cstoretest0000000000001", "<svg>x</svg>");
    expect(await readThumbnail("cstoretest0000000000001")).toBe("<svg>x</svg>");
    await deleteThumbnail("cstoretest0000000000001");
    expect(await readThumbnail("cstoretest0000000000001")).toBeNull();
  });
  it("readThumbnail returns null for an unknown id", async () => {
    expect(await readThumbnail("cnothere00000000000000")).toBeNull();
  });
});
