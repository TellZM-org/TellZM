import type { ReactNode } from "react";

export function AuthCard({
  title,
  children,
  dir,
  lang,
}: {
  title: string;
  children: ReactNode;
  dir: "ltr" | "rtl";
  lang: string;
}) {
  return (
    <div
      className="w-full max-w-md mx-auto rounded-lg border border-border bg-surface p-8 shadow-sm"
      dir={dir}
      lang={lang}
    >
      <h1 className="text-xl font-semibold text-text mb-6 text-center">{title}</h1>
      <div className="flex flex-col items-stretch">{children}</div>
    </div>
  );
}
