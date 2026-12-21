"use client";

import { useEffect, useState } from "react";
import { gregorianToHijri, hijriToGregorian } from "@axon/shared-types";

const HIJRI_MONTHS = [
  "Muharram",
  "Safar",
  "Rabi' al-awwal",
  "Rabi' al-thani",
  "Jumada al-awwal",
  "Jumada al-thani",
  "Rajab",
  "Sha'ban",
  "Ramadan",
  "Shawwal",
  "Dhu al-Qi'dah",
  "Dhu al-Hijjah",
];

/**
 * Picks an Umm al-Qura Hijri date and exposes the Gregorian equivalent.
 * Both `value` (Gregorian ISO date) and `onChange` are in the Gregorian domain
 * — this matches how the rest of the app stores dates. The picker just adds
 * the Hijri input affordance + the Greg readout.
 */
export function HijriDatePicker({
  value,
  onChange,
  label = "Hijri date",
}: {
  /** Gregorian ISO YYYY-MM-DD. */
  value: string | null;
  onChange: (gregorianISO: string) => void;
  label?: string;
}) {
  const [hijriY, setHijriY] = useState(1447);
  const [hijriM, setHijriM] = useState(9); // Ramadan default — common use case
  const [hijriD, setHijriD] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [previewGreg, setPreviewGreg] = useState<string | null>(null);

  // Hydrate Hijri inputs from incoming Gregorian value.
  useEffect(() => {
    if (!value) return;
    try {
      const [y, m, d] = value.split("-").map((s) => parseInt(s, 10));
      if (y === undefined || m === undefined || d === undefined) return;
      const h = gregorianToHijri(new Date(Date.UTC(y, m - 1, d)));
      setHijriY(h.year);
      setHijriM(h.month);
      setHijriD(h.day);
      setPreviewGreg(value);
    } catch {
      // out-of-range — leave defaults
    }
  }, [value]);

  // Re-compute Greg preview whenever Hijri inputs change.
  useEffect(() => {
    try {
      const greg = hijriToGregorian(hijriY, hijriM, hijriD);
      const iso = greg.toISOString().slice(0, 10);
      setPreviewGreg(iso);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setPreviewGreg(null);
    }
  }, [hijriY, hijriM, hijriD]);

  const apply = () => {
    if (previewGreg) onChange(previewGreg);
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">{label}</label>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={1346}
          max={1523}
          value={hijriY}
          onChange={(e) => setHijriY(parseInt(e.target.value, 10) || 1447)}
          className="w-20 px-2 py-1 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded"
          aria-label="Hijri year"
        />
        <select
          value={hijriM}
          onChange={(e) => setHijriM(parseInt(e.target.value, 10))}
          className="px-2 py-1 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded"
          aria-label="Hijri month"
        >
          {HIJRI_MONTHS.map((m, i) => (
            <option key={m} value={i + 1}>
              {i + 1}. {m}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={1}
          max={30}
          value={hijriD}
          onChange={(e) => setHijriD(parseInt(e.target.value, 10) || 1)}
          className="w-16 px-2 py-1 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded"
          aria-label="Hijri day"
        />
        <button
          type="button"
          onClick={apply}
          disabled={!previewGreg}
          className="px-3 py-1 text-sm bg-[var(--color-accent)] text-white rounded disabled:opacity-50 hover:bg-[var(--color-accent-hover)]"
        >
          Set
        </button>
      </div>
      <div className="text-xs text-[var(--color-text-muted)]">
        {error
          ? <span className="text-[var(--color-danger)]">{error}</span>
          : previewGreg
            ? <>Gregorian: <span className="font-mono text-[var(--color-text)]">{previewGreg}</span></>
            : "Choose a Hijri date"}
      </div>
    </div>
  );
}
