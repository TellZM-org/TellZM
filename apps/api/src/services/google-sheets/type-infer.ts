/**
 * Infer a BaseField type from a column's sample values.
 * Pure function. Samples up to 100 non-empty values.
 *
 * Rules (in order):
 *  - Empty sample → text
 *  - Every value matches true/false/yes/no/0/1 → checkbox
 *  - Every value parses as a finite number → number
 *  - Every value parses as a valid ISO date → date (or datetime if time present)
 *  - Any value > 500 chars → long_text
 *  - Otherwise → text
 */
import type { InferredFieldType } from "@axon/shared-types";

const BOOL_TRUE = new Set(["true", "yes", "1"]);
const BOOL_FALSE = new Set(["false", "no", "0"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?/;
const US_DATE = /^\d{1,2}\/\d{1,2}\/\d{2,4}$/;

export function inferColumnType(values: string[]): InferredFieldType {
  const sample = values
    .slice(0, 100)
    .map((v) => (v ?? "").toString().trim())
    .filter((v) => v.length > 0);

  if (sample.length === 0) return "text";

  // checkbox
  const allBool = sample.every(
    (v) => BOOL_TRUE.has(v.toLowerCase()) || BOOL_FALSE.has(v.toLowerCase()),
  );
  if (allBool) return "checkbox";

  // number
  const allNumber = sample.every((v) => {
    const n = Number(v);
    return Number.isFinite(n);
  });
  if (allNumber) return "number";

  // datetime
  const allDatetime = sample.every((v) => ISO_DATETIME.test(v));
  if (allDatetime) return "datetime";

  // date
  const allDate = sample.every((v) => {
    if (ISO_DATE.test(v)) return true;
    if (US_DATE.test(v)) return true;
    const parsed = Date.parse(v);
    return !Number.isNaN(parsed);
  });
  if (allDate) return "date";

  // long_text if any value is oversized
  if (sample.some((v) => v.length > 500)) return "long_text";

  return "text";
}
