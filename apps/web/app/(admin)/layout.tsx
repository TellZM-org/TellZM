"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { usePathname, notFound } from "next/navigation";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAuth } from "@edition/auth";
import {
  LayoutDashboard,
  Users,
  Building2,
  Bot,
  Bell,
  ScrollText,
  ArrowLeft,
  type LucideIcon,
} from "lucide-react";
import {
  adminNavAfterMcp,
  adminNavAfterWorkspaces,
  adminNavBeforeSystemSettings,
} from "@edition/nav";
import { EDITION_NAV_ICONS } from "../../src/lib/edition-nav-icons";
import { setTokenGetter } from "../../src/lib/api-client";
import { API_URL } from "../../src/lib/api-url";



type NavItem = { icon: LucideIcon; label: string; href: string };

function editionNav(specs: typeof adminNavAfterWorkspaces): NavItem[] {
  return specs.map((item) => ({
    label: item.label,
    href: item.href,
    icon: EDITION_NAV_ICONS[item.icon],
  }));
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { getToken, isLoaded } = useAuth();
  const [status, setStatus] = useState<"loading" | "admin" | "denied">("loading");
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
  );

  const NAV_ITEMS = useMemo(
    (): NavItem[] => [
      { icon: LayoutDashboard, label: "Dashboard", href: "/admin" },
      { icon: Users, label: "Users", href: "/admin/users" },
      { icon: ScrollText, label: "Audit", href: "/admin/audit" },
      { icon: Building2, label: "Workspaces", href: "/admin/workspaces" },
      ...editionNav(adminNavAfterWorkspaces),
      { icon: Bot, label: "MCP", href: "/admin/mcp" },
      ...editionNav(adminNavAfterMcp),
      { icon: Bell, label: "Communication channels", href: "/admin/communication-channels" },
      { icon: Bell, label: "Notifications", href: "/admin/notifications" },
      ...editionNav(adminNavBeforeSystemSettings),
    ],
    [],
  );

  // Wire token getter for api client (admin layout is outside Providers)
  useEffect(() => {
    setTokenGetter(() => getToken());
  }, [getToken]);

  useEffect(() => {
    if (!isLoaded) return;
    void (async () => {
      try {
        const token = await getToken();
        const resp = await fetch(`${API_URL}/admin/stats`, {
          credentials: "include",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (resp.ok) {
          setStatus("admin");
        } else {
          setStatus("denied");
        }
      } catch {
        setStatus("denied");
      }
    })();
  }, [isLoaded, getToken]);

  if (status === "loading") {
    return (
      <div className="flex h-screen items-center justify-center bg-bg">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      </div>
    );
  }

  if (status === "denied") {
    notFound();
  }

  return (
    <div className="flex h-screen bg-bg text-text overflow-hidden">
      <aside className="w-[220px] min-w-[220px] border-r border-border bg-surface flex flex-col">
        <div className="p-4 border-b border-border">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-md bg-danger flex items-center justify-center text-white text-xs font-bold">A</div>
            <span className="text-sm font-semibold text-text">Admin Panel</span>
          </div>
        </div>
        <nav className="flex-1 p-2 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const isActive =
              item.href === "/admin"
                ? pathname === "/admin"
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm no-underline transition-colors ${
                  isActive
                    ? "bg-surface-2 text-text font-medium"
                    : "text-text-muted hover:text-text hover:bg-surface-2"
                }`}
              >
                <item.icon size={16} />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="p-2 border-t border-border">
          <Link
            href="/"
            className="flex items-center gap-2 px-3 py-2 rounded-md text-sm text-text-muted hover:text-text hover:bg-surface-2 no-underline transition-colors"
          >
            <ArrowLeft size={16} />
            Back to app
          </Link>
        </div>
      </aside>
      <main className="flex-1 overflow-auto">
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </main>
    </div>
  );
}
