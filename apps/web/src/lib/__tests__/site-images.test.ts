// @vitest-environment node
import { describe, it, expect } from "vitest";
import Icon, {
  size as iconSize,
  contentType as iconContentType,
} from "../../../app/icon";
import OpenGraphImage, {
  alt as ogAlt,
  size as ogSize,
  contentType as ogContentType,
} from "../../../app/opengraph-image";

describe("icon.tsx and opengraph-image.tsx (T183)", () => {
  it("icon.tsx exports 32x32 PNG metadata and returns an image response", async () => {
    expect(iconSize).toEqual({ width: 32, height: 32 });
    expect(iconContentType).toBe("image/png");
    const response = Icon();
    expect(response).toBeInstanceOf(Response);
    expect(response.headers.get("content-type")).toContain("image/png");
    const bytes = new Uint8Array(await response.arrayBuffer());
    // PNG magic bytes: 89 50 4E 47
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("opengraph-image.tsx exports 1200x630 PNG metadata and returns an image response", async () => {
    expect(ogSize).toEqual({ width: 1200, height: 630 });
    expect(ogContentType).toBe("image/png");
    expect(ogAlt.length).toBeGreaterThan(5);
    const response = OpenGraphImage();
    expect(response).toBeInstanceOf(Response);
    expect(response.headers.get("content-type")).toContain("image/png");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});
