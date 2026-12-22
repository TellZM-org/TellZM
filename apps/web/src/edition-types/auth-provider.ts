import type { JSX, ReactNode } from "react";

export type EditionAuthProviderPort = {
  AuthProvider: (props: { children: ReactNode }) => JSX.Element | Promise<JSX.Element>;
};
