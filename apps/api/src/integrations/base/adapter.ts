export type ExternalRecord = {
  id: string;
  entity: string;
  fields: Record<string, unknown>;
  rawPayload: unknown;
};

export type FetchConfig = Record<string, unknown>;

export type Credentials = Record<string, unknown>;

export type NormalizedEvent = {
  type: string;
  externalId: string;
  fields: Record<string, unknown>;
} | null;

export interface IntegrationAdapter {
  readonly provider: string;
  getAuthUrl(callbackUrl: string): string | null;
  fetchRecords(
    config: FetchConfig,
    credentials: Credentials,
  ): Promise<ExternalRecord[]>;
  pushRecord(
    record: Record<string, unknown>,
    config: Record<string, unknown>,
    credentials: Credentials,
  ): Promise<ExternalRecord>;
  verifyWebhookSignature?(
    payload: Buffer,
    signature: string,
    secret: string,
  ): boolean;
  parseWebhookEvent?(payload: unknown): NormalizedEvent;
}

// ─── Adapter Registry ──────────────────────────────────────────

const registry = new Map<string, IntegrationAdapter>();

export function registerAdapter(adapter: IntegrationAdapter): void {
  registry.set(adapter.provider, adapter);
}

export function getAdapter(provider: string): IntegrationAdapter | undefined {
  return registry.get(provider);
}

export function listAdapters(): string[] {
  return Array.from(registry.keys());
}
