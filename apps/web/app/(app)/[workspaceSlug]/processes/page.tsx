import { redirect } from "next/navigation";
import { headers } from "next/headers";

/**
 * /processes → My Activities (the user-facing default).
 *
 * The Process Library (template management) lives at /processes/library.
 * Authors with the right capability still have a single click to it from
 * the My Activities header.
 */

export default async function ProcessesIndexPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = await props.params;
  const companySlug = (await headers()).get("x-company-slug") ?? "";
  const prefix = companySlug ? `/${companySlug}` : "";
  redirect(`${prefix}/${params.workspaceSlug}/processes/my-activities`);
}
