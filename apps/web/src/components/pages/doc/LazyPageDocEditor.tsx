"use client";

/**
 * The page editor, loaded on demand (spec 079, T100). The editor (Tiptap with
 * its extensions, Yjs, the page format package, the node views) is not part
 * of the page route's first load: `next/dynamic` fetches it after the route
 * is drawn, and meanwhile the page's text is drawn read-only in the place the
 * editor takes (`PageTextPlaceholder`). The header is the route's own, so it
 * shows at once.
 *
 * `next/dynamic` gives its loading component no props; the page reaches it
 * through a context set by this wrapper.
 */
import dynamic from "next/dynamic";
import { createContext, useContext } from "react";
import type { PageDTO } from "@axon/shared-types";
import type { PageDocEditorProps } from "./PageDocEditor";
import { PageTextPlaceholder } from "./PageTextPlaceholder";

const LoadingPage = createContext<PageDTO | null>(null);

function Loading() {
  const page = useContext(LoadingPage);
  return page === null ? null : <PageTextPlaceholder page={page} />;
}

const PageDocEditor = dynamic(() => import("./PageDocEditor").then((module) => module.PageDocEditor), { ssr: false, loading: Loading });

export function LazyPageDocEditor(props: PageDocEditorProps) {
  return (
    <LoadingPage.Provider value={props.page}>
      <PageDocEditor {...props} />
    </LoadingPage.Provider>
  );
}
