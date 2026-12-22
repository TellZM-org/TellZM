"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { useAuth } from "@edition/auth";
import { siteNavigation } from "@edition/site-navigation";
import type { EditionSiteLink } from "../../edition-types/site";
import type { SiteLocale } from "../../edition-types/site-navigation";
import { TellzmMark } from "./TellzmMark";

const TEXT: Record<SiteLocale, { home: string; nav: string; skip: string; open: string; close: string; app: string }> = {
  en: { home: "TellZM home", nav: "Primary", skip: "Skip to content", open: "Open menu", close: "Close menu", app: "Open TellZM" },
  ar: { home: "الصفحة الرئيسية لـ TellZM", nav: "التنقّل الرئيسي", skip: "تخطَّ إلى المحتوى", open: "فتح القائمة", close: "إغلاق القائمة", app: "افتح TellZM" },
};

const RING =
  "rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** "page" on the page itself, "true" on a page below it, nothing elsewhere. */
export function currentState(pathname: string | null, href: string): "page" | "true" | undefined {
  if (pathname === href) return "page";
  return pathname?.startsWith(`${href}/`) ? "true" : undefined;
}

type Props = {
  locale?: SiteLocale;
  /** The same page in the other language. Leave out when there is none. */
  otherLanguage?: EditionSiteLink;
};

/** The header of every page that people can open without signing in. */
export function SiteHeader({ locale = "en", otherLanguage }: Props) {
  const nav = siteNavigation[locale];
  const text = TEXT[locale];
  const pathname = usePathname();
  const { isLoaded, isSignedIn } = useAuth();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  // The header of the docs and of the blog stays mounted from page to page.
  useEffect(() => setOpen(false), [pathname]);

  const signedIn = isLoaded && isSignedIn;
  const main = signedIn ? { href: "/", label: text.app } : (nav.signUp ?? nav.signIn);
  const second = signedIn || !nav.signUp ? null : nav.signIn;

  return (
    <header
      className="sticky top-0 z-30 border-b border-border/60 bg-bg/90 backdrop-blur-md"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        toggle.current?.focus();
      }}
    >
      <a
        href="#content"
        className={`sr-only start-4 top-2 focus:not-sr-only focus:absolute focus:z-10 focus:bg-surface-2 focus:px-4 focus:py-2 focus:text-sm focus:text-text ${RING}`}
      >
        {text.skip}
      </a>
      <div className="mx-auto flex h-14 max-w-[1200px] items-center gap-2 px-6">
        <Link href="/" aria-label={text.home} className={`me-4 flex no-underline ${RING}`}>
          <TellzmMark />
        </Link>

        <nav aria-label={text.nav} className="hidden h-full items-center md:flex">
          {nav.header.map((link) => {
            const current = currentState(pathname, link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                hrefLang={link.hrefLang}
                aria-current={current}
                className={`relative flex h-full items-center px-3 text-sm no-underline transition-colors ${RING} ${
                  current ? "text-text" : "text-text-muted hover:text-text"
                }`}
              >
                {link.label}
                {current && <span aria-hidden="true" className="absolute inset-x-3 -bottom-px h-0.5 bg-accent" />}
              </Link>
            );
          })}
        </nav>

        <div className="ms-auto flex items-center gap-1">
          {otherLanguage && (
            <Link
              href={otherLanguage.href}
              hrefLang={otherLanguage.hrefLang}
              lang={otherLanguage.lang}
              dir={otherLanguage.dir}
              className={`px-3 py-2 text-sm text-text-muted no-underline transition-colors hover:text-text ${RING}`}
            >
              {otherLanguage.label}
            </Link>
          )}
          {second && (
            <Link
              href={second.href}
              className={`hidden px-3 py-2 text-sm text-text-muted no-underline transition-colors hover:text-text md:block ${RING}`}
            >
              {second.label}
            </Link>
          )}
          <Link
            href={main.href}
            className={`whitespace-nowrap bg-accent px-3.5 py-2 text-sm font-medium text-white no-underline transition-colors hover:bg-accent-hover ${RING}`}
          >
            {main.label}
          </Link>
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? text.close : text.open}
            onClick={() => setOpen(!open)}
            className={`-me-2 ms-1 flex size-10 items-center justify-center text-text md:hidden ${RING}`}
          >
            {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {open && (
        <nav
          id="site-menu"
          aria-label={text.nav}
          className="absolute inset-x-0 top-full max-h-[calc(100dvh-3.5rem)] overflow-y-auto border-b border-border bg-bg px-6 py-3 md:hidden"
        >
          <ul>
            {[...nav.header, ...(second ? [second] : [])].map((link) => {
              const current = currentState(pathname, link.href);
              return (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    hrefLang={link.hrefLang}
                    aria-current={current}
                    onClick={() => setOpen(false)}
                    className={`-mx-3 flex min-h-11 items-center px-3 text-base no-underline ${RING} ${
                      current ? "bg-surface-2 text-text" : "text-text-muted"
                    }`}
                  >
                    {link.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
    </header>
  );
}
