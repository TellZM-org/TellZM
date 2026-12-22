import type { SiteNavigation, SiteNavigationPort } from "../edition-types/site-navigation";

const navigation: SiteNavigation = {
  header: [{ href: "/docs", label: "Docs" }],
  footer: [],
  signIn: { href: "/sign-in", label: "Sign in" },
  signUp: null,
};

/** An installation has no website in another language. */
export const siteNavigation: SiteNavigationPort["siteNavigation"] = { en: navigation, ar: navigation };
