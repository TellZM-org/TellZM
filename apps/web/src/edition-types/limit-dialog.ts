import type { ComponentType } from "react";

/** In the common providers, so also on the home page: kept apart from the shell to stay small. */
export type EditionLimitDialogPort = {
  LimitDialog: ComponentType;
};
