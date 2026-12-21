import { redirect } from "next/navigation";

export default function McpIndexPage() {
  redirect("/admin/mcp/stats");
}
