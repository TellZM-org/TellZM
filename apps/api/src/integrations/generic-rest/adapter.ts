import type {
  IntegrationAdapter,
  ExternalRecord,
  FetchConfig,
  Credentials,
  NormalizedEvent,
} from "../base/adapter.js";
import { registerAdapter } from "../base/adapter.js";
import { safeRequest } from "../../lib/safe-fetch.js";

// Spec 078 T218 — a page of records is at most 10 MB; a bigger response is
// refused (TOO_LARGE) rather than buffered.
const MAX_PAGE_BYTES = 10 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

type RestConfig = FetchConfig & {
  baseUrl?: string;
  endpoint?: string;
  method?: string;
  headers?: Record<string, string>;
  authType?: "bearer" | "api_key" | "basic";
  authHeader?: string;
  paginationField?: string;
  paginationLimit?: number;
  dataPath?: string;
  idField?: string;
  entityName?: string;
};

function getNestedValue(obj: unknown, path: string): unknown {
  const parts = path.split(".");
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function buildAuthHeaders(
  config: RestConfig,
  credentials: Credentials,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = credentials["accessToken"] as string | undefined;
  const apiKey = credentials["apiKey"] as string | undefined;
  const username = credentials["username"] as string | undefined;
  const password = credentials["password"] as string | undefined;

  switch (config.authType) {
    case "bearer":
      if (token) headers["Authorization"] = `Bearer ${token}`;
      break;
    case "api_key": {
      const headerName = config.authHeader ?? "X-API-Key";
      if (apiKey) headers[headerName] = apiKey;
      break;
    }
    case "basic":
      if (username && password) {
        const encoded = Buffer.from(`${username}:${password}`).toString("base64");
        headers["Authorization"] = `Basic ${encoded}`;
      }
      break;
  }

  return headers;
}

const genericRestAdapter: IntegrationAdapter = {
  provider: "GENERIC_REST",

  getAuthUrl(): string | null {
    return null;
  },

  async fetchRecords(
    config: FetchConfig,
    credentials: Credentials,
  ): Promise<ExternalRecord[]> {
    const restConfig = config as RestConfig;
    const baseUrl = restConfig.baseUrl ?? "";
    const endpoint = restConfig.endpoint ?? "";
    const url = `${baseUrl}${endpoint}`;
    const dataPath = restConfig.dataPath ?? "";
    const idField = restConfig.idField ?? "id";
    const entityName = restConfig.entityName ?? "record";
    const paginationLimit = restConfig.paginationLimit ?? 100;
    const maxRecords = 1000;

    const authHeaders = buildAuthHeaders(restConfig, credentials);
    const customHeaders = restConfig.headers ?? {};

    const allRecords: ExternalRecord[] = [];
    let page = 1;
    let hasMore = true;

    while (hasMore && allRecords.length < maxRecords) {
      const separator = url.includes("?") ? "&" : "?";
      const paginatedUrl = restConfig.paginationField
        ? `${url}${separator}${restConfig.paginationField}=${page}&limit=${paginationLimit}`
        : url;

      const response = await safeRequest(paginatedUrl, {
        method: restConfig.method === "POST" || restConfig.method === "PUT" || restConfig.method === "PATCH" || restConfig.method === "DELETE" ? restConfig.method : "GET",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders,
          ...customHeaders,
        },
        maxBytes: MAX_PAGE_BYTES,
        timeoutMs: REQUEST_TIMEOUT_MS,
      });

      if (!response.ok) {
        throw new Error(`REST API request failed: ${response.message}`);
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`REST API request failed: ${response.status}`);
      }

      const body = JSON.parse(response.bytes.toString("utf8")) as unknown;
      const rawItems = dataPath ? getNestedValue(body, dataPath) : body;

      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        hasMore = false;
        break;
      }

      for (const item of rawItems as Record<string, unknown>[]) {
        const id = String(item[idField] ?? `${entityName}-${allRecords.length}`);
        allRecords.push({
          id,
          entity: entityName,
          fields: item,
          rawPayload: item,
        });
      }

      if ((rawItems as unknown[]).length < paginationLimit) {
        hasMore = false;
      }

      page++;
    }

    return allRecords;
  },

  async pushRecord(
    record: Record<string, unknown>,
    config: Record<string, unknown>,
    credentials: Credentials,
  ): Promise<ExternalRecord> {
    const restConfig = config as RestConfig;
    const baseUrl = restConfig.baseUrl ?? "";
    const endpoint = restConfig.endpoint ?? "";
    const url = `${baseUrl}${endpoint}`;

    const authHeaders = buildAuthHeaders(restConfig, credentials);
    const customHeaders = restConfig.headers ?? {};

    const response = await safeRequest(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
        ...customHeaders,
      },
      body: JSON.stringify(record),
      maxBytes: MAX_PAGE_BYTES,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });

    if (!response.ok) {
      throw new Error(`REST API push failed: ${response.message}`);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`REST API push failed: ${response.status}`);
    }

    const body = JSON.parse(response.bytes.toString("utf8")) as Record<string, unknown>;
    const idField = restConfig.idField ?? "id";
    const entityName = restConfig.entityName ?? "record";

    return {
      id: String(body[idField] ?? "unknown"),
      entity: entityName,
      fields: body,
      rawPayload: body,
    };
  },

  parseWebhookEvent(payload: unknown): NormalizedEvent {
    if (typeof payload !== "object" || payload === null) return null;
    const obj = payload as Record<string, unknown>;
    return {
      type: String(obj["event"] ?? "generic.event"),
      externalId: String(obj["id"] ?? ""),
      fields: obj,
    };
  },
};

registerAdapter(genericRestAdapter);

export { genericRestAdapter };
