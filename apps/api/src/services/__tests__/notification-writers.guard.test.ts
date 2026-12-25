/**
 * Spec 086 (T010, T044): a notification says what it is about, and only people who can open that get it. The notification
 * service and the dispatcher look after it, so nobody else writes the rows. `about: null` switches the question off:
 * each place that does so stands here with its reason.
 */
import { describe, expect, it } from "vitest";
import { countInSources, differences } from "../project-access/__tests__/scan.js";

const WRITERS: Record<string, readonly [sites: number, how: string]> = {
  "services/notification-dispatcher.service.ts": [1, "the dispatcher"],
  "services/notification.service.ts": [1, "the notification service"],
};

const ABOUT_NOTHING: Record<string, readonly [sites: number, why: string]> = {
  "cloud/billing/services/grants.service.ts": [1, "billing"],
  "cloud/billing/services/notices.service.ts": [1, "billing"],
  "cloud/billing/services/plan-pause.service.ts": [1, "billing; names automations to the owners of the company"],
  "cloud/billing/services/webhook.service.ts": [2, "billing"],
  "cloud/billing/workers/billing-maintenance.worker.ts": [1, "billing"],
  "cloud/site/legal.service.ts": [1, "terms and privacy"],
  "routes/notification-channels.route.ts": [2, "a test message to oneself"],
  "scripts/notify-unsigned-webhook-owners.ts": [1, "an address of the workspace, to its owners"],
  "services/account/account-closure.service.ts": [1, "to the administrators of the installation"],
  "services/auth/admin-auth.service.ts": [1, "one's own sign-in"],
  "services/automation-limit-notice.service.ts": [1, "a plan limit; names the automation to its owner"],
  "services/base/base-form-view.service.ts": [1, "names the form, to the person who made it"],
  "services/form-process/notification.service.ts": [1, "names the process, not the run"],
  "services/space/space-notification.service.ts": [1, "asks the rights in the space itself"],
  "services/workflow/usage.service.ts": [2, "a plan limit; names the owner's own workflows"],
};

describe("notification rows", () => {
  it("are written only by the files in the list", () => {
    const found = countInSources(/\bnotification\s*\.\s*(?:create|createMany|createManyAndReturn|upsert)\s*\(|INSERT\s+INTO\s+"Notification"/g);
    expect(differences(found, WRITERS)).toEqual([]);
  });

  it("without a project, task, page or workspace only for the reasons in the list", () => {
    expect(differences(countInSources(/\babout:\s*null\b/g), ABOUT_NOTHING)).toEqual([]);
  });
});
