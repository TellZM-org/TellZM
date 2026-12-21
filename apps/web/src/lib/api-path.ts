/**
 * Building API paths from values that may come from stored data (a block's
 * `content` or `props`, a record, a server response).
 *
 * Each interpolated value becomes exactly one path segment: `/`, `?`, `#`,
 * `\` and every other reserved character are percent-encoded, so a value can
 * never add segments, a query or a fragment to the route. A value that is
 * only dots (`.` or `..`) is left as it is by encoding; the API client
 * refuses any path with such a segment (`api-client.ts`), so it cannot move
 * the request either.
 */

/** One path segment, encoded. */
export function pathSegment(value: string | number | null | undefined): string {
  return encodeURIComponent(String(value));
}

/** A path whose every interpolated value is one encoded segment: apiPath`/pages/${pageId}/blocks/${blockId}`. */
export function apiPath(strings: TemplateStringsArray, ...values: Array<string | number | null | undefined>): string {
  let out = strings[0] ?? "";
  values.forEach((value, i) => {
    out += pathSegment(value) + (strings[i + 1] ?? "");
  });
  return out;
}
