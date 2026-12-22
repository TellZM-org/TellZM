import type { JSX } from "react";
import type { CompanyMemberDTO } from "@axon/shared-types";

export type InviteLinkShownOnceProps = {
  inviteUrl: string;
  onDismiss: () => void;
};

export type CompanyMemberSignInActionsProps = {
  companyId: string;
  member: CompanyMemberDTO;
  actorRole: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
};

export type EditionCompanyAuthPort = {
  InviteLinkShownOnce: (props: InviteLinkShownOnceProps) => JSX.Element | null;
  CompanyMemberSignInActions: (props: CompanyMemberSignInActionsProps) => JSX.Element | null;
  CompanySecuritySettingsPage: () => JSX.Element | null;
};
