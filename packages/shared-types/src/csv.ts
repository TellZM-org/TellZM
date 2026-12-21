/** Only digits and signs, such as -12.5 or +966 50 123 4567: a spreadsheet can do nothing with it. */
const NUMBER_LIKE = /^[+-][\d\s.,()-]*%?$/;

/**
 * The text of one cell for a CSV file. Spreadsheet programs run a cell that starts with one of these signs as a
 * formula, and the text can come from a stranger who filled in a public form: an apostrophe in front makes it text.
 */
export function csvText(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/.test(text) && !NUMBER_LIKE.test(text) ? `'${text}` : text;
}

/** The same, with quotes where the file needs them. */
export function csvCell(value: unknown): string {
  const text = csvText(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
