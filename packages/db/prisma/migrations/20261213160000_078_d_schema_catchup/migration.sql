-- Spec 078 T207/T232. The three columns that exist in schema.prisma and in no
-- migration (they reached UAT and production by `db push`), so an EMPTY database
-- built from the migration history lacked them.
--
-- The statements are the ADD COLUMN lines of `prisma migrate diff` (migrations ->
-- schema), with IF NOT EXISTS added so that running this where the columns
-- already exist changes nothing. The rest of that diff (constraint, default and
-- type differences; partial indexes Prisma cannot see) is deliberately left out:
-- it does not apply cleanly, and none of it is a missing column or table.

-- AlterTable
ALTER TABLE "Integration" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "documentSections" JSONB;

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phone" TEXT;
