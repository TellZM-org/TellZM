import { buildSecurityTxt, securityTxtEnabled } from "@edition/site";

/**
 * Dynamic so the computed `Expires` timestamp is never frozen at build time.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  if (!securityTxtEnabled) {
    return new Response("Not Found", { status: 404 });
  }
  const body = buildSecurityTxt();
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
