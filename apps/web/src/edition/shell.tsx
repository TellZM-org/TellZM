"use client";

import type { EditionShellPort } from "../edition-types/shell";

function Nothing() {
  return null;
}

export const ShellBannerOuter: EditionShellPort["ShellBannerOuter"] = Nothing;
export const ShellBannerInner: EditionShellPort["ShellBannerInner"] = Nothing;
export const SeatNotice: EditionShellPort["SeatNotice"] = Nothing;
export const SeatConfirm: EditionShellPort["SeatConfirm"] = Nothing;
export const CreateCompanySubscribeOffer: EditionShellPort["CreateCompanySubscribeOffer"] = Nothing;
export const DeleteCompanySubscriptionNotice: EditionShellPort["DeleteCompanySubscriptionNotice"] = Nothing;

/** The community API never asks to confirm a charge, so there are no details to read. */
export const parseSeatChargeDetails: EditionShellPort["parseSeatChargeDetails"] = () => null;

export const seatLimitInviteTitle: EditionShellPort["seatLimitInviteTitle"] = undefined;
