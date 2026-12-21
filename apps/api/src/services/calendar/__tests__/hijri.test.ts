import { describe, expect, it } from "vitest";
import {
  addHijriYears,
  gregorianToHijri,
  hijriToGregorian,
  isHijriRangeSupported,
} from "@axon/shared-types";

// Verified against Node 20+ ICU `Intl.DateTimeFormat('en-u-ca-islamic-umalqura')`.
// These are the canonical Umm al-Qura dates — the reference used by Saudi
// Arabia and the source of truth for our calendar.
const FIXED_PAIRS: Array<[Date, { year: number; month: number; day: number }]> = [
  [new Date(Date.UTC(2026, 1, 18)), { year: 1447, month: 9, day: 1 }],   // 1 Ramadan 1447
  [new Date(Date.UTC(2026, 2, 19)), { year: 1447, month: 9, day: 30 }],  // last day of Ramadan 1447
  [new Date(Date.UTC(2026, 2, 20)), { year: 1447, month: 10, day: 1 }],  // 1 Shawwal 1447 (Eid al-Fitr)
  [new Date(Date.UTC(2027, 1, 8)),  { year: 1448, month: 9, day: 1 }],   // 1 Ramadan 1448
  [new Date(Date.UTC(2028, 0, 28)), { year: 1449, month: 9, day: 1 }],   // 1 Ramadan 1449
  [new Date(Date.UTC(2029, 0, 16)), { year: 1450, month: 9, day: 1 }],   // 1 Ramadan 1450
  [new Date(Date.UTC(2030, 0, 5)),  { year: 1451, month: 9, day: 1 }],   // 1 Ramadan 1451
];

describe("gregorianToHijri", () => {
  it.each(FIXED_PAIRS)("converts %s to %o", (greg, hijri) => {
    expect(gregorianToHijri(greg)).toEqual(hijri);
  });

  it("throws on invalid Date input", () => {
    expect(() => gregorianToHijri(new Date("not-a-date"))).toThrow();
  });

  it("throws on out-of-range Gregorian year (1924)", () => {
    expect(() => gregorianToHijri(new Date(Date.UTC(1924, 11, 31)))).toThrow(/out of range/);
  });

  it("throws on out-of-range Gregorian year (2101)", () => {
    expect(() => gregorianToHijri(new Date(Date.UTC(2101, 0, 1)))).toThrow(/out of range/);
  });
});

describe("hijriToGregorian", () => {
  it.each(FIXED_PAIRS)("converts %o back to %s", (greg, hijri) => {
    const got = hijriToGregorian(hijri.year, hijri.month, hijri.day);
    expect(got.toISOString().slice(0, 10)).toBe(greg.toISOString().slice(0, 10));
  });

  it("rejects non-integer inputs", () => {
    expect(() => hijriToGregorian(1447.5, 9, 1)).toThrow(/integers/);
  });

  it("rejects month=0 / month=13", () => {
    expect(() => hijriToGregorian(1447, 0, 1)).toThrow(/invalid Hijri date/);
    expect(() => hijriToGregorian(1447, 13, 1)).toThrow(/invalid Hijri date/);
  });

  it("rejects day=0 / day=31", () => {
    expect(() => hijriToGregorian(1447, 9, 0)).toThrow(/invalid Hijri date/);
    expect(() => hijriToGregorian(1447, 9, 31)).toThrow(/invalid Hijri date/);
  });
});

describe("round-trip", () => {
  it("greg -> hijri -> greg holds for 200 random dates in supported range", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 200; i++) {
      const year = 1925 + Math.floor(rng() * 175); // 1925..2099
      const month = Math.floor(rng() * 12);
      const day = 1 + Math.floor(rng() * 28); // safe 1..28
      const orig = new Date(Date.UTC(year, month, day));
      const h = gregorianToHijri(orig);
      const back = hijriToGregorian(h.year, h.month, h.day);
      expect(back.toISOString().slice(0, 10)).toBe(orig.toISOString().slice(0, 10));
    }
  });
});

describe("addHijriYears (recurrence engine path)", () => {
  it("1 Ramadan 1447 + 1 year = 1 Ramadan 1448 (~11 Greg days earlier)", () => {
    const seed = hijriToGregorian(1447, 9, 1); // 18 Feb 2026
    const next = addHijriYears(seed, 1);
    expect(next.toISOString().slice(0, 10)).toBe("2027-02-08");
  });

  it("expanding 5 future Hijri years from 1 Ramadan 1447 yields the documented Quickstart dates", () => {
    const seed = hijriToGregorian(1447, 9, 1);
    const futures = [1, 2, 3, 4, 5].map((n) => addHijriYears(seed, n).toISOString().slice(0, 10));
    expect(futures).toEqual(["2027-02-08", "2028-01-28", "2029-01-16", "2030-01-05", "2030-12-26"]);
  });

  it("addHijriYears(date, 0) returns the same Gregorian date", () => {
    const d = new Date(Date.UTC(2026, 1, 18));
    expect(addHijriYears(d, 0).toISOString().slice(0, 10)).toBe(d.toISOString().slice(0, 10));
  });
});

describe("isHijriRangeSupported", () => {
  it("returns true for dates inside 1925-2100 CE", () => {
    expect(isHijriRangeSupported(new Date(Date.UTC(2026, 1, 18)))).toBe(true);
    expect(isHijriRangeSupported(new Date(Date.UTC(1925, 0, 1)))).toBe(true);
    expect(isHijriRangeSupported(new Date(Date.UTC(2100, 11, 31)))).toBe(true);
  });

  it("returns false for dates outside the supported range", () => {
    expect(isHijriRangeSupported(new Date(Date.UTC(1924, 11, 31)))).toBe(false);
    expect(isHijriRangeSupported(new Date(Date.UTC(2101, 0, 1)))).toBe(false);
  });

  it("returns false for invalid Date", () => {
    expect(isHijriRangeSupported(new Date("nope"))).toBe(false);
  });
});

// Tiny seedable PRNG (Mulberry32) for deterministic round-trip tests.
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
