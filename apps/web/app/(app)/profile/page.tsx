"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { User, Loader2, Check, Shield } from "lucide-react";
import { api, ApiError } from "../../../src/lib/api-client";
import { EmailPreferencesSection } from "../../../src/components/profile/EmailPreferencesSection";

type UserProfile = {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  workingDays: number[];
  timezone: string | null;
  createdAt: string;
};

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_WEEKDAYS = [1, 2, 3, 4, 5]; // Mon-Fri

export default function ProfilePage() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [name, setName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [workingDays, setWorkingDays] = useState<number[]>(DEFAULT_WEEKDAYS);
  const [timezone, setTimezone] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const data = await api.get<UserProfile>("/users/me");
        setProfile(data);
        setName(data.name ?? "");
        setAvatarUrl(data.avatarUrl ?? "");
        setWorkingDays(data.workingDays?.length > 0 ? data.workingDays : DEFAULT_WEEKDAYS);
        setTimezone(data.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
      } catch {
        setMessage({ type: "error", text: "Failed to load profile" });
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const updated = await api.patch<UserProfile>("/users/me", {
        name: name || undefined,
        avatarUrl: avatarUrl || null,
        workingDays,
        timezone: timezone || undefined,
      });
      setProfile(updated);
      setMessage({ type: "success", text: "Profile updated successfully" });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to update profile";
      setMessage({ type: "error", text: msg });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto py-8 px-4">
      <h1 className="text-xl font-semibold text-[var(--color-text)] mb-6 flex items-center gap-2">
        <User size={20} /> Profile
      </h1>

      {message && (
        <div
          className={`mb-4 px-4 py-2 rounded-md text-sm ${
            message.type === "success"
              ? "bg-[var(--color-success)]/10 text-[var(--color-success)]"
              : "bg-[var(--color-danger)]/10 text-[var(--color-danger)]"
          }`}
        >
          {message.type === "success" && <Check size={14} className="inline mr-1" />}
          {message.text}
        </div>
      )}

      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6 space-y-4">
        <div>
          <label className="block text-sm font-medium text-[var(--color-text-muted)] mb-1">
            Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-[var(--color-text-muted)] mb-1">
            Email
          </label>
          <input
            type="email"
            value={profile?.email ?? ""}
            readOnly
            className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-muted)] text-sm cursor-not-allowed"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-[var(--color-text-muted)] mb-1">
            Avatar URL
          </label>
          <input
            type="url"
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
            placeholder="https://example.com/avatar.png"
            className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
          />
        </div>

        {/* Working Days */}
        <div>
          <label className="block text-sm font-medium text-[var(--color-text-muted)] mb-2">
            Working Days
          </label>
          <div className="flex gap-1 mb-2">
            {DAY_LABELS.map((day, i) => {
              const selected = workingDays.includes(i);
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => {
                    setWorkingDays(selected
                      ? workingDays.filter((d) => d !== i)
                      : [...workingDays, i].sort()
                    );
                  }}
                  className={`w-10 h-10 text-xs font-medium rounded-md transition-colors ${
                    selected
                      ? "bg-[var(--color-accent)] text-white"
                      : "bg-[var(--color-bg)] border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                  }`}
                >
                  {day}
                </button>
              );
            })}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setWorkingDays([1, 2, 3, 4, 5])}
              className="text-[10px] text-[var(--color-accent)] hover:underline"
            >
              Weekdays
            </button>
            <button
              type="button"
              onClick={() => setWorkingDays([0, 1, 2, 3, 4, 5, 6])}
              className="text-[10px] text-[var(--color-accent)] hover:underline"
            >
              Every day
            </button>
          </div>
        </div>

        {/* Timezone */}
        <div>
          <label className="block text-sm font-medium text-[var(--color-text-muted)] mb-1">
            Timezone
          </label>
          <input
            type="text"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="e.g., America/New_York"
            className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
          />
          <p className="text-[10px] text-[var(--color-text-muted)] mt-1">
            Auto-detected: {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="px-4 py-2 rounded-md bg-[var(--color-accent)] text-white text-sm font-medium hover:bg-[var(--color-accent-hover)] transition-colors disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save Changes"}
        </button>
      </div>

      <div className="mt-4">
        <EmailPreferencesSection />
      </div>

      <div className="mt-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
        <h2 className="text-sm font-medium text-[var(--color-text)] mb-1 flex items-center gap-2">
          <Shield size={16} className="text-[var(--color-text-muted)]" /> Account security
        </h2>
        <p className="text-xs text-[var(--color-text-muted)] mb-3">
          Password, two-factor authentication and active sessions.
        </p>
        <Link
          href="/account/security"
          className="text-sm text-[var(--color-accent)] hover:underline"
        >
          Manage account security →
        </Link>
      </div>
    </div>
  );
}
