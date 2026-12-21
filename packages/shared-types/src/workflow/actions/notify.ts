import { z } from "zod";
import { configField, defineAction } from "../define.js";
import {
  LongTemplateSchema,
  RecipientsSchema,
  TemplateTextSchema,
  recipientWords,
  shortText,
  templateWords,
} from "./common.js";

// Notifications and email (contracts/catalogue.md "Other actions"). Both name
// recipients by kind; the run resolves them against the task and the triggering person.

export const notificationSend = defineAction({
  type: "notification.send",
  label: "Send notification",
  category: "notification",
  configSchema: z.object({
    recipients: RecipientsSchema,
    title: TemplateTextSchema,
    body: LongTemplateSchema.optional(),
  }),
  configFields: [
    configField("recipients", "Recipients", "members", true),
    configField("title", "Title", "templateText", true),
    configField("body", "Message", "longTemplateText", false),
  ],
  outsideEffect: false,
  describe: (config) => `Notify ${recipientWords(config.recipients)} “${shortText(templateWords(config.title))}”`,
});

export const emailSend = defineAction({
  type: "email.send",
  label: "Send email",
  category: "notification",
  configSchema: z.object({
    recipients: RecipientsSchema,
    subject: TemplateTextSchema,
    body: LongTemplateSchema,
  }),
  configFields: [
    configField("recipients", "Recipients (members)", "members", true),
    configField("subject", "Subject", "templateText", true),
    // The body reaches the email template as text, and the template renders it through React, which
    // escapes it once. Placeholder values are therefore not escaped here; escaping them as well
    // would show "&amp;" to the reader.
    { ...configField("body", "Body", "longTemplateText", true), escape: "none" },
  ],
  outsideEffect: true,
  describe: (config) =>
    `Send an email to ${recipientWords(config.recipients)}: “${shortText(config.subject)}”`,
});
