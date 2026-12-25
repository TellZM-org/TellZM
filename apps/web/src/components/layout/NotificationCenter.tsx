"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { Bell, Check } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { formatDistanceToNow } from "date-fns";
import { api } from "../../lib/api-client";
import { useSocketEvent } from "../../lib/socket";
import { useAccessMayHaveChanged } from "../../lib/useAccessMayHaveChanged";
import { assignLocation } from "../../lib/navigate";
import { safeLinkHref } from "../../lib/public-page";
import { CLOSED_NOTIFICATION, isClosedEntry } from "../../lib/closed-entry";

type Notification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  data: { url?: string } | null;
  isRead: boolean;
  createdAt: string;
  /** About something the person cannot open any more. */
  closed?: boolean;
};

export function NotificationCenter() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [tab, setTab] = useState<"all" | "unread">("all");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState(true);
  const [isOpen, setIsOpen] = useState(false);
  const observerRef = useRef<HTMLDivElement>(null);

  const fetchNotifications = useCallback(async (reset?: boolean) => {
    try {
      const params = new URLSearchParams();
      if (tab === "unread") params.set("unreadOnly", "true");
      params.set("limit", "20");
      if (!reset && cursor) params.set("cursor", cursor);

      const data = await api.get<{ items: Notification[]; nextCursor?: string; unreadCount?: number }>(
        `/notifications?${params.toString()}`,
      );
      if (reset) {
        setNotifications(data.items ?? []);
      } else {
        setNotifications((prev) => [...prev, ...(data.items ?? [])]);
      }
      setCursor(data.nextCursor);
      setHasMore(!!data.nextCursor);
    } catch {
      // silent — notifications are non-critical
    }
  }, [tab, cursor]);

  useEffect(() => {
    if (isOpen) {
      void fetchNotifications(true);
    }
  }, [isOpen, tab]);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const data = await api.get<{ items: Notification[]; unreadCount?: number }>(
        `/notifications?unreadOnly=true&limit=1`,
      );
      const count = data.unreadCount ?? (data.items ?? []).filter((n) => !n.isRead).length;
      setUnreadCount(count);
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    void refreshUnreadCount();
  }, [refreshUnreadCount]);

  useSocketEvent("notification:new", () => {
    void refreshUnreadCount();
  });

  // Entries about a project that closed lose their text (spec 086): the ones on the screen are read again.
  useAccessMayHaveChanged(() => {
    setNotifications([]);
    void refreshUnreadCount();
    if (isOpen) void fetchNotifications(true);
  });

  // Infinite scroll
  useEffect(() => {
    if (!observerRef.current || !hasMore) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        void fetchNotifications();
      }
    });
    observer.observe(observerRef.current);
    return () => observer.disconnect();
  }, [hasMore, fetchNotifications]);

  const markRead = async (id: string) => {
    try {
      await api.patch(`/notifications/${id}/read`, {});
      setNotifications((prev) => prev.map((n) => n.id === id ? { ...n, isRead: true } : n));
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch { /* silent */ }
  };

  const markAllRead = async () => {
    try {
      await api.post(`/notifications/read-all`, {});
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch { /* silent */ }
  };

  const handleClick = (notification: Notification) => {
    if (!notification.isRead) void markRead(notification.id);
    if (isClosedEntry(notification)) return;
    // A notification's address is stored data: go only to a safe one.
    const url = safeLinkHref((notification.data as { url?: unknown } | null)?.url);
    if (url) assignLocation(url);
  };

  return (
    <Popover.Root open={isOpen} onOpenChange={setIsOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label="Notifications" data-guide="notifications" className="relative p-2 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)] transition-colors">
          <Bell size={18} />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-danger-fill)] text-[10px] font-bold text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="w-[380px] max-h-[480px] overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg z-50 flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)]">
            <h3 className="text-sm font-semibold text-[var(--color-text)]">Notifications</h3>
            <button type="button" onClick={() => void markAllRead()} className="text-xs text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]">
              Mark all read
            </button>
          </div>

          {/* Tabs */}
          <div className="flex border-b border-[var(--color-border)]">
            {(["all", "unread"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => { setTab(t); setCursor(undefined); }}
                className={`flex-1 py-2 text-xs font-medium capitalize transition-colors ${tab === t ? "text-[var(--color-accent)] border-b-2 border-[var(--color-accent)]" : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"}`}
              >
                {t}
              </button>
            ))}
          </div>

          {/* List */}
          <div className="flex-1 overflow-y-auto">
            {notifications.length === 0 ? (
              <div className="py-8 text-center text-sm text-[var(--color-text-muted)]">No notifications</div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => handleClick(n)}
                  className={`w-full text-left px-4 py-3 border-b border-[var(--color-border)] hover:bg-[var(--color-surface-2)] transition-colors flex items-start gap-3 ${!n.isRead ? "bg-[var(--color-accent)]/5" : ""}`}
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-[var(--color-text)] truncate">{isClosedEntry(n) ? CLOSED_NOTIFICATION : n.title}</p>
                    {n.body && !isClosedEntry(n) && <p className="text-xs text-[var(--color-text-muted)] mt-0.5 truncate">{n.body}</p>}
                    <p className="text-xs text-[var(--color-text-muted)] mt-1">{formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}</p>
                  </div>
                  {!n.isRead && <div className="mt-1.5 w-2 h-2 rounded-full bg-[var(--color-accent)] flex-shrink-0" />}
                  {n.isRead && <Check size={14} className="mt-1.5 text-[var(--color-text-muted)] flex-shrink-0" />}
                </button>
              ))
            )}
            {hasMore && <div ref={observerRef} className="h-4" />}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
