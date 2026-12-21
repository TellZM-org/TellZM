import { isFeatureHidden } from "../../lib/hidden-features";

/**
 * What a workspace export leaves out (spec 078 T233). Each line is checked
 * against the walk in apps/api/src/services/account/data-export.service.ts.
 * Keep this list in step with that walk: a model added to the walk must be
 * removed from here, and a model left out must be named here.
 */
const NOT_INCLUDED: readonly string[] = [
  "Comments on tasks and pages. Files attached to comments are included.",
  "Task activity history, the record of who changed what and when.",
  "Spaces, and the comments on their entries.",
  "Routines and their runs.",
  "Reports and report schedules.",
  "Formulas.",
  "Form processes: their templates and their running or finished instances.",
  "Wikis.",
  "Buckets.",
  "Notifications.",
  "Responses sent through a page's form. The records those responses create in your tables are included.",
  "Saved views of projects and tables.",
  "The workspace's own settings.",
  "Members' names and email addresses. Members appear only by an internal ID.",
  isFeatureHidden("page_publish") && isFeatureHidden("guest_portals")
    ? "Connections and keys: integrations, webhooks, API keys, OAuth apps and assistant connections."
    : "Connections and keys: integrations, webhooks, API keys, OAuth apps, assistant connections, public page links and guest portals.",
  "Items in the trash, and archived calendars with their events.",
];

export function WorkspaceExportExclusions() {
  return (
    <div className="border border-border rounded-md bg-surface-2 px-3 py-2 space-y-2">
      <p className="text-xs font-medium text-text">Not included in this export:</p>
      <ul className="list-disc pl-5 text-xs text-text-muted space-y-1">
        {NOT_INCLUDED.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="text-xs text-text-muted">
        Files above the size limits are skipped, and manifest.json in the archive names each one.
      </p>
    </div>
  );
}
