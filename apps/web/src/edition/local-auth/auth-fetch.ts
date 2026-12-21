import { API_URL } from "../../lib/api-client";

export type AuthApiErrorBody = {
  code: string;
  message: string;
  details?: unknown;
};

type ApiEnvelope<T> =
  | { success: true; data: T }
  | { success: false; error: AuthApiErrorBody };

export class AuthApiError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function retryAfterSeconds(response: Response): number | null {
  const seconds = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
  return seconds >= 0 ? seconds : null;
}

async function read<T>(response: Response): Promise<T> {
  const json = (await response.json()) as ApiEnvelope<T>;
  if (!response.ok || !json.success) {
    const err = json.success ? { code: "UNKNOWN", message: "Request failed" } : json.error;
    throw new AuthApiError(err.code, err.message, response.status, err.details);
  }
  return json.data;
}

/** For the routes that use the session cookie. Throws AuthApiError with the code of a refusal. */
export async function authPost<T>(path: string, body?: unknown): Promise<T> {
  return read<T>(
    await fetch(`${API_URL}${path}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }),
  );
}

/** Before anybody has an account. */
export async function isSetupRequired(): Promise<boolean> {
  return (await read<{ required: boolean }>(await fetch(`${API_URL}/setup/status`, { cache: "no-store" }))).required;
}
