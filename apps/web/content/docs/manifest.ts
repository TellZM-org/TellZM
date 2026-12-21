// Sidebar navigation for /docs. Drop a new .md file under content/docs/ and
// add one line here. Section order = display order. Addresses of the
// installation are written as {{docs.…}}, see src/edition-types/docs.ts.

import { docsHelpSection } from "@edition/docs-help";

export type DocPage = {
  title: string;
  slug: string;
  /** From the folder of the web app. */
  file: string;
  summary?: string;
};

export type DocSection = {
  title: string;
  slug: string;
  // Lucide icon name (string lookup happens in the layout component).
  icon: "Workflow" | "Boxes" | "Sparkles" | "BookOpen";
  description?: string;
  pages: DocPage[];
};

const selfHostingSection: DocSection = {
  title: "Self-hosting",
  slug: "self-hosting",
  icon: "Sparkles",
  description:
    "Install and run TellZM on your own server: Docker Compose, settings, backups, version updates, and optional email.",
  pages: [
    {
      title: "Install",
      slug: "self-hosting/install",
      file: "content/docs/self-hosting/install.md",
      summary: "Requirements, first start, localhost, private names, and offline images.",
    },
    {
      title: "Settings",
      slug: "self-hosting/settings",
      file: "content/docs/self-hosting/settings.md",
      summary: "Every variable in .env.example, object storage, and a reverse proxy in front.",
    },
    {
      title: "Email",
      slug: "self-hosting/email",
      file: "content/docs/self-hosting/email.md",
      summary: "Run without mail, configure SMTP or Resend, and spot misconfiguration.",
    },
    {
      title: "Accounts",
      slug: "self-hosting/accounts",
      file: "content/docs/self-hosting/accounts.md",
      summary: "Invitations, roles, two-step sign-in, sessions, and tellzm recovery commands.",
    },
    {
      title: "Backup",
      slug: "self-hosting/backup",
      file: "content/docs/self-hosting/backup.md",
      summary: "backup.sh, restore.sh, cron, and verifying an archive.",
    },
    {
      title: "Version updates",
      slug: "self-hosting/upgrade",
      file: "content/docs/self-hosting/upgrade.md",
      summary: "Release notes, pull, migrate, rollback, and a migrate that stopped halfway.",
    },
    {
      title: "AI assistants",
      slug: "self-hosting/ai-assistants",
      file: "content/docs/self-hosting/ai-assistants.md",
      summary: "MCP URL on your domain and what private names need.",
    },
    {
      title: "Build from source",
      slug: "self-hosting/build-from-source",
      file: "content/docs/self-hosting/build-from-source.md",
      summary: "Docker builds, TELLZM_IMAGES, SOURCE_URL, and the AGPL.",
    },
  ],
};

export const DOC_SECTIONS: DocSection[] = [
  docsHelpSection,
  selfHostingSection,
  {
    title: "n8n nodes",
    slug: "n8n",
    icon: "Workflow",
    description:
      "Community node package that wires n8n workflows into your TellZM workspaces — tasks, processes, forms, pages, and more.",
    pages: [
      {
        title: "Overview",
        slug: "n8n",
        file: "content/docs/n8n/index.md",
        summary: "Install, connect, and use the TellZM n8n community nodes.",
      },
      {
        title: "Credentials",
        slug: "n8n/credentials",
        file: "content/docs/n8n/credentials.md",
        summary: "OAuth + PKCE setup. (No client secret needed.)",
      },
      {
        title: "Trigger filters",
        slug: "n8n/filters",
        file: "content/docs/n8n/filters.md",
        summary: "Filter-tree syntax for the TellZM Trigger node.",
      },
      {
        title: "Troubleshooting",
        slug: "n8n/troubleshooting",
        file: "content/docs/n8n/troubleshooting.md",
        summary: "Common install + auth issues.",
      },
    ],
  },
  {
    title: "MCP server",
    slug: "mcp",
    icon: "Boxes",
    description:
      "Model Context Protocol surface exposed at {{docs.mcpHost}} — connect Claude, ChatGPT, or custom MCP clients.",
    pages: [
      {
        title: "Overview",
        slug: "mcp",
        file: "content/docs/mcp/index.md",
        summary: "The MCP endpoint, OAuth flow, and multi-workspace headers.",
      },
    ],
  },
  {
    title: "Data Table APIs",
    slug: "data-table-apis",
    icon: "Boxes",
    description:
      "Publish a Base table as a read-only HTTP endpoint — public or API-key authenticated — with a creator-defined field allowlist.",
    pages: [
      {
        title: "Overview",
        slug: "data-table-apis",
        file: "content/docs/data-table-apis/index.md",
        summary: "Publishing, access modes, query syntax, rate limits, and key rotation.",
      },
    ],
  },
];

/** Flat list — used for routing + prev/next navigation. */
export const ALL_DOC_PAGES = DOC_SECTIONS.flatMap((s) =>
  s.pages.map((p) => ({
    ...p,
    sectionTitle: s.title,
    sectionSlug: s.slug,
    sectionFirstSlug: s.pages[0]?.slug ?? s.slug,
  })),
);

export function findDocPage(slug: string) {
  return ALL_DOC_PAGES.find((p) => p.slug === slug);
}

/** Previous + next page (manifest order) for the prev/next nav at the bottom. */
export function siblingPages(slug: string): {
  prev: (typeof ALL_DOC_PAGES)[number] | null;
  next: (typeof ALL_DOC_PAGES)[number] | null;
} {
  const idx = ALL_DOC_PAGES.findIndex((p) => p.slug === slug);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? ALL_DOC_PAGES[idx - 1]! : null,
    next: idx < ALL_DOC_PAGES.length - 1 ? ALL_DOC_PAGES[idx + 1]! : null,
  };
}
