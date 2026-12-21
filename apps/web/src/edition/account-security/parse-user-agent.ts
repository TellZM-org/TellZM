/** Plain words for a session's user agent — no extra dependency. */
export function describeUserAgent(userAgent: string | null): string {
  if (!userAgent?.trim()) return "Unknown browser";
  const ua = userAgent;

  let browser = "Browser";
  if (/SamsungBrowser\//i.test(ua)) browser = "Samsung Internet";
  else if (/EdgiOS\//i.test(ua)) browser = "Microsoft Edge";
  else if (/Edg\//i.test(ua)) browser = "Microsoft Edge";
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = "Opera";
  else if (/CriOS\//i.test(ua)) browser = "Chrome";
  else if (/FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = "Safari";

  let system = "unknown system";
  if (/iPhone|iPad|iPod/i.test(ua)) system = /iPad/i.test(ua) ? "iPadOS" : "iOS";
  else if (/Android/i.test(ua)) system = "Android";
  else if (/Windows NT/i.test(ua)) system = "Windows";
  else if (/Mac OS X/i.test(ua)) system = "macOS";
  else if (/Linux/i.test(ua)) system = "Linux";

  return `${browser} on ${system}`;
}
