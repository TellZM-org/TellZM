/**
 * Leave the app for `href` in this tab. One place so a test can watch a
 * navigation that jsdom cannot perform. Callers pass an address that passed
 * `safeLinkHref`, or one of their own constants.
 */
export function assignLocation(href: string): void {
  window.location.assign(href);
}

/** Reload the current page (the editor's "Reload" after its save stopped). */
export function reloadPage(): void {
  window.location.reload();
}
