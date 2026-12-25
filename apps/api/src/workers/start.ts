/**
 * Loads every core worker; each starts to take jobs when its module loads. index.ts imports this file
 * after loadEdition(), because jobs ask the edition for plan limits.
 */
// Starts only when REDIS_URL is set.
import "./workspace-duplication.worker.js";
import "./outbound-events.worker.js";
import "./workflow-rule.worker.js";
import "./email.worker.js";
import "./webhook.worker.js";
import "./recurring-task.worker.js";
import "./integration-sync.worker.js";
import "./integration-schedule.worker.js";
import "./webhook-processor.worker.js";
// Spec 080 T058-T059 — the workflow schedule tick (scheduled rules, due-date scans, stale runs).
import "./workflow-schedule.worker.js";
import "./mcp-retention.worker.js";
import "./google-sheets-sync.worker.js";
import "./process-metrics.worker.js";
import "./soft-delete-purge.worker.js";
import "./page-schedule.worker.js";
import "./wiki-staleness.worker.js";
import "./page-export.worker.js";
import "./process-sla.worker.js";
import "./draft-revision-prune.worker.js";
// Background-processing liveness (spec 078 T113, FR-016): pings WORKER_HEARTBEAT_URL every five minutes when set.
import "./heartbeat.worker.js";
// Feature 078 T130 — data export archives + the daily 7-day expiry sweep.
import "./data-export.worker.js";
// Feature 078 T144 — daily sweep of expired invites (R34).
import "./invite-expiry.worker.js";
// Built-in sign-in retention (spec 081).
import "./auth-cleanup.worker.js";
// Saved figures of reports (spec 084).
import "./report-snapshots.worker.js";
