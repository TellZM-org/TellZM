import { redirect } from "next/navigation";

export default function McpAuditRedirect() {
  redirect("/admin/mcp/audit");
}
