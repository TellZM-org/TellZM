import type { EditionNavPort } from "../edition-types/nav";

export const adminNavAfterWorkspaces: EditionNavPort["adminNavAfterWorkspaces"] = [];
export const adminNavAfterMcp: EditionNavPort["adminNavAfterMcp"] = [];
export const adminNavBeforeSystemSettings: EditionNavPort["adminNavBeforeSystemSettings"] = [];
export const companySettingsNavAfterMembers: EditionNavPort["companySettingsNavAfterMembers"] = [
  { label: "Security", href: "security", icon: "ShieldCheck", adminsOnly: true },
];
export const workspaceSettingsNavTail: EditionNavPort["workspaceSettingsNavTail"] = [];
export const helpLinksAfterGettingStarted: EditionNavPort["helpLinksAfterGettingStarted"] = [
  {
    id: "help-inviting-people",
    title: "Inviting people",
    subtitle: "Invitations to a workspace or the company, resending, withdrawing, and lost passwords",
    href: "/docs/help/seats-and-invites",
    kind: "doc",
    keywords: ["help", "invites", "invitation", "members", "guests", "pending", "expired", "resend", "withdraw", "password"],
  },
];
export const helpLinksTail: EditionNavPort["helpLinksTail"] = [];
