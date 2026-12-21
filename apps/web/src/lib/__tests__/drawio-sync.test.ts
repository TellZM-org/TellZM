import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrawioSync, SAVE_AT_LATEST_MS, SAVE_QUIET_MS, SAVE_RETRY_MS, type SaveState } from "../drawio-sync";

/**
 * A server and several editors, each with a stand-in for draw.io. A diagram is a
 * list of shapes ("a,b"), a patch is one shape more ("+a") or less ("-a"). As
 * measured with draw.io 33: a patch applied twice changes nothing, `merge` keeps
 * the shapes the canvas has, and neither is reported as a change of the person.
 */
const STALE = new Error("stale");
const shapesOf = (xml: string) => xml.split(",").filter(Boolean);

class Server {
  xml = "";
  revision = 1;
  offline = false;
  saves: string[] = [];
  store(xml: string, revision: number) {
    if (this.offline) throw new Error("offline");
    if (revision !== this.revision) throw STALE;
    this.saves.push(xml);
    this.xml = xml;
    return { revision: ++this.revision };
  }
}

class Editor {
  shapes: string[] = [];
  states: SaveState[] = [];
  loads = 0;
  refusesMerge = false;
  others: Editor[] = [];
  /** Whether this editor's patches and saves reach the others at once. */
  live = true;
  readonly sync: DrawioSync;
  private before = "";

  constructor(private readonly server: Server) {
    this.sync = new DrawioSync(
      {
        send: (message) => queueMicrotask(() => this.frame(message)),
        load: (xml) => {
          this.loads += 1;
          this.shapes = shapesOf(xml);
          this.before = xml;
          queueMicrotask(() => this.sync.loaded());
        },
        save: async ({ xml, revision }) => {
          await wait(50);
          const answer = server.store(xml, revision);
          if (this.live) for (const other of this.others) other.sync.othersStored(answer.revision, true);
          return answer;
        },
        fetch: async () => {
          if (server.offline) throw new Error("offline");
          return { xml: server.xml, revision: server.revision };
        },
        onState: (state) => this.states.push(state),
        onStored: () => {},
        isStale: (err) => err === STALE,
        isFinal: () => false,
      },
      server.revision,
    );
    this.sync.open(server.xml, server.revision);
  }

  private frame(message: Record<string, unknown>) {
    if (message["action"] === "export") return this.sync.exported(this.shapes.join(","));
    if (message["action"] === "patch") {
      this.apply(message["patch"] as string);
      return this.sync.answered();
    }
    if (message["action"] !== "merge") return;
    if (this.refusesMerge) return this.sync.merged(false);
    const next = shapesOf(message["xml"] as string);
    for (const gone of shapesOf(this.before).filter((shape) => !next.includes(shape))) this.apply(`-${gone}`);
    for (const shape of next) this.apply(`+${shape}`);
    this.before = message["xml"] as string;
    this.sync.merged(true);
  }

  private apply(patch: string) {
    const shape = patch.slice(1);
    const rest = this.shapes.filter((other) => other !== shape);
    this.shapes = patch.startsWith("-") ? rest : this.shapes.includes(shape) ? this.shapes : [...rest, shape];
  }

  draw(patch: string) {
    this.apply(patch);
    this.sync.edited({ patch });
    if (this.live) for (const other of this.others) other.sync.remote(patch);
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function open(count: number, xml = "") {
  const server = new Server();
  server.xml = xml;
  const editors = Array.from({ length: count }, () => new Editor(server));
  for (const editor of editors) editor.others = editors.filter((other) => other !== editor);
  await pass(0);
  for (const editor of editors) editor.loads = 0;
  return { server, editors: editors as [Editor, Editor, Editor] };
}

const sorted = (shapes: string[] | string) => [...(typeof shapes === "string" ? shapesOf(shapes) : shapes)].sort().join("");

describe("DrawioSync", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("two people take turns: both canvases and the stored diagram have every shape, and nothing is opened anew", async () => {
    const { server, editors: [ada, ben] } = await open(2);
    for (const [who, shape] of [[ada, "a"], [ben, "b"], [ada, "c"], [ben, "d"]] as const) {
      who.draw(`+${shape}`);
      await pass(6000);
    }
    expect([sorted(ada.shapes), sorted(ben.shapes), sorted(server.xml)]).toEqual(["abcd", "abcd", "abcd"]);
    expect([ada.loads, ben.loads]).toEqual([0, 0]);
    expect([ada.states.at(-1), ben.states.at(-1)]).toEqual(["saved", "saved"]);
  });

  it("two people draw at the same time", async () => {
    const { server, editors: [ada, ben] } = await open(2);
    for (let i = 0; i < 12; i++) {
      ada.draw(`+a${i}`);
      ben.draw(`+b${i}`);
      await pass(170);
    }
    await pass(SAVE_RETRY_MS);
    expect(shapesOf(server.xml)).toHaveLength(24);
    expect(sorted(ada.shapes)).toBe(sorted(server.xml));
    expect(sorted(ben.shapes)).toBe(sorted(server.xml));
    expect([ada.states.at(-1), ben.states.at(-1)]).toEqual(["saved", "saved"]);
  });

  it("a save that is refused brings in the other version and keeps the own change", async () => {
    const { server, editors: [ada] } = await open(1);
    server.store("x", 1); // past this editor
    ada.draw("+a");
    await pass(1000);
    expect(sorted(server.xml)).toBe("ax");
    expect(sorted(ada.shapes)).toBe("ax");
    expect(ada.states.at(-1)).toBe("saved");
  });

  it("also when draw.io cannot merge: the version is opened and the own change put back", async () => {
    const { server, editors: [ada] } = await open(1);
    ada.refusesMerge = true;
    server.store("x", 1);
    ada.draw("+a");
    await pass(1000);
    expect(sorted(server.xml)).toBe("ax");
    expect(ada.loads).toBe(1);
  });

  it("changes that did not arrive are fetched when the other person's save names them", async () => {
    const { server, editors: [ada, ben] } = await open(2);
    ada.live = false;
    ada.draw("+a");
    await pass(1000);
    ben.sync.othersStored(server.revision, false);
    await pass(100);
    expect(sorted(ben.shapes)).toBe("a");
    ben.draw("+b");
    await pass(1000);
    expect(sorted(server.xml)).toBe("ab");
  });

  it("a version that was skipped is never adopted unseen", async () => {
    const { server, editors: [ada] } = await open(1);
    server.store("x", 1);
    server.store("x,y", 2);
    ada.sync.othersStored(3, true); // of the second, and the first never came
    await pass(100);
    expect(sorted(ada.shapes)).toBe("xy");
  });

  it("a version announced while an older one is being fetched is fetched as well", async () => {
    const { server, editors: [ada] } = await open(1);
    server.store("x", 1);
    ada.sync.othersStored(2, false);
    server.store("x,y", 2);
    ada.sync.othersStored(3, false);
    server.store("z", 3);
    ada.sync.replaced();
    ada.sync.replaced();
    await pass(100);
    expect(sorted(ada.shapes)).toBe("z");
    expect(ada.loads).toBeLessThanOrEqual(1);
  });

  it("without a connection nothing is lost, and it is stored when the connection is back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, editors: [ada, ben] } = await open(2);
    server.offline = true;
    ada.live = false;
    ada.draw("+a");
    await pass(1000);
    expect(ada.states.at(-1)).toBe("unsaved");
    server.offline = false;
    ben.draw("+b");
    ada.live = true;
    await pass(SAVE_RETRY_MS);
    expect(sorted(server.xml)).toBe("ab");
    expect(ada.states.at(-1)).toBe("saved");
  });

  it("a diagram an assistant wrote anew is shown as it is", async () => {
    const { server, editors: [ada] } = await open(1, "a,b");
    ada.draw("+c");
    await pass(1000);
    server.store("z", server.revision);
    ada.sync.replaced();
    await pass(100);
    expect(sorted(ada.shapes)).toBe("z");
  });

  it("but not over a change that is not stored yet", async () => {
    const { server, editors: [ada] } = await open(1, "a");
    ada.draw("+b");
    await pass(1000);
    ada.draw("+c");
    server.store("a,z", server.revision);
    ada.sync.replaced();
    await pass(SAVE_AT_LATEST_MS + 1000);
    expect(sorted(server.xml)).toBe("abcz");
  });

  describe("when", () => {
    it("the first change is stored at once, the last of a burst a moment after it", async () => {
      const { server, editors: [ada] } = await open(1);
      ada.draw("+a");
      await pass(100);
      expect(server.saves).toEqual(["a"]);
      ada.draw("+b");
      ada.draw("+c");
      await pass(SAVE_QUIET_MS - 100);
      expect(server.saves).toHaveLength(1);
      expect(ada.states.at(-1)).toBe("unsaved");
      await pass(200);
      expect(server.saves).toEqual(["a", "a,b,c"]);
      await pass(60_000);
      expect(server.saves).toHaveLength(2);
    });

    it("somebody who draws without a pause is saved every three seconds", async () => {
      const { server, editors: [ada] } = await open(1);
      for (let i = 0; i < 25; i++) {
        ada.draw(`+${i}`);
        await pass(500);
      }
      await pass(100);
      expect(server.saves).toHaveLength(5);
    });

    it("a change that is undone again is saved without writing", async () => {
      const { server, editors: [ada] } = await open(1, "a");
      ada.draw("+b");
      ada.draw("-b");
      await pass(5000);
      expect(server.saves).toEqual([]);
      expect(ada.states.at(-1)).toBe("saved");
    });
  });

  describe("leaving", () => {
    const burst = async () => {
      const room = await open(2);
      room.editors[0].draw("+a");
      await pass(500);
      room.editors[0].draw("+b");
      await pass(20);
      expect(room.server.xml).toBe("a");
      return room;
    };

    it.each([
      ["to another page", (ada: Editor) => ada.sync.close()],
      ["by closing the tab", (ada: Editor) => ada.sync.leave()],
      ["by switching to another tab", (ada: Editor) => ada.sync.hide()],
    ])("%s keeps the last change", async (_how, leave) => {
      const { server, editors: [ada] } = await burst();
      leave(ada);
      await pass(100);
      expect(server.xml).toBe("a,b");
    });

    it("while a save is on its way keeps the last change too", async () => {
      const { server, editors: [ada] } = await open(1);
      ada.draw("+a");
      await pass(10);
      ada.draw("+b");
      await pass(10);
      ada.sync.close();
      await pass(500);
      expect(server.xml).toBe("a,b");
    });

    it("gracefulClose stores a pending change before closing", async () => {
      const { server, editors: [ada] } = await open(1);
      ada.draw("+a");
      await pass(0);
      const closing = ada.sync.gracefulClose(undefined, 500);
      await pass(500);
      await closing;
      expect(server.xml).toBe("a");
    });

    it("never writes an old version over what the others have stored since", async () => {
      const { server, editors: [ada, ben] } = await open(2);
      ada.draw("+a");
      await pass(5000);
      ben.draw("+b");
      await pass(5000);
      const saves = server.saves.length;
      ada.sync.close();
      ben.sync.leave();
      await pass(5000);
      expect(server.saves).toHaveLength(saves);
      expect(sorted(server.xml)).toBe("ab");
    });
  });
});
