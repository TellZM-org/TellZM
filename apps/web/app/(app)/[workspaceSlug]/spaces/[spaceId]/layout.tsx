"use client";

import { useSpace } from "../../../../../src/hooks/useSpaces";
import { SpaceSidebar } from "../../../../../src/components/spaces/SpaceSidebar";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useCallback, use } from "react";
import { useLayoutStore } from "../../../../../src/stores/layout.store";

export default function SpaceLayout(
  props: {
    children: React.ReactNode;
    params: Promise<{ workspaceSlug: string; spaceId: string }>;
  }
) {
  const params = use(props.params);

  const {
    children
  } = props;

  const { data: space } = useSpace(params.spaceId);
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const contentTypeFilter = searchParams.get("type");
  const categoryFilter = searchParams.get("category");

  // The space sidebar exists to filter the entry list, so it only belongs on
  // the entry-browsing routes. On settings it was still rendered, leaving
  // content-type and category filters sitting next to a page they cannot
  // filter — and clicking one pushed a ?type= query onto the settings URL
  // that did nothing. Settings gets the full width instead.
  // Hidden on settings (nothing there to filter), and while an entry is open —
  // the entry view takes the whole page, with its own field column.
  const contentFocus = useLayoutStore((s) => s.contentFocus);
  const showSidebar =
    !contentFocus && !/\/spaces\/[^/]+\/settings(\/|$)/.test(pathname ?? "");

  const setFilter = useCallback(
    (key: string, value: string | null) => {
      const p = new URLSearchParams(searchParams.toString());
      if (value) p.set(key, value);
      else p.delete(key);
      router.push(`${pathname}?${p.toString()}`);
    },
    [searchParams, router, pathname],
  );

  return (
    <div className="flex h-full">
      {space && showSidebar && (
        <SpaceSidebar
          space={space}
          contentTypeFilter={contentTypeFilter}
          categoryFilter={categoryFilter}
          onContentTypeFilter={(id) => setFilter("type", id)}
          onCategoryFilter={(id) => setFilter("category", id)}
        />
      )}
      <div className="flex-1 min-w-0 overflow-hidden">{children}</div>
    </div>
  );
}
