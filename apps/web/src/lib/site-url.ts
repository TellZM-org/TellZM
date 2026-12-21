import { getRuntimeConfig } from "./runtime-config";

function originOf(address: string | null | undefined): string | null {
  try {
    const { protocol, origin } = new URL(address ?? "");
    return protocol === "http:" || protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
}

/**
 * The site's own origin for metadata, robots, sitemap and security.txt. Never
 * throws: these also run during a build, where no address may be known yet.
 */
export function getSiteOrigin(raw: string | null = getRuntimeConfig().publicUrl): string {
  return originOf(raw) ?? originOf(getRuntimeConfig().publicUrl) ?? "http://localhost:3000";
}
