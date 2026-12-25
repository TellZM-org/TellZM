/**
 * The time zones offered. `Intl.supportedValuesOf` is read through a narrow typed
 * view: the web tsconfig's lib does not declare it, and older browsers lack it.
 */
function supportedZones(): string[] | null {
  const list: unknown = Reflect.get(Intl, "supportedValuesOf");
  if (typeof list !== "function") return null;
  const zones: unknown = list.call(Intl, "timeZone");
  return Array.isArray(zones) && zones.every((zone) => typeof zone === "string") ? zones : null;
}

/** Used when the browser cannot list its zones. */
const FALLBACK_ZONES = [
  "UTC",
  "Europe/London",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Australia/Sydney",
];

/** Every zone the browser knows, with UTC always offered first. */
const ZONES: readonly string[] = (() => {
  const known = supportedZones() ?? FALLBACK_ZONES;
  return ["UTC", ...known.filter((zone) => zone !== "UTC")];
})();

export const ZONE_OPTIONS: Array<{ value: string; label: string }> = ZONES.map((zone) => ({ value: zone, label: zone }));

export function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
