export function parseRedisUrl(url: string): { host: string; port: number; username?: string; password?: string } {
  const parsed = new URL(url);
  return { host: parsed.hostname, port: Number(parsed.port) || 6379, username: parsed.username || undefined, password: parsed.password || undefined };
}
