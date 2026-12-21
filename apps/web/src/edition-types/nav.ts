import type { HelpLink } from "../lib/help-links";

/** Lucide icon names used by settings/admin sidebars — resolved in core layouts. */
export type EditionNavIconName =
  | "SlidersHorizontal"
  | "Gift"
  | "History"
  | "CreditCard"
  | "FileText"
  | "KeyRound"
  | "Building2"
  | "ShieldCheck";

export type EditionNavItemSpec = {
  label: string;
  /** Absolute path for admin; settings segment (e.g. `billing`) for company/workspace. */
  href: string;
  icon: EditionNavIconName;
  /** Company settings: shown to the company's owners and administrators only. */
  adminsOnly?: true;
};

export type EditionNavPort = {
  adminNavAfterWorkspaces: readonly EditionNavItemSpec[];
  adminNavAfterMcp: readonly EditionNavItemSpec[];
  adminNavBeforeSystemSettings: readonly EditionNavItemSpec[];
  companySettingsNavAfterMembers: readonly EditionNavItemSpec[];
  workspaceSettingsNavTail: readonly EditionNavItemSpec[];
  helpLinksAfterGettingStarted: readonly HelpLink[];
  helpLinksTail: readonly HelpLink[];
};
