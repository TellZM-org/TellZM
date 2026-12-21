/** Takes `#token=…` out of the address bar, so that it is not in the history or in a copied address. */
export function takeResetToken(): string | null {
  const { hash, pathname, search } = window.location;
  if (!hash) return null;
  window.history.replaceState(null, "", pathname + search);
  try {
    return decodeURIComponent(/^#token=(.+)$/.exec(hash)?.[1] ?? "") || null;
  } catch {
    return null; // a damaged address
  }
}
