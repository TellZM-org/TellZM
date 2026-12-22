/**
 * The `params` of a page as Next hands them over: a promise. It is already settled for React's `use()`, so a test that
 * renders the page does not have to wait for it.
 */
export function routeParams<T extends object>(value: T): Promise<T> {
  return Object.assign(Promise.resolve(value), { status: "fulfilled" as const, value });
}
