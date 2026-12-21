import { describe, expect, it, vi } from "vitest";
import type { Scene } from "@axon/shared-types";
import { excalidrawToPlatform, platformToExcalidraw } from "../excalidraw-bridge";
import { MAX_IMAGE_BYTES, WhiteboardImages } from "../whiteboard-images";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const BIG = `data:image/png;base64,${"A".repeat(MAX_IMAGE_BYTES * 2)}`;
const SMALL = "data:image/webp;base64,UklGRgAA";
const empty: Scene = { shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 };
const crop = { x: 10, y: 20, width: 40, height: 60, naturalWidth: 100, naturalHeight: 200 };
const element = (more: object = {}) => ({ id: "i", type: "image", fileId: "f", x: 0, y: 0, width: 80, height: 40, ...more });
const on = () => ({ ready: vi.fn(), failed: vi.fn() });
const save = (images: WhiteboardImages, el: object, before = empty) => excalidrawToPlatform([el], before, (id) => images.get(id));
const reopen = (scene: Scene) => {
  const images = new WhiteboardImages();
  const { elements } = platformToExcalidraw(scene, { convert: () => [], fileIdOf: (data) => images.fileIdOf(data) });
  return { images, el: elements[0]!, files: images.filesOf(scene) };
};

describe("images on a whiteboard", () => {
  it("are saved with their data, crop and mirroring, and come back with them", () => {
    const images = new WhiteboardImages();
    expect(images.collect([element()], { f: { dataURL: PNG } }, on())).toBe(false);
    const saved = save(images, element({ crop, scale: [-1, 1] }));
    expect(saved.shapes).toMatchObject([{ type: "image", imageData: PNG, crop, flip: [-1, 1] }]);

    const { images: after, el, files } = reopen(saved);
    expect(files).toMatchObject([{ id: el.fileId, mimeType: "image/png", dataURL: PNG }]);
    expect(el).toMatchObject({ crop, scale: [-1, 1] });
    expect(save(after, el, saved)).toEqual(saved);
  });

  it("that are too large are saved once they are smaller, with the crop in the new size", async () => {
    const images = new WhiteboardImages(async () => ({ dataUrl: SMALL, scale: 0.5 }));
    const { ready, failed } = on();
    const files = { f: { dataURL: BIG } };
    expect(images.collect([element()], files, { ready, failed })).toBe(true);
    expect(images.collect([element()], files, { ready, failed })).toBe(false); // not started twice
    expect(save(images, element()).shapes).toEqual([]);
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
    const saved = save(images, element({ crop }));
    expect(saved.shapes).toMatchObject([{ imageData: SMALL, crop: { x: 5, y: 10, width: 20, height: 30, naturalWidth: 50, naturalHeight: 100 } }]);
    // Drawn again, the canvas needs the smaller file: the crop does not fit its own.
    expect(images.fileIdOf(SMALL)).not.toBe("f");
    expect(failed).not.toHaveBeenCalled();
  });

  it("that cannot be made smaller are reported", async () => {
    const { ready, failed } = on();
    new WhiteboardImages(() => Promise.reject(new Error("no"))).collect([element()], { f: { dataURL: BIG } }, { ready, failed });
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(ready).not.toHaveBeenCalled();
  });

  it("stored without a data URL: bare base64 is shown, an address is not fetched, and both are kept", () => {
    for (const [imageData, shown] of [["iVBORw0KGgo=", PNG], ["https://example.com/pixel.png", undefined], ["", undefined]] as const) {
      const board = save(new WhiteboardImages(), element(), empty);
      const scene: Scene = { ...board, shapes: [{ ...base, type: "image", imageData }] };
      const { images, el, files } = reopen(scene);
      expect(files[0]?.dataURL).toBe(shown);
      expect(save(images, el, scene).shapes).toMatchObject([{ imageData }]);
    }
  });
});

const base = { id: "i", groupIds: [], x: 0, y: 0, width: 80, height: 40, rotation: 0, zIndex: 0, locked: false, style: { fill: "#fff", stroke: "#000", strokeWidth: 1, strokeStyle: "solid" as const, opacity: 1 } };
