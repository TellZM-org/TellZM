"use client";

import { useCallback } from "react";
import { Bell, BellOff } from "lucide-react";
import { usePageSubscription, useTogglePageSubscription } from "../../hooks/usePages";

type Props = {
  pageId: string;
};

export function PageSubscribeButton({ pageId }: Props) {
  const { data } = usePageSubscription(pageId);
  const toggle = useTogglePageSubscription(pageId);

  const isSubscribed = data?.subscribed ?? false;

  const handleToggle = useCallback(() => {
    toggle.mutate();
  }, [toggle]);

  return (
    <button
      type="button"
      onClick={handleToggle}
      disabled={toggle.isPending}
      className={`p-1.5 rounded hover:bg-surface-2 transition-colors ${
        toggle.isPending ? "opacity-50" : ""
      }`}
      title={isSubscribed ? "Unsubscribe" : "Subscribe to updates"}
    >
      {isSubscribed ? (
        <Bell size={15} className="text-accent" fill="currentColor" />
      ) : (
        <BellOff size={15} className="text-text-muted" />
      )}
    </button>
  );
}
