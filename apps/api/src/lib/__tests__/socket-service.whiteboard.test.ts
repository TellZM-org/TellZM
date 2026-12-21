import { describe, it, expect, vi } from "vitest";
import { SocketService } from "../socket-service.js";

function fakeIo() {
  const calls: { room?: string; except?: string; event?: string; payload?: unknown }[] = [];
  const chain = (room: string, except?: string) => ({
    except: (id: string) => chain(room, id),
    emit: (event: string, payload: unknown) => { calls.push({ room, except, event, payload }); },
  });
  return { io: { to: (room: string) => chain(room) } as never, calls };
}

describe("SocketService.emitToWhiteboard", () => {
  it("emits to the whiteboard room", () => {
    const { io, calls } = fakeIo();
    new SocketService(io).emitToWhiteboard("wb1", "whiteboard:presence", { x: 1 });
    expect(calls).toEqual([{ room: "whiteboard:wb1", except: undefined, event: "whiteboard:presence", payload: { x: 1 } }]);
  });
  it("excludes the sender socket when asked", () => {
    const { io, calls } = fakeIo();
    new SocketService(io).emitToWhiteboard("wb1", "e", { a: 1 }, "sock9");
    expect(calls[0]).toMatchObject({ room: "whiteboard:wb1", except: "sock9" });
  });
});
