export type Range = "24h" | "7d" | "30d";

export type StatsOverviewResponse = {
  range: { label: Range; start: string; end: string };
  appliedFilters: {
    workspaceId: string | null;
    vendor: string | null;
    userId: string | null;
  };
  counters: {
    activeConnections: number;
    totalCalls: number;
    errorCalls: number;
    errorRatePct: number;
    p95LatencyMs: number;
    rateLimitedCalls: number;
    newConnections: number;
  };
  trends: {
    totalCalls: { current: number; previous: number; deltaPct: number };
    errorCalls: { current: number; previous: number; deltaPct: number };
    p95LatencyMs: { current: number; previous: number; deltaPct: number };
  };
  topVendors: Array<{ vendor: string; count: number }>;
  topTools: Array<{ toolName: string; count: number }>;
  topUsers: Array<{
    userId: string;
    name: string | null;
    email: string | null;
    count: number;
  }>;
  topWorkspaces: Array<{
    workspaceId: string;
    name: string | null;
    slug: string | null;
    count: number;
  }>;
  latencyByTool: Array<{
    toolName: string;
    count: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
  }>;
  errorBreakdown: Array<{
    errorCode: string;
    count: number;
    pctOfErrors: number;
    lastSeenAt: string;
    sampleToolName: string;
  }>;
};

export type TimeseriesBucket = {
  bucket: string;
  ok: number;
  error: number;
  rate_limited: number;
  forbidden: number;
  insufficient_scope: number;
  total: number;
};

export type TimeseriesResponse = {
  range: { label: Range; start: string; end: string };
  appliedFilters: {
    workspaceId: string | null;
    vendor: string | null;
    userId: string | null;
  };
  bucketUnit: "hour" | "6hour" | "day";
  buckets: TimeseriesBucket[];
};
