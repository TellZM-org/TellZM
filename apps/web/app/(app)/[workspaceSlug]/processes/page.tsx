import { redirect } from "next/navigation";
import { headers } from "next/headers";

/**
 * /processes → My Activities (the user-facing default).
 *
 * The Process Library (template management) lives at /processes/library.
 * Authors with the right capability still have a single click to it from
 * the My Activities header.
 */

export default function ProcessesIndexPage({ params }: { params: { workspaceSlug: string } }) {
  const companySlug = headers().get("x-company-slug") ?? "";
  const prefix = companySlug ? `/${companySlug}` : "";
  redirect(`${prefix}/${params.workspaceSlug}/processes/my-activities`);
}
