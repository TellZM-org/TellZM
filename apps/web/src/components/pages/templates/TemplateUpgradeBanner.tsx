"use client";

import { ArrowUp, X, Eye } from "lucide-react";

type Props = {
  templateName: string;
  currentVersion: number;
  latestVersion: number;
  onAccept: () => void;
  onDismiss: () => void;
  onPreview: () => void;
  isUpgrading?: boolean;
};

export default function TemplateUpgradeBanner({
  templateName, currentVersion, latestVersion,
  onAccept, onDismiss, onPreview, isUpgrading,
}: Props) {
  return (
    <div className="flex items-center gap-3 px-4 py-3 bg-accent/10 border border-accent/20 rounded-lg mx-6 mt-4">
      <ArrowUp size={16} className="text-accent flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm text-text">
          <span className="font-medium">{templateName}</span> has a new version (v{latestVersion}).
          You&apos;re on v{currentVersion}.
        </p>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <button type="button" onClick={onPreview} className="flex items-center gap-1 px-3 py-1.5 text-xs text-text-muted hover:text-text rounded-md hover:bg-surface-2">
          <Eye size={12} />
          Preview
        </button>
        <button
          type="button"
          onClick={onAccept}
          disabled={isUpgrading}
          className="px-3 py-1.5 text-xs bg-accent text-white rounded-md hover:bg-accent-hover disabled:opacity-50"
        >
          {isUpgrading ? "Upgrading..." : "Accept"}
        </button>
        <button type="button" onClick={onDismiss} className="p-1 rounded hover:bg-surface-2 text-text-muted">
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
