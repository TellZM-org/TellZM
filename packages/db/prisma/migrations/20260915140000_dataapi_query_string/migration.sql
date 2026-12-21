-- Filters-in-dashboard: capture the raw request query string on served reads
-- so the insights view can break requests down by filter/projection.
ALTER TABLE "DataTableApiAccessLog" ADD COLUMN "queryString" TEXT;
