-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "boardDefaults" JSONB;

-- CreateTable
CREATE TABLE "UserViewPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "viewId" TEXT NOT NULL,
    "columns" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserViewPreference_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserViewPreference_userId_viewId_key" ON "UserViewPreference"("userId", "viewId");

-- AddForeignKey
ALTER TABLE "UserViewPreference" ADD CONSTRAINT "UserViewPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserViewPreference" ADD CONSTRAINT "UserViewPreference_viewId_fkey" FOREIGN KEY ("viewId") REFERENCES "ProjectView"("id") ON DELETE CASCADE ON UPDATE CASCADE;
