-- 071 hardening: optional per-endpoint daily create quota (additive, nullable)
ALTER TABLE "DataTableApi" ADD COLUMN     "dailyWriteQuota" INTEGER;
