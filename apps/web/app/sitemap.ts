import type { MetadataRoute } from "next";
import { sitemapForEdition } from "@edition/site";
import { getSiteOrigin } from "../src/lib/site-url";

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapForEdition(getSiteOrigin());
}
