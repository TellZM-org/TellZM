import type { HiddenFeature } from "../edition-types/hidden-features";

/** Features that do not work from end to end yet (spec 081, FR-046). The API answers 404 for them. */
export const hiddenFeatures: readonly HiddenFeature[] = [
  "recurring_tasks",
  "project_template_composition",
  "page_automations",
  "page_schedules",
  "page_publish",
  "custom_domains",
  "guest_portals",
  "process_pdf_export",
];
