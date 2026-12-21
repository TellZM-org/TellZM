-- Data Table API read-response caching config.
ALTER TABLE "DataTableApi" ADD COLUMN "cacheTtlSeconds" INTEGER NOT NULL DEFAULT 600;
ALTER TABLE "DataTableApi" ADD COLUMN "cachePurgedAt" TIMESTAMP(3);
