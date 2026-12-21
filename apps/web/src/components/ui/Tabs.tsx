"use client";

import { useState } from "react";

type Tab = {
  key: string;
  label: string;
  count?: number;
};

type TabsProps = {
  tabs: Tab[];
  defaultTab?: string;
  onChange?: (key: string) => void;
  children?: (activeTab: string) => React.ReactNode;
};

export function Tabs({ tabs, defaultTab, onChange, children }: TabsProps) {
  const [active, setActive] = useState(defaultTab ?? tabs[0]?.key ?? "");

  const handleChange = (key: string) => {
    setActive(key);
    onChange?.(key);
  };

  return (
    <div>
      <div className="flex border-b border-border">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => handleChange(tab.key)}
            className={`px-4 py-2 text-sm font-medium transition-colors ${
              active === tab.key
                ? "text-accent border-b-2 border-accent"
                : "text-text-muted hover:text-text"
            }`}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span className="ml-1.5 text-xs text-text-muted">({tab.count})</span>
            )}
          </button>
        ))}
      </div>
      {children?.(active)}
    </div>
  );
}
