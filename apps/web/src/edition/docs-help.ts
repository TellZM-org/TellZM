import type { DocsHelpSection } from "../edition-types/docs";

export const docsHelpSection: DocsHelpSection = {
  title: "Help",
  slug: "help",
  icon: "BookOpen",
  description: "Getting started with TellZM: the first setup, inviting people, and connecting AI assistants.",
  pages: [
    {
      title: "Getting started",
      slug: "help/getting-started",
      file: "content/docs/help/getting-started.md",
      summary: "Set up TellZM, move around in it, and manage your account.",
    },
    {
      title: "Inviting people",
      slug: "help/seats-and-invites",
      file: "content/docs/help/seats-and-invites.md",
      summary: "How invitations work, and how to send one again or withdraw it.",
    },
    {
      title: "Who can see a project",
      slug: "help/who-can-see-a-project",
      file: "content/docs/help/who-can-see-a-project.md",
      summary: "What the role setting View Projects opens, how to share one project, and what guests see.",
    },
    {
      title: "What a role allows",
      slug: "help/what-a-role-allows",
      file: "content/docs/help/what-a-role-allows.md",
      summary: "The rights of a role, what own, team and workspace mean, and what works in somebody's name.",
    },
    {
      title: "The history of a report",
      slug: "help/report-history",
      file: "content/docs/help/report-history.md",
      summary: "Save the figures of a report every day or week, see how they changed, and open a past day.",
    },
    {
      title: "Connecting an assistant",
      slug: "help/connecting-an-assistant",
      file: "content/docs/help/connecting-an-assistant.md",
      summary: "Connect Claude, ChatGPT, or another MCP client to your TellZM workspaces and manage access.",
    },
  ],
};
