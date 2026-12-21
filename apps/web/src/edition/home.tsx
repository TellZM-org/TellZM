import type { Metadata } from "next";
import { CommunityHome } from "./home/CommunityHome";

export const metadata: Metadata = { alternates: { canonical: "/" } };

export default function Home() {
  return <CommunityHome />;
}
