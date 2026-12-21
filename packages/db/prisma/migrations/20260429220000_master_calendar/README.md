# Master Calendar migration (feature 055)

Adds the schema needed for the workspace-level master calendar:

- `Workspace.timezone` (TEXT NOT NULL DEFAULT 'UTC') — drives server-side date formatting per FR-024 / research decision 6. Existing workspaces backfill via the column default.
- `SubCalendarScope` enum (PERSONAL | WORKSPACE)
- `RecurrenceType` enum (NONE | GREGORIAN_YEARLY | HIJRI_YEARLY)
- `SubCalendar` table — user-created themed calendars
- `CalendarEvent` table — events on a sub-calendar with optional yearly (Gregorian or Hijri) recurrence
- `CalendarEventOverride` table — per-occurrence overrides for recurring events (suppression for delete-this-only; partial payload for edit-this-only)

A second migration (`20260429230000_project_dates`) follows immediately and adds two columns to `Project`: `startDate` and `endDate`. These are nullable; when both are NULL the master calendar service falls back to MIN/MAX of the project's tasks' due dates.

## ProjectView.viewType=CALENDAR — soft retirement

The existing `ViewType.CALENDAR` enum value is **NOT** removed by this migration.

Reason: the per-project Calendar view (`apps/web/app/(app)/[workspaceSlug]/projects/[projectId]/calendar/page.tsx`) is replaced with a server-side redirect to the master calendar (`/<workspaceSlug>/calendar?projectId=<id>`). Existing `ProjectView` rows of type CALENDAR — if any are ever created — will continue to load without crashing.

A direct query of the live UAT DB at deploy time confirmed zero rows of `ProjectView` with `type = 'CALENDAR'` exist, so there is no data migration to perform. A follow-up cleanup PR can drop the enum value once it has been zero-usage for a sustained period.

## Test data

A seeded fixture sub-calendar lives in workspace `test`:

- `SubCalendar` `sc_test_055_001` — "2026 Seasonality (test)"
- Two events on it: `ev_test_055_ramadan` (HIJRI_YEARLY, 2026-02-18 → 2026-03-19) and `ev_test_055_nyd` (GREGORIAN_YEARLY, 2026-01-01)
- Two overrides on the NYD event: 2027-01-01 suppressed; 2028-01-01 retitled with colour override

These rows can be removed via:

```sql
DELETE FROM "SubCalendar" WHERE id = 'sc_test_055_001';
-- cascades to CalendarEvent + CalendarEventOverride
```
