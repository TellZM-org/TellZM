import { redirect } from "next/navigation";

export default async function CompanyIndexPage(props: { params: Promise<{ companySlug: string }> }) {
  const params = await props.params;
  redirect(`/companies/${params.companySlug}/settings/general`);
}
