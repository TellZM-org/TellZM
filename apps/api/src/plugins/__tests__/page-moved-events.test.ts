/** Who hears that a page went to another project (spec 086): both sides, and nobody learns the other one. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { setRealtimeSocketService } from "../../lib/realtime-slot.js";
import { emitAboutPage, emitPageLeft, pageRoom } from "../../services/page/page-live.js";
import { movePage } from "../../services/page/page.service.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { liveConnections, type LiveTab } from "./live-connections.js";

let w: AccessWorld;
let live: Awaited<ReturnType<typeof liveConnections>>;
let lena: string;
let olafTab: LiveTab;
let lenaTab: LiveTab;

beforeEach(async () => {
  w = await accessWorld();
  live = await liveConnections();
  setRealtimeSocketService(() => live.app.socketService);
  lena = await w.person("Lena", { view: "own" });
});
afterEach(async () => {
  setRealtimeSocketService(null);
  await live.close();
});

/** As the route does it. */
async function move(pageId: string, projectId: string | null) {
  const before = await pageRoom(prisma, pageId);
  const result = await movePage(prisma, pageId, { projectId }, w.owner);
  if ("error" in result) throw new Error(result.message);
  await emitAboutPage(prisma, pageId, "page:moved");
  await emitPageLeft(prisma, pageId, before);
  await live.arrived(olafTab, lenaTab);
  return { olaf: olafTab.events.splice(0), lena: lenaTab.events.splice(0) };
}

it("tells those who had the page that it left, with its id only", async () => {
  const [mine, closed] = [await w.project([lena]), await w.project()];
  const { id: pageId } = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Wanders", ownerId: w.owner, projectId: mine } });
  [olafTab, lenaTab] = await Promise.all([live.tab(w.owner, w.workspaceId), live.tab(lena, w.workspaceId)]);
  const left = [{ event: "page:left", payload: { pageId } }];

  expect((await move(pageId, closed)).lena).toEqual(left);
  expect((await move(pageId, null)).lena).toEqual([{ event: "page:moved", payload: { pageId } }]);
  const out = await move(pageId, closed);
  expect(out.lena).toEqual(left);
  expect(out.olaf.map((entry) => entry.event)).toEqual(["page:moved", "page:left"]);
  // The project stays the same: nobody lost the page.
  expect((await move(pageId, closed)).lena).toEqual([]);
});
