import type { Metadata } from "next";
import {
  buildPublicPagePath,
  fetchPublicPage,
  PublicPageError,
  sanitizeImageUrl,
} from "../../../../src/lib/public-page";
import { PublishedPageClient } from "./PublishedPageClient";
import { isFeatureHidden } from "../../../../src/lib/hidden-features";
import { notFound } from "next/navigation";

/**
 * Public published-page reader (spec 078 T217).
 *
 * Server component shell that computes SEO and `noindex` metadata from
 * GET /public/:workspaceSlug/:pageSlug without any Clerk session, and mounts
 * the self-contained React Query client reader (`PublishedPageClient`).
 */
export const dynamic = "force-dynamic";

type PageParams = {
  params: Promise<{ workspaceSlug: string; pageSlug: string }>;
};

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const params = await props.params;
  if (isFeatureHidden("page_publish")) notFound();
  const { workspaceSlug, pageSlug } = params;
  const canonical = buildPublicPagePath(workspaceSlug, pageSlug);

  try {
    const page = await fetchPublicPage(workspaceSlug, pageSlug);
    const title = page.seoTitle?.trim() || page.pageTitle || "Published page";
    const description = page.seoDescription?.trim() || undefined;
    const ogImage = sanitizeImageUrl(page.socialImageUrl);

    return {
      title,
      ...(description ? { description } : {}),
      ...(page.denyIndexing ? { robots: { index: false, follow: false } } : {}),
      alternates: { canonical },
      openGraph: {
        type: "article",
        url: canonical,
        title,
        ...(description ? { description } : {}),
        ...(ogImage ? { images: [ogImage] } : {}),
      },
    };
  } catch (err) {
    if (err instanceof PublicPageError) {
      if (err.status === 401) {
        return {
          title: "Protected page",
          robots: { index: false, follow: false },
        };
      }
      if (err.status === 410) {
        return {
          title: "Link expired",
          robots: { index: false, follow: false },
        };
      }
    }
    return {
      title: "Page not found",
      robots: { index: false, follow: false },
    };
  }
}

export default async function PublicPublishedPage(props: PageParams) {
  const params = await props.params;
  if (isFeatureHidden("page_publish")) notFound();
  return (
    <PublishedPageClient
      workspaceSlug={params.workspaceSlug}
      pageSlug={params.pageSlug}
    />
  );
}
