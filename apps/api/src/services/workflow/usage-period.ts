// The monthly period a workflow run is counted in (spec 080, R11): "YYYY-MM" in UTC.
//
// Kept in its own file with no imports: the billing entitlements read the monthly count, and the
// usage service imports the entitlements, so a shared helper here avoids an import cycle.

/** The UTC month the instant falls in, as "YYYY-MM". */
export function workflowUsagePeriod(at: Date = new Date()): string {
  return at.toISOString().slice(0, 7);
}
