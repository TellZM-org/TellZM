import { redirect } from "next/navigation";

export default function CompanyIndexPage({
  params,
}: {
  params: { companySlug: string };
}) {
  redirect(`/companies/${params.companySlug}/settings/general`);
}
