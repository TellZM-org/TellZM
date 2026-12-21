export function groupBase32(secret: string): string {
  const compact = secret.replace(/\s+/g, "");
  return compact.replace(/(.{4})/g, "$1 ").trim();
}
