import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { textAt } from "../events.js";
import { IdSchema, StatusSchema, surface } from "./common.js";

// Form triggers (contracts/catalogue.md "Other triggers"). Item: submission.
//
// The form is in `event.data.formId`. Values are under `form.values.*`.

export const formSubmitted = defineTrigger({
  type: "form.submitted",
  label: "Form submitted",
  category: "form",
  itemKind: "submission",
  configSchema: z.object({ formId: IdSchema }),
  configFields: [configField("formId", "Form", "form", true)],
  ...surface([
    { path: "form.values.*", label: "Answer", kind: "text" },
    { path: "actor.id", label: "Person who submitted", kind: "person" },
  ]),
  matches: (config, event) => textAt(event.data, "formId") === config.formId,
  describe: () => "When a form is submitted",
  firesFrom: ["form.service (every submit path, including form blocks and base form views)"],
});

export const formSubmissionStatusChanged = defineTrigger({
  type: "form.submission_status_changed",
  label: "Form submission status changed",
  category: "form",
  itemKind: "submission",
  configSchema: z.object({
    formId: IdSchema,
    toStatus: StatusSchema.optional(),
  }),
  configFields: [
    configField("formId", "Form", "form", true),
    configField("toStatus", "To status", "choice", false),
  ],
  ...surface([
    { path: "before.status", label: "Before: status", kind: "choice" },
    { path: "after.status", label: "After: status", kind: "choice" },
    { path: "changed", label: "Changed fields", kind: "changed" },
    { path: "form.values.*", label: "Answer", kind: "text" },
  ]),
  matches: (config, event) =>
    textAt(event.data, "formId") === config.formId &&
    (config.toStatus === undefined || textAt(event.after, "status") === config.toStatus),
  describe: (config) =>
    config.toStatus === undefined
      ? "When a form submission's status changes"
      : `When a form submission's status changes to ${config.toStatus}`,
  firesFrom: ["form.service transitionSubmissionStatus"],
});
