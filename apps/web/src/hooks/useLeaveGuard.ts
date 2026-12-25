"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { ask, type Question } from "../lib/question";

/** The question asked before leaving a page that holds unsaved edits. */
export const LEAVE_QUESTION: Question = {
  title: "Leave without saving?",
  message: "This workflow has unsaved edits. Leaving now discards them.",
  confirm: "Leave",
  cancel: "Stay",
  tone: "danger",
};

/** The pages on the screen that guard their edits: is there something unsaved? */
const guards = new Set<{ readonly current: boolean }>();

/** For code that opens another page by itself: asks first when unsaved edits would be lost. False means stay. */
export async function mayLeavePage(): Promise<boolean> {
  return Array.from(guards).some((dirty) => dirty.current) ? ask(LEAVE_QUESTION) : true;
}

/**
 * While `dirty` is true, the page guards its unsaved edits:
 * - closing or reloading the tab gets the browser's own prompt (`beforeunload`);
 * - a link to another page of the app is held, and the app's dialog asks first. Only "Leave"
 *   goes on to that page; "Stay" leaves the page as it is.
 *
 * Not covered: the browser's back and forward buttons, and a navigation the code makes without a
 * link (a router push from elsewhere; it asks `mayLeavePage` first). Those would need the router's own blocking, which this
 * Next.js version does not offer.
 */
export function useLeaveGuard(dirty: boolean): void {
  const router = useRouter();
  const dirtyRef = useRef(dirty);
  const askingRef = useRef(false);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    guards.add(dirtyRef);
    return () => {
      guards.delete(dirtyRef);
    };
  }, []);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };

    const onClick = (event: MouseEvent) => {
      if (!dirtyRef.current || askingRef.current) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target !== "" && anchor.target !== "_self") return;
      const url = new URL(anchor.href);
      if (url.origin !== window.location.origin) return;
      // The same page (a hash change, or a link to where the person already is) leaves nothing behind.
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;

      // Stopped in the capture phase, so the link's own handler never runs before the answer.
      event.preventDefault();
      event.stopPropagation();
      const path = `${url.pathname}${url.search}${url.hash}`;
      askingRef.current = true;
      void ask(LEAVE_QUESTION).then((leave) => {
        askingRef.current = false;
        if (!leave) return;
        dirtyRef.current = false;
        router.push(path);
      });
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [router]);
}
