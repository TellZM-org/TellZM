import type { FormFieldDef } from "./page-templates.js";

export type AnswerTextOptions = {
  /** Map table-group sub-field keys to human column labels. */
  columnLabels?: Record<string, string>;
};

/** A file uploaded in a form, as the entry holds it. */
export type AnswerFile = {
  fileId?: string;
  fileName: string;
  mimeType?: string;
  size?: number;
  storageUrl?: string;
  dataUrl?: string;
};

export function isAnswerFile(value: unknown): value is AnswerFile {
  return value !== null && typeof value === "object" && "fileName" in value && typeof value.fileName === "string";
}

/** An answer as plain text, for the list of entries and its CSV file: a file by its name, a row of a table field in full. */
export function answerText(answer: unknown, opts?: AnswerTextOptions): string {
  if (answer === null || answer === undefined) return "";
  if (typeof answer === "boolean") return answer ? "Yes" : "No";
  if (typeof answer !== "object") return String(answer);
  if (isAnswerFile(answer)) return answer.fileName;
  if (Array.isArray(answer)) {
    const rows = answer.some((item) => item !== null && typeof item === "object" && !isAnswerFile(item));
    return answer
      .map((item) => answerText(item, opts))
      .filter(Boolean)
      .join(rows ? "; " : ", ");
  }
  const labels = opts?.columnLabels;
  return Object.entries(answer as Record<string, unknown>)
    .map(([key, value]) => {
      const text = answerText(value, opts);
      if (!text) return null;
      const label = labels?.[key] ?? key;
      return `${label}: ${text}`;
    })
    .filter((line): line is string => !!line)
    .join(", ");
}

export function tableGroupColumnLabels(field: FormFieldDef): Record<string, string> | undefined {
  if (field.type !== "table_group" || !field.tableGroupConfig?.subFields?.length) return undefined;
  const out: Record<string, string> = {};
  for (const sf of field.tableGroupConfig.subFields) {
    out[sf.key] = sf.label;
  }
  return out;
}

export function answerTextForField(field: FormFieldDef, answer: unknown): string {
  const columnLabels = tableGroupColumnLabels(field);
  if (columnLabels) {
    return answerText(answer, { columnLabels });
  }
  return answerText(answer);
}
