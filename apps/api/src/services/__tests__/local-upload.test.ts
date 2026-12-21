/**
 * Local-disk fallback: path safety + the key/URL contract the serving route
 * depends on. Filesystem writes are covered by resolveLocalPath, which is the
 * part that must never be wrong.
 */
import { describe, it, expect } from "vitest";
import { resolveLocalPath, LOCAL_UPLOAD_DIR } from "../file-upload.service.js";

describe("resolveLocalPath", () => {
  it("resolves a generated key under the upload root", () => {
    const p = resolveLocalPath("ws123/deadbeefdeadbeefdeadbeefdeadbeef.png");
    expect(p).toBe(`${LOCAL_UPLOAD_DIR}/ws123/deadbeefdeadbeefdeadbeefdeadbeef.png`);
  });

  it("refuses to escape the root with ..", () => {
    expect(resolveLocalPath("../../etc/passwd")).toBeNull();
    expect(resolveLocalPath("ws123/../../../etc/passwd")).toBeNull();
  });

  it("contains an absolute-looking key inside the root rather than honouring it", () => {
    // join() treats the leading slash as relative, so this can never reach
    // the real /etc/passwd — it lands harmlessly under the upload dir.
    expect(resolveLocalPath("/etc/passwd")).toBe(`${LOCAL_UPLOAD_DIR}/etc/passwd`);
  });

  it("does not treat a sibling directory with the same prefix as inside", () => {
    // /app/uploads-evil must not pass a naive startsWith check
    expect(resolveLocalPath("../uploads-evil/x.png")).toBeNull();
  });
});
