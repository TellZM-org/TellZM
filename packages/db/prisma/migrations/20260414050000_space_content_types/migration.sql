CREATE TABLE "SpaceContentType" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "icon" TEXT,
    "color" TEXT,
    "fieldIds" JSONB NOT NULL DEFAULT '[]',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "SpaceContentType_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SpaceContentType_spaceId_name_key" ON "SpaceContentType"("spaceId", "name");
CREATE INDEX "SpaceContentType_spaceId_idx" ON "SpaceContentType"("spaceId");
ALTER TABLE "SpaceContentType" ADD CONSTRAINT "SpaceContentType_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;
