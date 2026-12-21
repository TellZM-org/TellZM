import type { ReactNode } from "react";

export type EditionAuthProviderPort = {
  AuthProvider: (props: { children: ReactNode }) => JSX.Element;
};
