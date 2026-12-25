"use client";

import { usePathname } from "next/navigation";
import { Providers } from "../../src/lib/providers";
import { Sidebar } from "../../src/components/layout/Sidebar";
import { TopBar } from "../../src/components/layout/TopBar";
import { ShellBannerOuter, ShellBannerInner } from "@edition/shell";
import { SocketBridge } from "../../src/lib/socket-bridge";
import { GuideHost } from "../../src/components/guide/GuideHost";
import { CommandPalette } from "../../src/components/layout/CommandPalette";
import { LastWorkspaceTracker } from "../../src/components/layout/LastWorkspaceTracker";
import { VersionHistoryPanel } from "../../src/components/versions/VersionHistoryPanel";
import { useLayoutStore } from "../../src/stores/layout.store";
import { parseRoute } from "../../src/lib/route-segments";
import { useWorkspaces } from "../../src/hooks/useWorkspace";

function CommandPaletteHost() {
  const pathname = usePathname() ?? "";
  const { workspaceSlug } = parseRoute(pathname);
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === workspaceSlug);
  return (
    <CommandPalette workspaceSlug={workspaceSlug ?? ""} workspaceId={workspace?.id} />
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const fullScreen = useLayoutStore((s) => s.fullScreen);
  return (
    <Providers>
      <div className="flex flex-col h-screen bg-bg text-text overflow-hidden">
        <ShellBannerOuter />
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <SocketBridge />
          <LastWorkspaceTracker />
          <CommandPaletteHost />
          {!fullScreen && <Sidebar />}
          <div className="flex flex-col flex-1 min-w-0">
            {!fullScreen && <TopBar />}
            {!fullScreen && <ShellBannerInner />}
            <main className="flex-1 overflow-auto">{children}</main>
          </div>
        </div>
        <VersionHistoryPanel />
        <GuideHost />
      </div>
    </Providers>
  );
}
