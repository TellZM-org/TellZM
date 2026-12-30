"use client";

import Link from "next/link";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { BookOpen, Compass, HelpCircle, Mail } from "lucide-react";
import { HELP_LINKS, type HelpLink } from "../../lib/help-links";
import { useGuideStore } from "../../stores/guide.store";

const ITEM = "flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-text hover:bg-surface-2 focus:bg-surface-2 cursor-pointer outline-none";

type Props = {
  /** `menu`: a line at the bottom of the side menu. `icon`: the icon alone, for a folded menu and the top bar. */
  look: "menu" | "icon";
  side: "top" | "right" | "bottom";
  className?: string;
  /** Before the guide opens. */
  onGuide?: () => void;
};

/** Help: the guide, the articles and the contact. Always in the accent colour, so that people who look for help see it. */
export function HelpMenu({ look, side, className = "", onGuide }: Props) {
  const openGuide = useGuideStore((state) => state.openList);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="Help"
          title="Help"
          data-guide="help"
          className={`flex items-center gap-3 rounded-md border border-accent/40 bg-accent/10 px-2 py-1.5 text-sm font-medium text-accent transition-colors hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            look === "icon" ? "justify-center" : ""
          } ${className}`}
        >
          <HelpCircle size={18} aria-hidden />
          {look === "menu" && <span>Help</span>}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side={side}
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="w-60 rounded-lg border border-border bg-surface p-1 shadow-lg z-50"
        >
          <DropdownMenu.Label className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
            Help
          </DropdownMenu.Label>
          <DropdownMenu.Item
            onSelect={() => {
              onGuide?.();
              openGuide();
            }}
            className={ITEM}
          >
            <Compass size={14} className="text-accent shrink-0" aria-hidden />
            <span className="truncate">Show me around</span>
          </DropdownMenu.Item>
          <HelpLinks kind="doc" />
          <HelpLinks kind="contact" />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function HelpLinks({ kind }: { kind: HelpLink["kind"] }) {
  const Icon = kind === "doc" ? BookOpen : Mail;
  return (
    <>
      <DropdownMenu.Separator className="h-px bg-border my-1" />
      {HELP_LINKS.filter((item) => item.kind === kind).map((item) => (
        <DropdownMenu.Item key={item.id} asChild>
          <Link href={item.href} className={`${ITEM} no-underline`}>
            <Icon size={14} className="text-text-muted shrink-0" aria-hidden />
            <span className="truncate">{item.title}</span>
          </Link>
        </DropdownMenu.Item>
      ))}
    </>
  );
}
