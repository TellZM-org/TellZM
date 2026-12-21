import type { MetadataRoute } from "next";

/** A marketing or legal link core UI may show when this edition exposes the page. */
export type EditionSiteLink = {
  href: string;
  label: string;
  hrefLang?: string;
  lang?: string;
  dir?: "rtl" | "ltr";
};

export type EditionSitePort = {
  /** Extra `createRouteMatcher` patterns for this edition (merged in middleware). */
  publicRoutePatterns: readonly string[];
  sitemapForEdition: (origin: string) => MetadataRoute.Sitemap;
  robotsForEdition: (origin: string) => MetadataRoute.Robots;
  /** When false, `/.well-known/security.txt` answers 404. */
  securityTxtEnabled: boolean;
  buildSecurityTxt: (now?: Date, origin?: string) => string;
  /** Header links on the 404 page (docs stays in core). */
  notFoundNavLinks: readonly EditionSiteLink[];
  /** Footer links on the 404 page. */
  notFoundFooterLinks: readonly EditionSiteLink[];
  arabicSignInLink: EditionSiteLink | null;
  arabicSignUpLink: EditionSiteLink | null;
  /** True when this edition has no page at `pathname` (middleware should serve 404). */
  pathMissingInThisEdition: (pathname: string) => boolean;
};
