import type { MetadataRoute } from "next";
import type { EditionSitePort } from "../edition-types/site";

export const publicRoutePatterns: EditionSitePort["publicRoutePatterns"] = [];

export function sitemapForEdition(_origin: string): MetadataRoute.Sitemap {
  return [];
}

export function robotsForEdition(_origin: string): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}

export const securityTxtEnabled = false;

export function buildSecurityTxt(): string {
  return "";
}

export const notFoundNavLinks: EditionSitePort["notFoundNavLinks"] = [];

export const notFoundFooterLinks: EditionSitePort["notFoundFooterLinks"] = [];

export const arabicSignInLink: EditionSitePort["arabicSignInLink"] = null;

export const arabicSignUpLink: EditionSitePort["arabicSignUpLink"] = null;

/** The company's website. These words stay reserved, so they would be read as a workspace's address. */
const ONLY_ON_CLOUD = new Set(["ar", "blog", "contact", "demo", "login", "pricing", "privacy", "security", "signup", "sso", "terms"]);

export const pathMissingInThisEdition: EditionSitePort["pathMissingInThisEdition"] = (pathname) =>
  ONLY_ON_CLOUD.has(pathname.split("/")[1] ?? "");
