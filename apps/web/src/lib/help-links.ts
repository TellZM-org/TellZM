import { helpLinksAfterGettingStarted, helpLinksTail } from "@edition/nav";

export type HelpLink = {
  id: string;
  title: string;
  subtitle: string;
  href: string;
  kind: "doc" | "contact";
  keywords: readonly string[];
};

export const HELP_LINKS: readonly HelpLink[] = [
  {
    id: "help-getting-started",
    title: "Getting started",
    subtitle: "Create a workspace, move around TellZM, and manage your account",
    href: "/docs/help/getting-started",
    kind: "doc",
    keywords: ["help", "guide", "onboarding", "workspace", "account", "export", "security", "profile"],
  },
  ...helpLinksAfterGettingStarted,
  {
    id: "help-connecting-an-assistant",
    title: "Connecting an assistant",
    subtitle: "Connect Claude, ChatGPT, or an MCP client and manage permissions",
    href: "/docs/help/connecting-an-assistant",
    kind: "doc",
    keywords: ["help", "assistant", "ai", "mcp", "claude", "chatgpt", "oauth", "revoke", "connect"],
  },
  ...helpLinksTail,
];
