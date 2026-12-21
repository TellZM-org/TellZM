import { hiddenFeatures } from "@edition/hidden-features";
import type { HiddenFeature } from "../edition-types/hidden-features";

/** True when this edition does not show the feature. A page of it calls `notFound()` while it renders. */
export function isFeatureHidden(feature: HiddenFeature): boolean {
  return hiddenFeatures.includes(feature);
}

/** Workflow triggers and actions that cannot do anything without one of the features. */
const WORKFLOW_PART_OF: Readonly<Record<string, HiddenFeature>> = {
  "page.published": "page_publish",
  "project.create_from_template": "project_template_composition",
};

export function isWorkflowPartShown(type: string): boolean {
  const feature = WORKFLOW_PART_OF[type];
  return feature === undefined || !isFeatureHidden(feature);
}
