"use client";

import { Sun, Moon, Monitor, Check } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { usePreferredTheme } from "./ThemeProvider";
import type { ThemePreference } from "../../lib/theme";

const OPTIONS: Array<{ value: ThemePreference; label: string; Icon: typeof Sun }> = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
];

/**
 * Inline submenu rendered inside the existing user-menu DropdownMenu in TopBar.
 * Renders as a list of three items; the active one is checked.
 */
export function ThemeSwitcherItems() {
  const { stored, setTheme } = usePreferredTheme();
  const active: ThemePreference = stored ?? "system";

  return (
    <>
      <div className="px-2 py-1">
        <span className="text-[10px] text-text-muted uppercase tracking-wider">Appearance</span>
      </div>
      {OPTIONS.map(({ value, label, Icon }) => {
        const isActive = active === value;
        return (
          <DropdownMenu.Item
            key={value}
            className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
            onSelect={(e) => {
              e.preventDefault(); // keep the menu open after selection
              setTheme(value);
            }}
          >
            <Icon size={14} className="text-text-muted" />
            <span className="flex-1">{label}</span>
            {isActive && <Check size={14} className="text-accent" />}
          </DropdownMenu.Item>
        );
      })}
    </>
  );
}
