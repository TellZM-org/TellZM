/**
 * Live changes the server has not acknowledged, handed to a REST saver when
 * nobody is signed in any more (spec 079, batch A fix round 1).
 *
 * A session that ends (it expired, or a sign-out) must not send anything more
 * of that person (trap 10), so the live provider is destroyed. Its typing that
 * the server had not acknowledged (typed offline, say) is not lost with it: it
 * becomes a REST saver of the page, which waits while nobody is signed in
 * (`saverRegistry`: suspended, pending, leaving asks). The same person back:
 * it saves. Another person: the registry drops it, unsent.
 *
 * The saver starts from what the server had acknowledged (`before`) at the
 * version of the last join, and holds the document as it is now. Its first
 * save is likely to meet a newer version (the live document was stored
 * since); then it reads the page again and puts only the blocks changed here
 * onto that read (`liveCarry.ts`), as the hand-over of a socket gone for good
 * does (C3, I-B).
 */
import { yDocToDoc } from "@axon/page-doc";
import { carryOnto } from "./liveCarry";
import type { LiveCarry } from "./liveCarry";
import type { PageLiveProvider } from "./PageLiveProvider";
import { documentFromRows } from "./saveBody";
import { attachSaver, createSaver } from "./saverRegistry";

/**
 * Hands the provider's unacknowledged changes to a REST saver; whether there were any. Does not destroy the provider.
 * `owner`: the person who typed them; the saver sends them only as that person (T101).
 */
export function handOverToSaver(provider: PageLiveProvider, owner?: string): boolean {
  const changes = provider.unconfirmedChanges();
  if (changes === null) return false;
  let carry: LiveCarry;
  try {
    carry = { base: yDocToDoc(changes.before), mine: yDocToDoc(changes.now) };
  } catch {
    return false;
  } finally {
    changes.before.destroy();
    changes.now.destroy();
  }
  const { base, mine } = carry;
  const saver = createSaver({
    pageId: provider.pageId,
    initialDoc: base,
    baseVersion: provider.joinedVersion(),
    ...(owner !== undefined ? { owner } : {}),
    recarry: (fresh, now) => {
      const server = documentFromRows(fresh.blocks ?? []);
      const handed = carryOnto(server, { base, mine: now });
      if (handed.kind === "conflict") return null;
      return handed.kind === "same" ? server : handed.doc;
    },
  });
  // Kept by the registry from the attach on; with nobody signed in it is suspended there and sends nothing.
  const detach = attachSaver(saver, { document: () => mine, giveNewIds: () => null });
  saver.onDocChange(mine);
  detach();
  return true;
}
