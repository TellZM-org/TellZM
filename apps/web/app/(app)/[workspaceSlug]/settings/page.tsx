import { redirect } from "next/navigation";
import { headers } from "next/headers";

export default function SettingsPage({ params }: { params: { workspaceSlug: string } }) {
  // Read the company prefix that the middleware stripped (if any) so the
  // redirect preserves the company-prefixed URL shape.
  const companySlug = headers().get("x-company-slug") ?? "";
  const prefix = companySlug ? `/${companySlug}` : "";
  redirect(`${prefix}/${params.workspaceSlug}/settings/general`);
}
