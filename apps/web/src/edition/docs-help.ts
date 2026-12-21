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
      title: "Connecting an assistant",
      slug: "help/connecting-an-assistant",
      file: "content/docs/help/connecting-an-assistant.md",
      summary: "Connect Claude, ChatGPT, or another MCP client to your TellZM workspaces and manage access.",
    },
  ],
};
