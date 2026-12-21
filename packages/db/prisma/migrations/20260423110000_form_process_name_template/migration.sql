-- Add nameTemplate to FormProcessTemplate. Nullable: existing templates keep
-- the auto-generated master record name until an author opts in.
ALTER TABLE "FormProcessTemplate" ADD COLUMN "nameTemplate" TEXT;
