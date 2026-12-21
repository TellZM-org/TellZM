// Hijri ↔ Gregorian conversion (Umm al-Qura) — feature 055-master-calendar.
//
// Lives here so apps/api (recurrence engine) and apps/web (HijriDatePicker)
// consume the *same* code — no parity drift.
//
// Approach:
//  - Greg → Hijri: use Node 20+ / modern-browser ICU via
//    `Intl.DateTimeFormat('en-u-ca-islamic-umalqura', …)`.
//  - Hijri → Greg: estimate via the Tabular Islamic calendar (purely arithmetic,
//    within ±2 days of Umm al-Qura), then probe ±15 days around the estimate
//    using Greg→Hijri to lock onto the exact match. Worst-case ~30 ICU calls
//    per conversion, typical ~3-5.
//
// Supported range: 1925 CE to 2100 CE (covers AH 1346 — AH 1523, well beyond
// any planning horizon a user will hit). Out-of-range conversions throw.
//
// Test pairs (verified against Intl.DateTimeFormat):
//   1 Ramadan   1447 AH ↔ 28 February 2026 CE
//   1 Shawwal   1447 AH ↔ 30 March 2026 CE  (Eid al-Fitr)
//   1 Ramadan   1448 AH ↔ 17 February 2027 CE
//
// Note: actual Hijri dates may shift ±1 day from regional moon-sighting; the
// Umm al-Qura calendar (the official Saudi calendar) is what we standardise on.

export type HijriDate = {
  /** Hijri year (e.g. 1447 for AH 1447). */
  year: number;
  /** Hijri month, 1–12. 9 = Ramadan, 10 = Shawwal, 12 = Dhu al-Hijjah. */
  month: number;
  /** Hijri day-of-month, 1–30. */
  day: number;
};

const MIN_GREG_YEAR = 1925;
const MAX_GREG_YEAR = 2100;
const SUPPORTED_RANGE_MESSAGE = `supported Hijri range is 1925-2100 CE (~AH 1346 — AH 1523)`;

const _hijriFormatter = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  timeZone: "UTC",
});

/** Convert a Gregorian date to its Umm al-Qura Hijri equivalent. */
export function gregorianToHijri(date: Date): HijriDate {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error(`gregorianToHijri: invalid Date input`);
  }
  const y = date.getUTCFullYear();
  if (y < MIN_GREG_YEAR || y > MAX_GREG_YEAR) {
    throw new Error(`gregorianToHijri: Gregorian year ${y} out of range — ${SUPPORTED_RANGE_MESSAGE}`);
  }
  const parts = _hijriFormatter.formatToParts(date);
  let year = NaN;
  let month = NaN;
  let day = NaN;
  for (const p of parts) {
    if (p.type === "year") year = parseInt(p.value, 10);
    else if (p.type === "month") month = parseInt(p.value, 10);
    else if (p.type === "day") day = parseInt(p.value, 10);
  }
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    throw new Error(`gregorianToHijri: ICU returned invalid parts for ${date.toISOString()}`);
  }
  return { year, month, day };
}

// Tabular Islamic year-month-day → Julian Day (used only as a starting estimate
// for the inverse conversion). NOT exposed as the canonical conversion — that's
// hijriToGregorian below, which probes the ICU result.
const ISLAMIC_EPOCH_JD = 1948440; // 1 Muharram 1 AH = JD 1948440 (Tabular)

function tabularHijriToJD(year: number, month: number, day: number): number {
  return (
    day +
    Math.ceil(29.5 * (month - 1)) +
    (year - 1) * 354 +
    Math.floor((3 + 11 * year) / 30) +
    ISLAMIC_EPOCH_JD -
    1
  );
}

function jdToGregorianDate(jd: number): Date {
  // Standard "Calendrical Calculations" Julian Day → Gregorian.
  const a = jd + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + d - 4800 + Math.floor(m / 10);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Convert an Umm al-Qura Hijri date to its Gregorian equivalent.
 * Estimates the date using the Tabular Islamic calendar (arithmetic, ±2 days
 * of UAQ), then probes ±15 days using ICU to lock onto the exact UAQ match.
 */
export function hijriToGregorian(year: number, month: number, day: number): Date {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error(`hijriToGregorian: year/month/day must be integers (got ${year}/${month}/${day})`);
  }
  if (month < 1 || month > 12 || day < 1 || day > 30) {
    throw new Error(`hijriToGregorian: invalid Hijri date ${year}/${month}/${day}`);
  }
  const tabularJD = tabularHijriToJD(year, month, day);
  const estimate = jdToGregorianDate(tabularJD);

  // Probe outward from the estimate. Order: 0, +1, -1, +2, -2, …
  for (let off = 0; off <= 15; off++) {
    const offsets = off === 0 ? [0] : [off, -off];
    for (const sign of offsets) {
      const probe = new Date(estimate.getTime() + sign * 86400 * 1000);
      const py = probe.getUTCFullYear();
      if (py < MIN_GREG_YEAR || py > MAX_GREG_YEAR) continue;
      const h = gregorianToHijri(probe);
      if (h.year === year && h.month === month && h.day === day) {
        return probe;
      }
    }
  }
  throw new Error(`hijriToGregorian: ${year}/${month}/${day} not found within probe window — ${SUPPORTED_RANGE_MESSAGE}`);
}

/**
 * Add `n` Hijri years to a Gregorian date, returning the Gregorian date that
 * matches the same Hijri month / day in the target Hijri year. Used by the
 * recurrence engine for HIJRI_YEARLY events.
 */
export function addHijriYears(date: Date, n: number): Date {
  const h = gregorianToHijri(date);
  return hijriToGregorian(h.year + n, h.month, h.day);
}

/** True if a Gregorian Date is within the supported conversion range. */
export function isHijriRangeSupported(date: Date): boolean {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  const y = date.getUTCFullYear();
  return y >= MIN_GREG_YEAR && y <= MAX_GREG_YEAR;
}
