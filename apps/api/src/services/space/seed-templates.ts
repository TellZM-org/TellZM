import type { PrismaClient } from "@prisma/client";

type FieldDef = { name: string; type: string; config: Record<string, unknown>; isPrimary?: boolean };

type ContentTypeDef = { name: string; icon?: string; color?: string; fieldNames: string[] };

type TemplateConfig = {
  fields: FieldDef[];
  categories: Array<{ id: string; name: string; color?: string }>;
  contentTypes: ContentTypeDef[];
  defaultView: string;
  boardGroupByFieldId?: string;
};

/**
 * One delivery lifecycle, shared by every template that tracks work being
 * built. Three different lifecycles used to be spelled out inline — Bug Tracker
 * (Open/In Progress/Resolved/Closed), Backlog (New/Groomed/Planned/Done) and
 * Brainstorming (New/Exploring/Approved/Rejected) — so a workspace using more
 * than one space could not compare or roll up status across them, and two of
 * the three had no in-flight state at all: work jumped from planned to done
 * with nothing in between.
 */
const DELIVERY_STATUS_OPTIONS = [
  { id: "backlog", label: "Backlog", color: "#888884" },
  { id: "ready", label: "Ready", color: "#60A5FA" },
  { id: "in_progress", label: "In Progress", color: "#FBBF24" },
  { id: "in_review", label: "In Review", color: "#A78BFA" },
  { id: "shipped", label: "Shipped", color: "#34D399" },
  { id: "wont_do", label: "Won't Do", color: "#F87171" },
];

/** Shared ranking scales, so priority means the same thing in every space. */
const PRIORITY_OPTIONS = [
  { id: "p1", label: "P1 — Must Have", color: "#F87171" },
  { id: "p2", label: "P2 — Should Have", color: "#FB923C" },
  { id: "p3", label: "P3 — Nice to Have", color: "#FBBF24" },
  { id: "p4", label: "P4 — Won't Have", color: "#888884" },
];

const SEVERITY_OPTIONS = [
  { id: "critical", label: "Critical", color: "#F87171" },
  { id: "high", label: "High", color: "#FB923C" },
  { id: "medium", label: "Medium", color: "#FBBF24" },
  { id: "low", label: "Low", color: "#60A5FA" },
];

const IMPACT_OPTIONS = [
  { id: "high", label: "High", color: "#F87171" },
  { id: "medium", label: "Medium", color: "#FBBF24" },
  { id: "low", label: "Low", color: "#60A5FA" },
];

/**
 * Delivery traceability. Both use field types that already exist, so this is
 * template content rather than new capability: "Done" can now record what
 * shipped it and when.
 */
const DELIVERY_TRACE_FIELDS: FieldDef[] = [
  { name: "PR / Commit", type: "url", config: { type: "url" } },
  { name: "Shipped Date", type: "date", config: { type: "date" } },
];

const SYSTEM_TEMPLATES: Array<{
  name: string;
  description: string;
  category: string;
  icon: string;
  config: TemplateConfig;
}> = [
  {
    name: "Bug Tracker",
    description: "Track bugs and issues with severity, status, and assignee. Board view grouped by status.",
    category: "bug_tracker",
    icon: "bug",
    config: {
      fields: [
        { name: "Title", type: "text", config: { type: "text" }, isPrimary: true },
        { name: "Description", type: "rich_text", config: { type: "rich_text" } },
        { name: "Status", type: "select", config: { type: "select", options: DELIVERY_STATUS_OPTIONS } },
        { name: "Severity", type: "select", config: { type: "select", options: SEVERITY_OPTIONS } },
        { name: "Assignee", type: "user", config: { type: "user" } },
        { name: "Due Date", type: "date", config: { type: "date" } },
        ...DELIVERY_TRACE_FIELDS,
      ],
      categories: [
        { id: "ui", name: "UI/UX", color: "#A78BFA" },
        { id: "backend", name: "Backend", color: "#34D399" },
        { id: "api", name: "API", color: "#60A5FA" },
        { id: "infra", name: "Infrastructure", color: "#FB923C" },
      ],
      contentTypes: [
        { name: "Bug", icon: "bug", color: "#F87171", fieldNames: ["Title", "Description", "Status", "Severity", "Assignee", "PR / Commit", "Shipped Date"] },
        { name: "Feature Request", icon: "sparkles", color: "#7C6FF7", fieldNames: ["Title", "Description", "Status", "Assignee", "Due Date", "PR / Commit", "Shipped Date"] },
        { name: "Improvement", icon: "trending-up", color: "#34D399", fieldNames: ["Title", "Description", "Status", "Assignee", "PR / Commit", "Shipped Date"] },
      ],
      defaultView: "board",
      boardGroupByFieldId: "__status__",
    },
  },
  {
    name: "Forum",
    description: "Discussion forum with topics, rich text posts, and threaded comments.",
    category: "forum",
    icon: "message-square",
    config: {
      fields: [
        { name: "Topic", type: "text", config: { type: "text" }, isPrimary: true },
        { name: "Body", type: "rich_text", config: { type: "rich_text" } },
        { name: "Category", type: "select", config: { type: "select", options: [
          { id: "general", label: "General", color: "#888884" },
          { id: "question", label: "Question", color: "#60A5FA" },
          { id: "announcement", label: "Announcement", color: "#FBBF24" },
          { id: "discussion", label: "Discussion", color: "#34D399" },
        ] } },
      ],
      categories: [
        { id: "general", name: "General" },
        { id: "questions", name: "Questions", color: "#60A5FA" },
        { id: "announcements", name: "Announcements", color: "#FBBF24" },
      ],
      contentTypes: [
        { name: "Discussion", icon: "message-square", color: "#34D399", fieldNames: ["Topic", "Body", "Category"] },
        { name: "Question", icon: "help-circle", color: "#60A5FA", fieldNames: ["Topic", "Body"] },
        { name: "Announcement", icon: "megaphone", color: "#FBBF24", fieldNames: ["Topic", "Body"] },
      ],
      defaultView: "list",
    },
  },
  {
    name: "Backlog",
    description: "Product backlog with stories, priority ranking, and effort estimation.",
    category: "backlog",
    icon: "layers",
    config: {
      fields: [
        { name: "Story", type: "text", config: { type: "text" }, isPrimary: true },
        { name: "Description", type: "rich_text", config: { type: "rich_text" } },
        { name: "Priority", type: "select", config: { type: "select", options: PRIORITY_OPTIONS } },
        { name: "Estimate", type: "number", config: { type: "number" } },
        { name: "Status", type: "select", config: { type: "select", options: DELIVERY_STATUS_OPTIONS } },
        { name: "Assignee", type: "user", config: { type: "user" } },
        ...DELIVERY_TRACE_FIELDS,
      ],
      categories: [],
      contentTypes: [
        { name: "User Story", icon: "user", color: "#7C6FF7", fieldNames: ["Story", "Description", "Priority", "Estimate", "Status", "Assignee", "PR / Commit", "Shipped Date"] },
        { name: "Task", icon: "check-square", color: "#34D399", fieldNames: ["Story", "Description", "Status", "Estimate", "Assignee", "PR / Commit", "Shipped Date"] },
        { name: "Epic", icon: "layers", color: "#FB923C", fieldNames: ["Story", "Description", "Priority", "Status", "Assignee"] },
      ],
      defaultView: "board",
      boardGroupByFieldId: "__status__",
    },
  },
  {
    name: "Quick Actions",
    description: "Simple task list with checkboxes for quick to-dos and action items.",
    category: "quick_actions",
    icon: "zap",
    config: {
      fields: [
        { name: "Action", type: "text", config: { type: "text" }, isPrimary: true },
        { name: "Done", type: "checkbox", config: { type: "checkbox" } },
        { name: "Due Date", type: "date", config: { type: "date" } },
        { name: "Assignee", type: "user", config: { type: "user" } },
      ],
      categories: [],
      contentTypes: [
        { name: "Quick Action", icon: "zap", color: "#FBBF24", fieldNames: ["Action", "Done", "Due Date", "Assignee"] },
        { name: "Note", icon: "file-text", color: "#60A5FA", fieldNames: ["Action"] },
      ],
      defaultView: "list",
    },
  },
  {
    name: "Brainstorming",
    description: "Capture and organize ideas with categories and voting.",
    category: "brainstorming",
    icon: "lightbulb",
    config: {
      fields: [
        { name: "Idea", type: "text", config: { type: "text" }, isPrimary: true },
        { name: "Details", type: "rich_text", config: { type: "rich_text" } },
        { name: "Category", type: "select", config: { type: "select", options: [
          { id: "product", label: "Product", color: "#7C6FF7" },
          { id: "growth", label: "Growth", color: "#34D399" },
          { id: "process", label: "Process", color: "#FBBF24" },
          { id: "culture", label: "Culture", color: "#F472B6" },
        ] } },
        { name: "Votes", type: "number", config: { type: "number" } },
        // Ideation states are kept — an idea board is not a delivery board and
        // forcing it through "In Review" would be wrong. What it lacked was any
        // TERMINAL state: an approved idea that shipped could not be closed,
        // which is the concrete failure that prompted this. Shipped / Won't Do
        // use the same ids as the delivery lifecycle so status rolls up across
        // spaces.
        { name: "Status", type: "select", config: { type: "select", options: [
          { id: "new", label: "New", color: "#888884" },
          { id: "exploring", label: "Exploring", color: "#60A5FA" },
          { id: "approved", label: "Approved", color: "#34D399" },
          { id: "in_progress", label: "In Progress", color: "#FBBF24" },
          { id: "shipped", label: "Shipped", color: "#34D399" },
          { id: "wont_do", label: "Won't Do", color: "#F87171" },
        ] } },
      ],
      categories: [
        { id: "product", name: "Product", color: "#7C6FF7" },
        { id: "growth", name: "Growth", color: "#34D399" },
        { id: "process", name: "Process", color: "#FBBF24" },
      ],
      contentTypes: [
        { name: "Idea", icon: "lightbulb", color: "#FBBF24", fieldNames: ["Idea", "Details", "Category", "Votes"] },
        { name: "Proposal", icon: "file-text", color: "#7C6FF7", fieldNames: ["Idea", "Details", "Category", "Status", "Votes"] },
        { name: "Feedback", icon: "message-circle", color: "#34D399", fieldNames: ["Idea", "Details", "Category"] },
      ],
      defaultView: "list",
    },
  },
  {
    name: "Software Delivery",
    description:
      "Agile delivery roadmap: stories, epics and bugs on one board, with a standard "
      + "Backlog → Ready → In Progress → In Review → Shipped lifecycle and traceability "
      + "back to the PR that shipped each item.",
    category: "software_delivery",
    icon: "rocket",
    config: {
      fields: [
        { name: "Title", type: "text", config: { type: "text" }, isPrimary: true },
        { name: "Description", type: "rich_text", config: { type: "rich_text" } },
        { name: "Status", type: "select", config: { type: "select", options: DELIVERY_STATUS_OPTIONS } },
        { name: "Priority", type: "select", config: { type: "select", options: PRIORITY_OPTIONS } },
        { name: "Impact", type: "select", config: { type: "select", options: IMPACT_OPTIONS } },
        { name: "Severity", type: "select", config: { type: "select", options: SEVERITY_OPTIONS } },
        { name: "Assignee", type: "user", config: { type: "user" } },
        { name: "Estimate", type: "number", config: { type: "number" } },
        { name: "Target Date", type: "date", config: { type: "date" } },
        ...DELIVERY_TRACE_FIELDS,
      ],
      categories: [
        { id: "product", name: "Product", color: "#7C6FF7" },
        { id: "platform", name: "Platform", color: "#60A5FA" },
        { id: "infra", name: "Infrastructure", color: "#FB923C" },
      ],
      contentTypes: [
        { name: "Story", icon: "user", color: "#7C6FF7", fieldNames: ["Title", "Description", "Status", "Priority", "Assignee", "Estimate", "Target Date", "PR / Commit", "Shipped Date"] },
        { name: "Bug", icon: "bug", color: "#F87171", fieldNames: ["Title", "Description", "Status", "Severity", "Assignee", "PR / Commit", "Shipped Date"] },
        { name: "Improvement", icon: "trending-up", color: "#34D399", fieldNames: ["Title", "Description", "Status", "Impact", "Assignee", "PR / Commit", "Shipped Date"] },
        { name: "Epic", icon: "layers", color: "#FB923C", fieldNames: ["Title", "Description", "Status", "Priority", "Target Date"] },
      ],
      defaultView: "board",
      boardGroupByFieldId: "__status__",
    },
  },
];

/**
 * Reconcile the system templates in the database with the definitions above.
 *
 * Existing system rows are UPDATED, not skipped. The previous version returned
 * early once the row count matched and `continue`d past every row that already
 * existed, which made the definitions in this file write-once: editing a
 * template's fields or status options changed nothing, because no row was ever
 * rewritten. Every space seeded afterwards still got the original config.
 *
 * Only `isSystem: true` rows are touched. A workspace's own saved templates are
 * user data and are never rewritten from here.
 */
export async function ensureSystemTemplates(prisma: PrismaClient): Promise<void> {
  for (const tmpl of SYSTEM_TEMPLATES) {
    const exists = await prisma.spaceTemplate.findFirst({
      where: { isSystem: true, category: tmpl.category },
      select: { id: true },
    });

    const data = {
      name: tmpl.name,
      description: tmpl.description,
      icon: tmpl.icon,
      config: tmpl.config as unknown as object,
    };

    if (exists) {
      await prisma.spaceTemplate.update({ where: { id: exists.id }, data });
      continue;
    }

    await prisma.spaceTemplate.create({
      data: { ...data, category: tmpl.category, isSystem: true, workspaceId: null },
    });
  }
}
