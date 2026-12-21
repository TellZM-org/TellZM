import type { ZodTypeAny, ZodError, output } from "zod";
import { error } from "./response.js";

export function validate<S extends ZodTypeAny>(schema: S, data: unknown): output<S> {
  const result = schema.safeParse(data);
  if (result.success) {
    return result.data as output<S>;
  }
  const details = formatZodError(result.error);
  throw Object.assign(new Error("Validation failed"), {
    statusCode: 400,
    response: error("VALIDATION_ERROR", "Invalid input", details),
  });
}

function formatZodError(err: ZodError): Record<string, string[]> {
  const formatted: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const path = issue.path.join(".") || "_root";
    if (!formatted[path]) {
      formatted[path] = [];
    }
    formatted[path].push(issue.message);
  }
  return formatted;
}
