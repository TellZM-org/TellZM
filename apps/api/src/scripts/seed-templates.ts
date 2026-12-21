/**
 * Seed script for global templates with composition.
 * Run: npx tsx apps/api/src/scripts/seed-templates.ts
 *
 * Each template upserts its full structure so this script is safe to rerun.
 */
import { PrismaClient, type Prisma } from "@prisma/client";
import { fireAndForget } from "../lib/fire-and-forget.js";

const prisma = new PrismaClient();

type TaskSeed = {
  key: string;
  title: string;
  status?: string;
  priority?: "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE";
  sortOrder: number;
  description?: string;
  checklist?: string[];
};

type SectionSeed = {
  key: string;
  name: string;
  sortOrder: number;
  tasks: TaskSeed[];
};

type TemplateSeed = {
  id: string;
  name: string;
  description: string;
  category: string;
  sections: SectionSeed[];
  variables?: Array<{
    key: string;
    label: string;
    type: string;
    required: boolean;
    defaultValue?: unknown;
  }>;
};

async function upsertTemplate(t: TemplateSeed) {
  const data = {
    workspaceId: "global",
    name: t.name,
    description: t.description,
    category: t.category,
    isGlobal: true,
    isPublished: true,
    structure: { sections: t.sections } as Prisma.InputJsonValue,
    variables: (t.variables ?? []) as Prisma.InputJsonValue,
  };
  return prisma.template.upsert({
    where: { id: t.id },
    update: data,
    create: { id: t.id, ...data },
  });
}

// ───────────────────────────────────────────────────────────────
// MARKETING
// ───────────────────────────────────────────────────────────────

const channelExecution: TemplateSeed = {
  id: "tpl_channel_generic",
  name: "Channel Execution",
  description: "Plan, produce, and launch a marketing campaign on a specific channel",
  category: "marketing",
  variables: [
    { key: "campaign_name", label: "Campaign Name", type: "text", required: true },
    { key: "channel_name", label: "Channel Name", type: "text", required: true },
    { key: "content_format", label: "Content Format", type: "text", required: false, defaultValue: "Posts" },
  ],
  sections: [
    {
      key: "planning",
      name: "{{channel_name}} Planning",
      sortOrder: 0,
      tasks: [
        { key: "audit", title: "Audit existing {{channel_name}} presence", priority: "HIGH", sortOrder: 0, description: "Review last 90 days of metrics, top-performing posts, and audience demographics." },
        { key: "competitors", title: "Competitive benchmark on {{channel_name}}", priority: "MEDIUM", sortOrder: 1 },
        { key: "strategy", title: "Define {{channel_name}} strategy for {{campaign_name}}", priority: "HIGH", sortOrder: 2, checklist: ["Positioning", "Target audience", "KPIs", "Budget split"] },
        { key: "calendar", title: "Create {{content_format}} content calendar", priority: "MEDIUM", sortOrder: 3 },
        { key: "approvals", title: "Get stakeholder sign-off", priority: "HIGH", sortOrder: 4 },
      ],
    },
    {
      key: "creation",
      name: "Content Creation",
      sortOrder: 1,
      tasks: [
        { key: "brief", title: "Write creative brief for {{content_format}}", priority: "HIGH", sortOrder: 0 },
        { key: "script", title: "Script / storyboard", priority: "HIGH", sortOrder: 1 },
        { key: "assets", title: "Produce {{content_format}} assets", priority: "HIGH", sortOrder: 2, checklist: ["Raw capture", "Edit", "Color grade", "Sound design"] },
        { key: "copy", title: "Write captions and hashtags", priority: "MEDIUM", sortOrder: 3 },
        { key: "localize", title: "Localize for each market", priority: "MEDIUM", sortOrder: 4 },
        { key: "review", title: "Review and approve content", priority: "HIGH", sortOrder: 5 },
      ],
    },
    {
      key: "launch",
      name: "Launch & Monitor",
      sortOrder: 2,
      tasks: [
        { key: "schedule", title: "Schedule {{content_format}} posts", priority: "HIGH", sortOrder: 0 },
        { key: "qa", title: "Pre-launch QA on all assets", priority: "HIGH", sortOrder: 1 },
        { key: "publish", title: "Publish and go live", priority: "URGENT", sortOrder: 2 },
        { key: "engage", title: "Community management — first 48h", priority: "HIGH", sortOrder: 3 },
        { key: "monitor", title: "Monitor engagement metrics", priority: "MEDIUM", sortOrder: 4 },
        { key: "weekly-report", title: "Weekly performance report", priority: "LOW", sortOrder: 5 },
        { key: "retro", title: "Post-campaign retrospective", priority: "MEDIUM", sortOrder: 6 },
      ],
    },
  ],
};

const contentCalendar: TemplateSeed = {
  id: "tpl_content_calendar",
  name: "Content Calendar",
  description: "Plan, produce, and publish a month of content across channels",
  category: "marketing",
  variables: [
    { key: "campaign_name", label: "Campaign Name", type: "text", required: true },
  ],
  sections: [
    {
      key: "ideation",
      name: "Ideation",
      sortOrder: 0,
      tasks: [
        { key: "themes", title: "Brainstorm content themes for {{campaign_name}}", priority: "HIGH", sortOrder: 0 },
        { key: "keywords", title: "SEO keyword research", priority: "MEDIUM", sortOrder: 1 },
        { key: "trends", title: "Research trending topics & hashtags", priority: "MEDIUM", sortOrder: 2 },
        { key: "outline", title: "Create content outline", priority: "MEDIUM", sortOrder: 3 },
        { key: "pillars", title: "Map content to brand pillars", priority: "LOW", sortOrder: 4 },
      ],
    },
    {
      key: "production",
      name: "Production Schedule",
      sortOrder: 1,
      tasks: [
        { key: "assign", title: "Assign content pieces to team", priority: "HIGH", sortOrder: 0 },
        { key: "deadlines", title: "Set production deadlines", priority: "HIGH", sortOrder: 1 },
        { key: "review-cycle", title: "Schedule review cycles", priority: "MEDIUM", sortOrder: 2 },
        { key: "asset-library", title: "Prep shared asset library", priority: "LOW", sortOrder: 3 },
      ],
    },
    {
      key: "publishing",
      name: "Publishing",
      sortOrder: 2,
      tasks: [
        { key: "queue", title: "Load posts into scheduler", priority: "HIGH", sortOrder: 0 },
        { key: "cross-post", title: "Cross-post to secondary channels", priority: "MEDIUM", sortOrder: 1 },
        { key: "track", title: "Track daily engagement", priority: "LOW", sortOrder: 2 },
      ],
    },
  ],
};

const paidAds: TemplateSeed = {
  id: "tpl_paid_ads",
  name: "Paid Advertising Setup",
  description: "End-to-end paid media setup, launch, and optimization",
  category: "marketing",
  variables: [
    { key: "campaign_name", label: "Campaign Name", type: "text", required: true },
    { key: "budget", label: "Ad Budget", type: "text", required: false, defaultValue: "TBD" },
  ],
  sections: [
    {
      key: "setup",
      name: "Ad Account Setup",
      sortOrder: 0,
      tasks: [
        { key: "accounts", title: "Set up/verify ad accounts", priority: "HIGH", sortOrder: 0 },
        { key: "pixels", title: "Install tracking pixels & UTMs", priority: "HIGH", sortOrder: 1 },
        { key: "conversions", title: "Configure conversion events", priority: "HIGH", sortOrder: 2 },
        { key: "audiences", title: "Build target audiences", priority: "HIGH", sortOrder: 3, checklist: ["Lookalikes", "Retargeting", "Interest", "Custom lists"] },
        { key: "exclusions", title: "Define exclusion lists", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
    {
      key: "creative",
      name: "Ad Creative",
      sortOrder: 1,
      tasks: [
        { key: "copy", title: "Write ad copy variants (min 5)", priority: "HIGH", sortOrder: 0 },
        { key: "design", title: "Design ad visuals (static + video)", priority: "HIGH", sortOrder: 1 },
        { key: "landing", title: "Create landing pages", priority: "HIGH", sortOrder: 2 },
        { key: "ab-plan", title: "Plan A/B test matrix", priority: "MEDIUM", sortOrder: 3 },
      ],
    },
    {
      key: "launch",
      name: "Campaign Launch",
      sortOrder: 2,
      tasks: [
        { key: "budget", title: "Set budget allocation ({{budget}})", priority: "HIGH", sortOrder: 0 },
        { key: "bids", title: "Configure bid strategy", priority: "HIGH", sortOrder: 1 },
        { key: "launch", title: "Launch ad campaigns", priority: "URGENT", sortOrder: 2 },
        { key: "qa", title: "Post-launch QA checklist", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "optimize",
      name: "Optimization",
      sortOrder: 3,
      tasks: [
        { key: "daily-check", title: "Daily pacing & performance check", priority: "HIGH", sortOrder: 0 },
        { key: "kill-losers", title: "Pause underperforming ads", priority: "HIGH", sortOrder: 1 },
        { key: "scale", title: "Scale winning creatives", priority: "MEDIUM", sortOrder: 2 },
        { key: "weekly-report", title: "Weekly performance report", priority: "MEDIUM", sortOrder: 3 },
      ],
    },
  ],
};

const productLaunch: TemplateSeed = {
  id: "tpl_product_launch",
  name: "Product Launch Campaign",
  description: "Cross-functional launch covering strategy, content, paid, and go-live",
  category: "marketing",
  variables: [
    { key: "campaign_name", label: "Campaign Name", type: "text", required: true },
    { key: "launch_date", label: "Launch Date", type: "date", required: true },
    { key: "budget", label: "Budget", type: "text", required: false },
    { key: "campaign_manager", label: "Campaign Manager", type: "text", required: false },
  ],
  sections: [
    {
      key: "strategy",
      name: "Strategy & Planning",
      sortOrder: 0,
      tasks: [
        { key: "research", title: "Market research for {{campaign_name}}", priority: "HIGH", sortOrder: 0 },
        { key: "personas", title: "Define target personas", priority: "HIGH", sortOrder: 1 },
        { key: "messaging", title: "Define messaging framework", priority: "HIGH", sortOrder: 2 },
        { key: "positioning", title: "Positioning & value props", priority: "HIGH", sortOrder: 3 },
        { key: "timeline", title: "Build campaign timeline → {{launch_date}}", priority: "MEDIUM", sortOrder: 4 },
        { key: "stakeholders", title: "Identify stakeholders & RACI", priority: "MEDIUM", sortOrder: 5 },
        { key: "risks", title: "Risk register & mitigations", priority: "LOW", sortOrder: 6 },
      ],
    },
    {
      key: "execution",
      name: "Execution Planning",
      sortOrder: 1,
      tasks: [
        { key: "brief", title: "Create campaign brief", priority: "HIGH", sortOrder: 0 },
        { key: "assets", title: "List required creative assets", priority: "MEDIUM", sortOrder: 1 },
        { key: "approvals", title: "Set up approval workflow", priority: "MEDIUM", sortOrder: 2 },
        { key: "vendors", title: "Brief agencies / vendors", priority: "MEDIUM", sortOrder: 3 },
        { key: "legal", title: "Legal & brand review", priority: "HIGH", sortOrder: 4 },
      ],
    },
    {
      key: "enablement",
      name: "Sales & Support Enablement",
      sortOrder: 2,
      tasks: [
        { key: "sales-kit", title: "Sales enablement kit", priority: "HIGH", sortOrder: 0 },
        { key: "faq", title: "FAQ & objection handling", priority: "MEDIUM", sortOrder: 1 },
        { key: "training", title: "Sales + support training session", priority: "MEDIUM", sortOrder: 2 },
        { key: "demo", title: "Record product demo video", priority: "MEDIUM", sortOrder: 3 },
      ],
    },
    {
      key: "review",
      name: "Review & Launch",
      sortOrder: 3,
      tasks: [
        { key: "dry-run", title: "Launch dry-run rehearsal", priority: "HIGH", sortOrder: 0 },
        { key: "final-review", title: "Final campaign review", priority: "URGENT", sortOrder: 1 },
        { key: "go-live", title: "Launch campaign on {{launch_date}}", priority: "URGENT", sortOrder: 2 },
        { key: "war-room", title: "24h war-room monitoring", priority: "HIGH", sortOrder: 3 },
        { key: "post-launch", title: "Post-launch monitoring (week 1)", priority: "HIGH", sortOrder: 4 },
        { key: "retro", title: "Launch retrospective", priority: "MEDIUM", sortOrder: 5 },
      ],
    },
  ],
};

// ───────────────────────────────────────────────────────────────
// ENGINEERING
// ───────────────────────────────────────────────────────────────

const sprintPlanning: TemplateSeed = {
  id: "tpl_sprint_planning",
  name: "Agile Sprint",
  description: "Two-week engineering sprint with planning, execution, and retrospective",
  category: "engineering",
  variables: [
    { key: "sprint_name", label: "Sprint Name", type: "text", required: true },
    { key: "sprint_goal", label: "Sprint Goal", type: "text", required: false },
  ],
  sections: [
    {
      key: "planning",
      name: "Sprint Planning",
      sortOrder: 0,
      tasks: [
        { key: "groom", title: "Backlog grooming", priority: "HIGH", sortOrder: 0 },
        { key: "capacity", title: "Calculate team capacity", priority: "HIGH", sortOrder: 1 },
        { key: "goal", title: "Define sprint goal: {{sprint_goal}}", priority: "HIGH", sortOrder: 2 },
        { key: "commit", title: "Commit to sprint backlog", priority: "HIGH", sortOrder: 3 },
        { key: "kickoff", title: "Sprint kickoff meeting", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
    {
      key: "development",
      name: "Development",
      sortOrder: 1,
      tasks: [
        { key: "daily", title: "Daily standups", priority: "MEDIUM", sortOrder: 0 },
        { key: "design", title: "Technical design docs", priority: "HIGH", sortOrder: 1 },
        { key: "build", title: "Build features", priority: "HIGH", sortOrder: 2 },
        { key: "review", title: "Code review cycles", priority: "HIGH", sortOrder: 3 },
        { key: "unit-tests", title: "Unit & integration tests", priority: "HIGH", sortOrder: 4 },
        { key: "docs", title: "Update documentation", priority: "MEDIUM", sortOrder: 5 },
      ],
    },
    {
      key: "qa",
      name: "QA & Release",
      sortOrder: 2,
      tasks: [
        { key: "qa-test", title: "QA test pass", priority: "HIGH", sortOrder: 0 },
        { key: "bug-fix", title: "Bug triage & fixes", priority: "HIGH", sortOrder: 1 },
        { key: "release-notes", title: "Write release notes", priority: "MEDIUM", sortOrder: 2 },
        { key: "deploy", title: "Deploy to production", priority: "URGENT", sortOrder: 3 },
        { key: "smoke", title: "Post-deploy smoke tests", priority: "HIGH", sortOrder: 4 },
      ],
    },
    {
      key: "closeout",
      name: "Sprint Close",
      sortOrder: 3,
      tasks: [
        { key: "demo", title: "Sprint demo / review", priority: "HIGH", sortOrder: 0 },
        { key: "retro", title: "Sprint retrospective", priority: "HIGH", sortOrder: 1 },
        { key: "metrics", title: "Log velocity & cycle-time metrics", priority: "LOW", sortOrder: 2 },
      ],
    },
  ],
};

const bugTriage: TemplateSeed = {
  id: "tpl_bug_triage",
  name: "Bug Triage & Stability",
  description: "Triage, prioritize, and burn down a bug backlog",
  category: "engineering",
  sections: [
    {
      key: "intake",
      name: "Intake",
      sortOrder: 0,
      tasks: [
        { key: "collect", title: "Collect all open bug reports", priority: "HIGH", sortOrder: 0 },
        { key: "dedupe", title: "De-duplicate reports", priority: "MEDIUM", sortOrder: 1 },
        { key: "reproduce", title: "Reproduce steps & environments", priority: "HIGH", sortOrder: 2 },
        { key: "severity", title: "Assign severity (S1–S4)", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "prioritize",
      name: "Prioritization",
      sortOrder: 1,
      tasks: [
        { key: "pm-review", title: "PM review & priority call", priority: "HIGH", sortOrder: 0 },
        { key: "assign-owner", title: "Assign owners", priority: "HIGH", sortOrder: 1 },
        { key: "target", title: "Set target fix versions", priority: "MEDIUM", sortOrder: 2 },
      ],
    },
    {
      key: "fix",
      name: "Fix & Verify",
      sortOrder: 2,
      tasks: [
        { key: "fix", title: "Fix S1/S2 bugs", priority: "URGENT", sortOrder: 0 },
        { key: "regression", title: "Write regression tests", priority: "HIGH", sortOrder: 1 },
        { key: "verify", title: "QA verification", priority: "HIGH", sortOrder: 2 },
        { key: "close", title: "Close tickets & notify reporters", priority: "MEDIUM", sortOrder: 3 },
      ],
    },
  ],
};

const incidentResponse: TemplateSeed = {
  id: "tpl_incident_response",
  name: "Incident Response",
  description: "Coordinate response to a production incident from detection to post-mortem",
  category: "engineering",
  variables: [
    { key: "incident_id", label: "Incident ID", type: "text", required: true },
    { key: "severity", label: "Severity", type: "text", required: true, defaultValue: "SEV2" },
  ],
  sections: [
    {
      key: "detect",
      name: "Detect & Declare",
      sortOrder: 0,
      tasks: [
        { key: "confirm", title: "Confirm alert is a real incident", priority: "URGENT", sortOrder: 0 },
        { key: "declare", title: "Declare {{severity}} incident {{incident_id}}", priority: "URGENT", sortOrder: 1 },
        { key: "commander", title: "Assign incident commander", priority: "URGENT", sortOrder: 2 },
        { key: "channel", title: "Open incident channel / bridge", priority: "URGENT", sortOrder: 3 },
      ],
    },
    {
      key: "mitigate",
      name: "Mitigate",
      sortOrder: 1,
      tasks: [
        { key: "scope", title: "Scope user impact", priority: "URGENT", sortOrder: 0 },
        { key: "rollback", title: "Identify rollback / mitigation path", priority: "URGENT", sortOrder: 1 },
        { key: "apply", title: "Apply mitigation", priority: "URGENT", sortOrder: 2 },
        { key: "statuspage", title: "Update statuspage", priority: "HIGH", sortOrder: 3 },
        { key: "comms", title: "Internal & customer comms", priority: "HIGH", sortOrder: 4 },
      ],
    },
    {
      key: "resolve",
      name: "Resolve & Learn",
      sortOrder: 2,
      tasks: [
        { key: "resolve", title: "Confirm resolution & monitoring", priority: "HIGH", sortOrder: 0 },
        { key: "timeline", title: "Build incident timeline", priority: "HIGH", sortOrder: 1 },
        { key: "postmortem", title: "Write blameless post-mortem", priority: "HIGH", sortOrder: 2 },
        { key: "actions", title: "Action items & owners", priority: "HIGH", sortOrder: 3 },
        { key: "share", title: "Share post-mortem with org", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
  ],
};

// ───────────────────────────────────────────────────────────────
// PEOPLE / HR
// ───────────────────────────────────────────────────────────────

const employeeOnboarding: TemplateSeed = {
  id: "tpl_employee_onboarding",
  name: "Employee Onboarding",
  description: "30/60/90-day onboarding plan for a new team member",
  category: "hr",
  variables: [
    { key: "employee_name", label: "Employee Name", type: "text", required: true },
    { key: "role", label: "Role", type: "text", required: true },
    { key: "start_date", label: "Start Date", type: "date", required: true },
    { key: "manager", label: "Manager", type: "text", required: true },
  ],
  sections: [
    {
      key: "pre-start",
      name: "Pre-Start",
      sortOrder: 0,
      tasks: [
        { key: "offer", title: "Send welcome email to {{employee_name}}", priority: "HIGH", sortOrder: 0 },
        { key: "equipment", title: "Order equipment & accessories", priority: "HIGH", sortOrder: 1 },
        { key: "accounts", title: "Provision accounts & access", priority: "HIGH", sortOrder: 2, checklist: ["Email", "SSO", "Slack", "Git", "1Password", "Calendar"] },
        { key: "workspace", title: "Prepare workspace / shipping", priority: "MEDIUM", sortOrder: 3 },
        { key: "buddy", title: "Assign onboarding buddy", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
    {
      key: "week-1",
      name: "Week 1",
      sortOrder: 1,
      tasks: [
        { key: "welcome", title: "Day 1 welcome & tour", priority: "HIGH", sortOrder: 0 },
        { key: "hr-docs", title: "HR paperwork & compliance", priority: "HIGH", sortOrder: 1 },
        { key: "intros", title: "Team & stakeholder intros", priority: "HIGH", sortOrder: 2 },
        { key: "tools", title: "Tools & systems walkthrough", priority: "MEDIUM", sortOrder: 3 },
        { key: "role-context", title: "Review role expectations with {{manager}}", priority: "HIGH", sortOrder: 4 },
      ],
    },
    {
      key: "30-day",
      name: "First 30 Days",
      sortOrder: 2,
      tasks: [
        { key: "learn", title: "Product & codebase deep-dive", priority: "HIGH", sortOrder: 0 },
        { key: "first-ship", title: "Ship first small project", priority: "HIGH", sortOrder: 1 },
        { key: "goals-30", title: "Set 30/60/90 goals", priority: "HIGH", sortOrder: 2 },
        { key: "check-in", title: "30-day check-in with manager", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "60-90",
      name: "60 / 90-Day Review",
      sortOrder: 3,
      tasks: [
        { key: "feedback", title: "Gather peer feedback", priority: "MEDIUM", sortOrder: 0 },
        { key: "60-review", title: "60-day review", priority: "HIGH", sortOrder: 1 },
        { key: "90-review", title: "90-day performance review", priority: "HIGH", sortOrder: 2 },
        { key: "survey", title: "Onboarding experience survey", priority: "LOW", sortOrder: 3 },
      ],
    },
  ],
};

const performanceReview: TemplateSeed = {
  id: "tpl_performance_review",
  name: "Performance Review Cycle",
  description: "Quarterly or annual performance review workflow",
  category: "hr",
  variables: [
    { key: "review_period", label: "Review Period", type: "text", required: true, defaultValue: "Q1" },
  ],
  sections: [
    {
      key: "prep",
      name: "Preparation",
      sortOrder: 0,
      tasks: [
        { key: "calibrate", title: "Calibrate rating rubric", priority: "HIGH", sortOrder: 0 },
        { key: "templates", title: "Prepare review templates", priority: "HIGH", sortOrder: 1 },
        { key: "comms", title: "Announce {{review_period}} cycle", priority: "MEDIUM", sortOrder: 2 },
      ],
    },
    {
      key: "gather",
      name: "Gather Feedback",
      sortOrder: 1,
      tasks: [
        { key: "self", title: "Self-assessments", priority: "HIGH", sortOrder: 0 },
        { key: "peer", title: "360° peer feedback", priority: "HIGH", sortOrder: 1 },
        { key: "manager", title: "Manager assessments", priority: "HIGH", sortOrder: 2 },
      ],
    },
    {
      key: "calibrate",
      name: "Calibration & Delivery",
      sortOrder: 2,
      tasks: [
        { key: "calib-meet", title: "Calibration meetings", priority: "HIGH", sortOrder: 0 },
        { key: "ratings", title: "Finalize ratings", priority: "HIGH", sortOrder: 1 },
        { key: "comp", title: "Compensation decisions", priority: "HIGH", sortOrder: 2 },
        { key: "deliver", title: "Deliver reviews 1:1", priority: "HIGH", sortOrder: 3 },
        { key: "goals", title: "Set next-period goals", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
  ],
};

// ───────────────────────────────────────────────────────────────
// EVENTS / SALES / DESIGN
// ───────────────────────────────────────────────────────────────

const webinarEvent: TemplateSeed = {
  id: "tpl_webinar",
  name: "Webinar / Virtual Event",
  description: "Plan, promote, and run a virtual event end-to-end",
  category: "events",
  variables: [
    { key: "event_name", label: "Event Name", type: "text", required: true },
    { key: "event_date", label: "Event Date", type: "date", required: true },
  ],
  sections: [
    {
      key: "plan",
      name: "Planning",
      sortOrder: 0,
      tasks: [
        { key: "topic", title: "Finalize topic & abstract", priority: "HIGH", sortOrder: 0 },
        { key: "speakers", title: "Confirm speakers", priority: "HIGH", sortOrder: 1 },
        { key: "platform", title: "Pick streaming platform", priority: "HIGH", sortOrder: 2 },
        { key: "date", title: "Lock date: {{event_date}}", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "promote",
      name: "Promotion",
      sortOrder: 1,
      tasks: [
        { key: "landing", title: "Event landing page", priority: "HIGH", sortOrder: 0 },
        { key: "email", title: "Email invitation series", priority: "HIGH", sortOrder: 1 },
        { key: "social", title: "Social promo calendar", priority: "MEDIUM", sortOrder: 2 },
        { key: "paid", title: "Paid promotion", priority: "MEDIUM", sortOrder: 3 },
        { key: "partners", title: "Partner cross-promo", priority: "LOW", sortOrder: 4 },
      ],
    },
    {
      key: "produce",
      name: "Production",
      sortOrder: 2,
      tasks: [
        { key: "slides", title: "Build slide deck", priority: "HIGH", sortOrder: 0 },
        { key: "demo", title: "Rehearse demo", priority: "HIGH", sortOrder: 1 },
        { key: "run-sheet", title: "Run-of-show document", priority: "HIGH", sortOrder: 2 },
        { key: "dry-run", title: "Full dry run", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "live",
      name: "Event Day",
      sortOrder: 3,
      tasks: [
        { key: "tech-check", title: "Tech check 30 min prior", priority: "URGENT", sortOrder: 0 },
        { key: "go-live", title: "Go live {{event_name}}", priority: "URGENT", sortOrder: 1 },
        { key: "moderate", title: "Moderate chat & Q&A", priority: "HIGH", sortOrder: 2 },
      ],
    },
    {
      key: "followup",
      name: "Follow-up",
      sortOrder: 4,
      tasks: [
        { key: "recording", title: "Publish recording", priority: "HIGH", sortOrder: 0 },
        { key: "thanks", title: "Thank-you email to attendees", priority: "HIGH", sortOrder: 1 },
        { key: "leads", title: "Hand off leads to sales", priority: "HIGH", sortOrder: 2 },
        { key: "survey", title: "Attendee survey", priority: "MEDIUM", sortOrder: 3 },
        { key: "report", title: "Event performance report", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
  ],
};

const clientOnboarding: TemplateSeed = {
  id: "tpl_client_onboarding",
  name: "Client Onboarding",
  description: "Onboard a new customer from contract signature to first value",
  category: "sales",
  variables: [
    { key: "client_name", label: "Client Name", type: "text", required: true },
    { key: "plan", label: "Plan", type: "text", required: false, defaultValue: "Pro" },
  ],
  sections: [
    {
      key: "kickoff",
      name: "Kickoff",
      sortOrder: 0,
      tasks: [
        { key: "welcome", title: "Welcome email to {{client_name}}", priority: "HIGH", sortOrder: 0 },
        { key: "csm", title: "Assign CSM & support pod", priority: "HIGH", sortOrder: 1 },
        { key: "kickoff-meet", title: "Kickoff call", priority: "HIGH", sortOrder: 2 },
        { key: "goals", title: "Document success goals", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "setup",
      name: "Setup & Integration",
      sortOrder: 1,
      tasks: [
        { key: "provision", title: "Provision {{plan}} account", priority: "HIGH", sortOrder: 0 },
        { key: "sso", title: "Configure SSO / SCIM", priority: "HIGH", sortOrder: 1 },
        { key: "import", title: "Import initial data", priority: "HIGH", sortOrder: 2 },
        { key: "integrations", title: "Connect integrations", priority: "MEDIUM", sortOrder: 3 },
        { key: "customize", title: "Customize workspace", priority: "MEDIUM", sortOrder: 4 },
      ],
    },
    {
      key: "enable",
      name: "Enablement",
      sortOrder: 2,
      tasks: [
        { key: "training-admin", title: "Admin training session", priority: "HIGH", sortOrder: 0 },
        { key: "training-users", title: "End-user training", priority: "HIGH", sortOrder: 1 },
        { key: "playbook", title: "Share success playbook", priority: "MEDIUM", sortOrder: 2 },
      ],
    },
    {
      key: "value",
      name: "First Value",
      sortOrder: 3,
      tasks: [
        { key: "first-win", title: "Deliver first measurable win", priority: "HIGH", sortOrder: 0 },
        { key: "checkin-30", title: "30-day health check", priority: "HIGH", sortOrder: 1 },
        { key: "qbr-prep", title: "Schedule QBR", priority: "MEDIUM", sortOrder: 2 },
      ],
    },
  ],
};

const designSprint: TemplateSeed = {
  id: "tpl_design_sprint",
  name: "5-Day Design Sprint",
  description: "Classic Google Ventures 5-day design sprint",
  category: "design",
  variables: [
    { key: "challenge", label: "Sprint Challenge", type: "text", required: true },
  ],
  sections: [
    {
      key: "mon",
      name: "Monday — Map",
      sortOrder: 0,
      tasks: [
        { key: "goal", title: "Set long-term goal for {{challenge}}", priority: "HIGH", sortOrder: 0 },
        { key: "map", title: "Map the problem", priority: "HIGH", sortOrder: 1 },
        { key: "experts", title: "Ask the experts", priority: "MEDIUM", sortOrder: 2 },
        { key: "target", title: "Pick a target", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "tue",
      name: "Tuesday — Sketch",
      sortOrder: 1,
      tasks: [
        { key: "remix", title: "Lightning demos & remix", priority: "HIGH", sortOrder: 0 },
        { key: "sketch", title: "4-step sketch", priority: "HIGH", sortOrder: 1 },
      ],
    },
    {
      key: "wed",
      name: "Wednesday — Decide",
      sortOrder: 2,
      tasks: [
        { key: "critique", title: "Art museum critique", priority: "HIGH", sortOrder: 0 },
        { key: "straw-poll", title: "Straw poll vote", priority: "HIGH", sortOrder: 1 },
        { key: "supervote", title: "Supervote by decider", priority: "HIGH", sortOrder: 2 },
        { key: "storyboard", title: "Storyboard the flow", priority: "HIGH", sortOrder: 3 },
      ],
    },
    {
      key: "thu",
      name: "Thursday — Prototype",
      sortOrder: 3,
      tasks: [
        { key: "prototype", title: "Build clickable prototype", priority: "HIGH", sortOrder: 0 },
        { key: "interview-prep", title: "Prep interview script", priority: "MEDIUM", sortOrder: 1 },
        { key: "recruit", title: "Recruit 5 testers", priority: "MEDIUM", sortOrder: 2 },
      ],
    },
    {
      key: "fri",
      name: "Friday — Test",
      sortOrder: 4,
      tasks: [
        { key: "interviews", title: "Run 5 user interviews", priority: "HIGH", sortOrder: 0 },
        { key: "synth", title: "Synthesize findings", priority: "HIGH", sortOrder: 1 },
        { key: "decide", title: "Decide next steps", priority: "HIGH", sortOrder: 2 },
      ],
    },
  ],
};

// ───────────────────────────────────────────────────────────────

async function seedTemplates() {
  const allTemplates: TemplateSeed[] = [
    channelExecution,
    contentCalendar,
    paidAds,
    productLaunch,
    sprintPlanning,
    bugTriage,
    incidentResponse,
    employeeOnboarding,
    performanceReview,
    webinarEvent,
    clientOnboarding,
    designSprint,
  ];

  const results = await Promise.all(allTemplates.map((t) => upsertTemplate(t)));

  // Recompose the Product Launch components (unchanged structure — keeps existing gallery flow)
  const campaignTemplate = results.find((t) => t.id === "tpl_product_launch")!;
  const contentCalendarTemplate = results.find((t) => t.id === "tpl_content_calendar")!;
  const paidAdsTemplate = results.find((t) => t.id === "tpl_paid_ads")!;
  const channelTemplate = results.find((t) => t.id === "tpl_channel_generic")!;

  await prisma.templateComponent.upsert({
    where: { parentTemplateId_key: { parentTemplateId: campaignTemplate.id, key: "content_calendar" } },
    update: {},
    create: {
      parentTemplateId: campaignTemplate.id,
      childTemplateId: contentCalendarTemplate.id,
      key: "content_calendar",
      label: "Content Calendar",
      inclusionMode: "ALWAYS",
      outputMode: "SECTION",
      sortOrder: 0,
      variableBindings: [
        { childVariableKey: "campaign_name", source: { type: "parent_variable", key: "campaign_name" } },
      ],
    },
  });

  await prisma.templateComponent.upsert({
    where: { parentTemplateId_key: { parentTemplateId: campaignTemplate.id, key: "paid_ads" } },
    update: {},
    create: {
      parentTemplateId: campaignTemplate.id,
      childTemplateId: paidAdsTemplate.id,
      key: "paid_ads",
      label: "Paid Advertising Setup",
      inclusionMode: "OPTIONAL",
      outputMode: "PROJECT",
      sortOrder: 1,
      variableBindings: [
        { childVariableKey: "campaign_name", source: { type: "parent_variable", key: "campaign_name" } },
        { childVariableKey: "budget", source: { type: "parent_variable", key: "budget" } },
      ],
    },
  });

  await prisma.templateComponent.upsert({
    where: { parentTemplateId_key: { parentTemplateId: campaignTemplate.id, key: "channel_execution" } },
    update: {},
    create: {
      parentTemplateId: campaignTemplate.id,
      childTemplateId: channelTemplate.id,
      key: "channel_execution",
      label: "Execution Channels",
      inclusionMode: "DYNAMIC",
      outputMode: "PROJECT",
      sortOrder: 2,
      minSelections: 1,
      maxSelections: 10,
      variableBindings: [
        { childVariableKey: "campaign_name", source: { type: "parent_variable", key: "campaign_name" } },
        { childVariableKey: "channel_name", source: { type: "dynamic_option", field: "channel_name" } },
        { childVariableKey: "content_format", source: { type: "dynamic_option", field: "content_format" } },
      ],
      dynamicOptions: [
        { value: "instagram", label: "Instagram", icon: "instagram", variableOverrides: { channel_name: "Instagram", content_format: "Reels + Stories", platform_color: "#E1306C" } },
        { value: "tiktok", label: "TikTok", icon: "tiktok", variableOverrides: { channel_name: "TikTok", content_format: "Short-form Video", platform_color: "#010101" } },
        { value: "youtube", label: "YouTube", icon: "youtube", variableOverrides: { channel_name: "YouTube", content_format: "Long-form + Shorts", platform_color: "#FF0000" } },
        { value: "linkedin", label: "LinkedIn", icon: "linkedin", variableOverrides: { channel_name: "LinkedIn", content_format: "Posts + Articles", platform_color: "#0A66C2" } },
        { value: "email", label: "Email Marketing", icon: "mail", variableOverrides: { channel_name: "Email", content_format: "Newsletter + Drip", platform_color: "#4F46E5" } },
      ],
    },
  });

  console.log(`Seed completed: ${results.length} global templates upserted`);
  for (const t of results) console.log(`  - ${t.id}: ${t.name}`);
  console.log("  + 3 components linked to Product Launch Campaign");
}

seedTemplates()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => {
    fireAndForget(prisma.$disconnect(), "scripts:disconnect");
  });
