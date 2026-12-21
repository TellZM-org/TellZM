const DAY_MS = 86_400_000;

/** The 42 days that the month view shows: six weeks from the Sunday on or before the 1st. */
export function monthGridDays(cursorDate: string): Date[] {
  const [y, m] = cursorDate.split("-").map((s) => parseInt(s, 10));
  const first = new Date(Date.UTC(y!, m! - 1, 1));
  const start = first.getTime() - first.getUTCDay() * DAY_MS;
  return Array.from({ length: 42 }, (_, i) => new Date(start + i * DAY_MS));
}
