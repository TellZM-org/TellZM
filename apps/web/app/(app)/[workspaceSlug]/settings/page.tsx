import { redirect } from "next/navigation";
import { headers } from "next/headers";

export default async function SettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = await props.params;
  // Read the company prefix that the middleware stripped (if any) so the
  // redirect preserves the company-prefixed URL shape.
  const companySlug = (await headers()).get("x-company-slug") ?? "";
  const prefix = companySlug ? `/${companySlug}` : "";
  redirect(`${prefix}/${params.workspaceSlug}/settings/general`);
}
