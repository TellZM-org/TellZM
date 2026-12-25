import type { ComponentType, MouseEvent } from "react";

export type SeatChargeDetails = {
  seatsAdded: number;
  unitAmount: number | null;
  /** What these seats add per billing period with the running discount; absent or null without one. */
  discountedAmount?: number | null;
  /** The discount starts with the next payment; the rest of this period costs the full price. */
  discountFromNextPayment?: boolean;
  currency: string;
  interval: string;
};

export type SeatNoticeProps = {
  companyId: string | undefined;
  addEmails?: string[];
  addUserIds?: string[];
  workspaceId?: string;
  onOverCapChange?: (overCap: boolean) => void;
};

export type SeatConfirmProps = {
  details: SeatChargeDetails | null;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** What the person is asked. Unset: about an invitation. */
  question?: string;
  confirmLabel?: string;
  pendingLabel?: string;
};

export type EditionShellPort = {
  /** Above the app chrome (demo banner). */
  ShellBannerOuter: ComponentType;
  /** Below TopBar, above main (billing status banner). */
  ShellBannerInner: ComponentType;
  SeatNotice: ComponentType<SeatNoticeProps>;
  SeatConfirm: ComponentType<SeatConfirmProps>;
  parseSeatChargeDetails: (details: unknown) => SeatChargeDetails | null;
  /** Tooltip when the invite button is disabled for seat cap (cloud only). */
  seatLimitInviteTitle: string | undefined;
  CreateCompanySubscribeOffer: ComponentType<{
    pending: boolean;
    name: string;
    slug: string;
    onSubscribe: (e: MouseEvent<HTMLButtonElement>) => void;
  }>;
  DeleteCompanySubscriptionNotice: ComponentType<{ billingSettingsHref: string }>;
};
