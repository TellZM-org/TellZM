"use client";

import { use } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Settings, Users, type LucideIcon } from "lucide-react";
import { companySettingsNavAfterMembers } from "@edition/nav";
import { EDITION_NAV_ICONS } from "../../../../../src/lib/edition-nav-icons";
import { useCompanyBySlug } from "../../../../../src/hooks/useCompanyBySlug";

type NavItem = { icon: LucideIcon; label: string; href: string };

const CORE_NAV: NavItem[] = [
  { icon: Settings, label: "General", href: "general" },
  { icon: Users, label: "Members", href: "members" },
];

function editionNav(specs: typeof companySettingsNavAfterMembers, isAdmin: boolean): NavItem[] {
  return specs
    .filter((item) => isAdmin || !item.adminsOnly)
    .map((item) => ({
      label: item.label,
      href: item.href,
      icon: EDITION_NAV_ICONS[item.icon],
    }));
}

export default function CompanySettingsLayout(
  props: {
    children: React.ReactNode;
    params: Promise<{ companySlug: string }>;
  }
) {
  const params = use(props.params);

  const {
    children
  } = props;

  const pathname = usePathname();
  const { data: company } = useCompanyBySlug(params.companySlug);
  const base = `/companies/${params.companySlug}/settings`;
  const isAdmin = company?.callerRole === "OWNER" || company?.callerRole === "ADMIN";
  const NAV = [...CORE_NAV, ...editionNav(companySettingsNavAfterMembers, isAdmin)];
  return (
    <div className="flex h-full">
      <nav className="w-52 min-w-[208px] border-r border-border bg-surface p-3 space-y-0.5 overflow-y-auto">
        <h2 className="px-2 py-1.5 text-xs font-medium text-text-muted uppercase tracking-wider mb-2">
          Company
        </h2>
        {NAV.map((item) => {
          const href = `${base}/${item.href}`;
          const isActive = pathname.startsWith(href);
          return (
            <Link
              key={item.href}
              href={href}
              className={`flex items-center gap-2.5 px-2 py-1.5 rounded-md text-sm transition-colors no-underline ${
                isActive ? "bg-accent/10 text-accent font-medium" : "text-text-muted hover:text-text hover:bg-surface-2"
              }`}
            >
              <item.icon size={16} />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
