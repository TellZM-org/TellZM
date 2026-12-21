-- DropForeignKey
ALTER TABLE "PageVersion" DROP CONSTRAINT IF EXISTS "PageVersion_authorId_fkey";

-- DropForeignKey
ALTER TABLE "PageVersion" DROP CONSTRAINT IF EXISTS "PageVersion_pageId_fkey";

-- DropTable
DROP TABLE IF EXISTS "PageVersion";
