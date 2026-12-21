-- Data Table API: per-endpoint IP allowlist + access-log user-agent (insights)
ALTER TABLE "DataTableApi" ADD COLUMN "allowlistIps" JSONB;
ALTER TABLE "DataTableApiAccessLog" ADD COLUMN "userAgent" TEXT;
