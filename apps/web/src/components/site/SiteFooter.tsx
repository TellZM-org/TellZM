import Link from "next/link";
import { siteNavigation } from "@edition/site-navigation";
import { DOC_SECTIONS } from "../../../content/docs/manifest";
import type { SiteLocale, SiteNavGroup } from "../../edition-types/site-navigation";
import { SourceCodeAnchor } from "../layout/SourceCodeLink";
import { TellzmMark } from "./TellzmMark";

/** From the docs' own list, so a new section shows up here by itself. */
const docsGroup: SiteNavGroup = {
  title: "Docs",
  links: DOC_SECTIONS.map((section) => ({
    href: `/docs/${section.pages[0]?.slug ?? ""}`,
    label: section.title,
  })),
};

export function footerGroups(locale: SiteLocale): readonly SiteNavGroup[] {
  const groups = siteNavigation[locale].footer;
  return locale === "en" ? [...groups.slice(0, 1), docsGroup, ...groups.slice(1)] : groups;
}

/** The footer of every page that people can open without signing in. */
export function SiteFooter({ locale = "en" }: { locale?: SiteLocale }) {
  return (
    <footer className="relative z-10 border-t border-border/60 bg-bg">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-10 px-6 py-12 md:flex-row md:justify-between">
        <div className="flex flex-col items-start gap-3 text-sm text-text-muted">
          <TellzmMark />
          <span dir="ltr">© {new Date().getFullYear()} TellZM</span>
          <SourceCodeAnchor />
        </div>
        <nav aria-label={locale === "ar" ? "تذييل الصفحة" : "Footer"} className="grid grid-cols-2 gap-x-12 gap-y-10 sm:auto-cols-max sm:grid-flow-col sm:gap-x-20">
          {footerGroups(locale).map((group) => (
            <div key={group.title}>
              <p className="mb-2 text-sm font-medium text-text">{group.title}</p>
              <ul>
                {group.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      hrefLang={link.hrefLang}
                      className="inline-block rounded-md py-1.5 text-sm text-text-muted no-underline transition-colors hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}
