import type { EditionSiteLink } from "./site";

export type SiteLocale = "en" | "ar";

export type SiteNavGroup = { title: string; links: readonly EditionSiteLink[] };

/** Where the header and the footer of the public pages lead. Only pages this edition has. */
export type SiteNavigation = {
  header: readonly EditionSiteLink[];
  /** The English footer adds the sections of the docs by itself, after the first group. */
  footer: readonly SiteNavGroup[];
  signIn: EditionSiteLink;
  /** Null when people get in by invitation. */
  signUp: EditionSiteLink | null;
};

export type SiteNavigationPort = { siteNavigation: Record<SiteLocale, SiteNavigation> };
