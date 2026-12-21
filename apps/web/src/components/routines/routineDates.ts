/**
 * Day boundaries for the routines filters, resolved in the WORKSPACE timezone.
 *
 * Not the browser's, and not the routine's own. Two reasons, both from the
 * spec's clarifications:
 *
 *  - the browser's would make a shared filtered link mean different things to
 *    different people;
 *  - the routine's own would let one list mix several definitions of "today",
 *    so two adjacent rows disagree for no visible reason.
 *
 * The trap this guards: every existing workspace holds the unset "UTC" default
 * while routines are scheduled in Asia/Riyadh. Get this wrong and "due today"
 * returns a plausible-looking list for the wrong day, most visibly between
 * midnight and 03:00 local.
 */

/** Calendar day in `timeZone`, as YYYY-MM-DD. */
export function dayKeyIn(timeZone: string, at: Date = new Date()): string {
  // en-CA yields ISO-ordered YYYY-MM-DD, which sorts and compares as a string.
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  } catch {
    // An unknown zone must not take the page down — fall back to UTC and let
    // the filter be approximate rather than absent.
    return at.toISOString().slice(0, 10);
  }
}

/** True when `iso` falls on today's date in `timeZone`. */
export function isTodayIn(timeZone: string, iso: string | null): boolean {
  if (!iso) return false;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return false;
  return dayKeyIn(timeZone, at) === dayKeyIn(timeZone);
}

/**
 * True when `iso` is strictly before the start of today in `timeZone`.
 *
 * Compared by calendar day rather than by instant: a routine due earlier
 * *today* is not overdue, it is due today. Comparing instants would mark it
 * overdue the moment its scheduled time passed, which is not what "overdue"
 * means on a daily list.
 */
export function isOverdueIn(timeZone: string, iso: string | null): boolean {
  if (!iso) return false;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return false;
  return dayKeyIn(timeZone, at) < dayKeyIn(timeZone);
}

/** True when `iso` falls within the next 7 days (inclusive of today). */
export function isWithinWeekIn(timeZone: string, iso: string | null): boolean {
  if (!iso) return false;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return false;
  const key = dayKeyIn(timeZone, at);
  const today = dayKeyIn(timeZone);
  const in7 = dayKeyIn(timeZone, new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
  return key >= today && key <= in7;
}

/**
 * True when a run that is still pending has already passed its scheduled time.
 *
 * This is the case that makes "needs attention" trustworthy. A run is only
 * stamped MISSED when the FOLLOWING run is created, so a freshly-overdue run
 * sits at PENDING — often for a whole period. A filter keyed on MISSED alone
 * would therefore be empty at exactly the moment someone looks for today's
 * failure.
 */
export function isPendingPastDue(timeZone: string, nextRunAt: string | null): boolean {
  return isOverdueIn(timeZone, nextRunAt);
}
