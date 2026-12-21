// Google Sheets Connector — shared types (feature 030)

export type GoogleSheetsCredentials = {
  /** `enc:` prefix + base64(iv || authTag || ciphertext) — AES-256-GCM with ENCRYPTION_KEY */
  refreshToken: string;
  accessToken?: string;
  /** Plain-text for expiry checks without decrypt */
  accessTokenExpiresAt: string;
  /** Plain-text for the Integrations UI */
  googleAccountEmail: string;
  grantedScopes: string[];
};

export type GoogleSheetsIntegrationConfig = {
  authStatus: "ok" | "auth_error" | "orphan";
  lastSyncAt?: string;
  refreshFailureCount: number;
};

export type PullMappingConfig = {
  kind: "pull";
  spreadsheetId: string;
  sheetId: number;
  sheetTitleSnapshot: string;
  targetBaseTableId: string;
  keyColumnIndex: number;
  onMissing: "keep" | "soft_delete";
  intervalMinutes: number;
  columnMap: Array<{
    columnIndex: number;
    baseFieldId: string;
    lastHeader: string;
  }>;
  lastHeadersSnapshot?: string[];
  maxRows: number;
};

export type PushMappingConfig = {
  kind: "push";
  sourceBaseTableId: string;
  spreadsheetId: string;
  sheetId: number;
  sheetTitleSnapshot: string;
  fieldMap: Array<{
    baseFieldId: string;
    columnIndex: number;
    headerSnapshot: string;
  }>;
  axonIdColumnIndex: number;
  intervalMinutes: number;
};

export type GoogleSheetsMappingConfig = PullMappingConfig | PushMappingConfig;

export type SyncRunStatus =
  | "ok"
  | "partial"
  | "error"
  | "rate_limited"
  | "transient_error"
  | "auth_error";

export type SyncRunDetails = {
  status: SyncRunStatus;
  direction: "pull" | "push";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  rowsRead: number;
  rowsUpserted: number;
  rowsUnchanged: number;
  rowsSoftDeleted?: number;
  rowsSkipped: number;
  rowsRemovedFromSheet?: number;
  skipSamples?: Array<{
    rowIndex: number;
    key?: string;
    reason: "empty_key" | "duplicate_key" | "type_mismatch" | "validation_error";
  }>;
  schemaChanges?: Array<
    | { type: "field_added"; baseFieldId: string; columnIndex: number; inferredType: string }
    | { type: "field_renamed"; baseFieldId: string; fromName: string; toName: string }
    | { type: "field_marked_stale"; baseFieldId: string; columnIndex: number }
  >;
  errorMessage?: string;
  googleErrorCode?: string;
};

export type GoogleSheetsIntegration = {
  id: string;
  workspaceId: string;
  createdById: string;
  googleAccountEmail: string;
  grantedScopes: string[];
  authStatus: "ok" | "auth_error" | "orphan";
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
  mappingCount: number;
};

export type GoogleSheetsMapping = {
  id: string;
  integrationId: string;
  direction: "pull" | "push";
  status: "active" | "paused" | "auth_error" | "orphan";
  config: GoogleSheetsMappingConfig;
  lastSyncAt: string | null;
  lastSyncStatus: SyncRunStatus | null;
  lastSyncRowsIn: number | null;
  lastSyncRowsOut: number | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
};

export type SpreadsheetSummary = {
  id: string;
  name: string;
  modifiedTime: string;
  webViewLink: string;
};

export type TabSummary = {
  sheetId: number;
  title: string;
  rowCount: number;
  columnCount: number;
};

export type InferredFieldType =
  | "text"
  | "long_text"
  | "number"
  | "date"
  | "datetime"
  | "checkbox";

export type PullPreview = {
  headers: string[];
  sampleRows: string[][];
  inferredTypes: Array<{
    columnIndex: number;
    header: string;
    inferredType: InferredFieldType;
  }>;
  totalRowCount: number;
};

export type GoogleSheetsSocketEvent =
  | {
      type: "integration:updated";
      workspaceId: string;
      integration: GoogleSheetsIntegration;
    }
  | {
      type: "integration:mapping_updated";
      workspaceId: string;
      mapping: GoogleSheetsMapping;
    }
  | {
      type: "integration:mapping_deleted";
      workspaceId: string;
      mappingId: string;
      integrationId: string;
    }
  | {
      type: "integration:synced";
      workspaceId: string;
      mappingId: string;
      run: {
        id: string;
        direction: "pull" | "push";
        startedAt: string;
        finishedAt: string;
        status: SyncRunStatus;
        rowsIn: number;
        rowsOut: number;
      };
    }
  | {
      type: "integration:sync_failed";
      workspaceId: string;
      mappingId: string;
      errorCode: string;
      errorMessage: string;
      googleErrorCode?: string;
    };
