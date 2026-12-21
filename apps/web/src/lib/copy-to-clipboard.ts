export type CopyToClipboardResult =
  | { ok: true; message: "Copied" }
  | { ok: false; message: string; select?: () => void };

/** Copy text for the user; on http (no clipboard API) select the field and explain Ctrl+C. */
export async function copyToClipboard(getText: () => string, select?: () => void): Promise<CopyToClipboardResult> {
  const text = getText();
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return { ok: true, message: "Copied" };
    }
  } catch {
    // fall through to manual copy
  }
  if (select) select();
  return { ok: false, message: "Press Ctrl+C (or ⌘C) to copy." };
}
