"use client";

import { redirect, useParams } from "next/navigation";

export default function AllWorkIndexPage() {
  const params = useParams<{ workspaceSlug: string }>();
  redirect(`/${params!.workspaceSlug}/all/list`);
}
