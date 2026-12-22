import type { ReactNode } from "react";
import type { EditionSiteLink } from "../../edition-types/site";
import type { SiteLocale } from "../../edition-types/site-navigation";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";

type Props = {
  children: ReactNode;
  locale?: SiteLocale;
  otherLanguage?: EditionSiteLink;
  /** For the page's <main>. */
  className?: string;
};

/**
 * Header, page and footer of a public page. The header stands outside <main>: it stays at the top while
 * scrolling, which an ancestor with `overflow-x-hidden` (most pages' <main>) would prevent.
 */
export function SiteShell({ children, locale = "en", otherLanguage, className = "" }: Props) {
  const language = locale === "ar" ? ({ lang: "ar", dir: "rtl" } as const) : {};
  return (
    <div {...language} className="flex min-h-screen flex-col bg-bg text-text">
      <SiteHeader locale={locale} otherLanguage={otherLanguage} />
      <main id="content" {...language} className={`relative flex-1 ${className}`}>
        {children}
      </main>
      <SiteFooter locale={locale} />
    </div>
  );
}
