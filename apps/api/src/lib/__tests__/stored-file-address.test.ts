import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storedFileAddressSchema } from "@axon/shared-types";
import { absoluteFileUrl } from "../public-urls.js";
import { withAbsoluteFileUrls, withFilePaths } from "../stored-file-address.js";

const FILE = "/uploads/ws1/0a1b.png";

describe("file addresses for readers outside the web app (spec 081 T077)", () => {
  beforeEach(() => {
    vi.stubEnv("FILE_PUBLIC_BASE_URL", "");
    vi.stubEnv("API_PUBLIC_URL", "https://one.example/");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("follow the domain of today", () => {
    expect(absoluteFileUrl(FILE)).toBe(`https://one.example${FILE}`);
    vi.stubEnv("API_PUBLIC_URL", "https://two.example");
    expect(absoluteFileUrl(FILE)).toBe(`https://two.example${FILE}`);
    vi.stubEnv("FILE_PUBLIC_BASE_URL", "https://files.example");
    expect(absoluteFileUrl(FILE)).toBe(`https://files.example${FILE}`);
  });

  it("are made complete at any depth, and nothing else is touched", () => {
    const sent = {
      logo: FILE,
      note: `see ${FILE}`,
      link: "/projects/uploads/x",
      outside: "https://cdn.example/uploads/x.png",
      rows: [{ media: [{ url: "/thumbnails/x.svg?v=1" }] }, null, 3],
    };
    const before = structuredClone(sent);
    expect(withAbsoluteFileUrls(sent)).toEqual({
      ...before,
      logo: `https://one.example${FILE}`,
      rows: [{ media: [{ url: "https://one.example/thumbnails/x.svg?v=1" }] }, null, 3],
    });
    expect(sent).toEqual(before);
  });

  it("dates and other objects with a class stay as they are", () => {
    class Amount {
      constructor(private readonly value: number) {}
      toJSON(): string {
        return this.value.toFixed(2);
      }
    }
    const row = { createdAt: new Date("2026-01-02T03:04:05Z"), amount: new Amount(3), size: 7n };
    const out = withAbsoluteFileUrls(row);
    expect(out.createdAt).toBe(row.createdAt);
    expect(JSON.stringify({ ...out, size: "7" })).toBe('{"createdAt":"2026-01-02T03:04:05.000Z","amount":"3.00","size":"7"}');
  });

  it("become paths again when an assistant writes them back", () => {
    const read = withAbsoluteFileUrls({ blocks: [{ url: FILE }], other: "https://two.example/uploads/x.png" });
    expect(withFilePaths(read)).toEqual({ blocks: [{ url: FILE }], other: "https://two.example/uploads/x.png" });
  });
});

describe("storedFileAddressSchema", () => {
  const accepts = (value: string) => storedFileAddressSchema.safeParse(value).success;

  it("takes complete addresses, as before, and paths of uploaded files", () => {
    expect(accepts("https://cdn.example/a..b.png")).toBe(true);
    expect(accepts(FILE)).toBe(true);
    expect(accepts("/thumbnails/x.svg?v=1&sig=ab")).toBe(true);
  });

  it("refuses every other path", () => {
    for (const value of ["", "/", "//evil.example/uploads/x", "/uploads/../admin", "/uploads/a b", "/uploads\\x", "/admin", "uploads/x"]) {
      expect(accepts(value), value).toBe(false);
    }
  });
});
