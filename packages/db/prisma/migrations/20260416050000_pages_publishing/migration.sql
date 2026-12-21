-- CreateTable: PublishedPage
CREATE TABLE "PublishedPage" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'live',
    "snapshotBlocks" JSONB,
    "snapshotAt" TIMESTAMP(3),
    "password" TEXT,
    "expiresAt" TIMESTAMP(3),
    "seoTitle" TEXT,
    "seoDescription" TEXT,
    "socialImageUrl" TEXT,
    "denyIndexing" BOOLEAN NOT NULL DEFAULT false,
    "watermark" TEXT,
    "customDomainId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "publishedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublishedPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PublicDomain
CREATE TABLE "PublicDomain" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "verificationToken" TEXT NOT NULL,
    "tlsCertExpiry" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicDomain_pkey" PRIMARY KEY ("id")
);

-- CreateTable: GuestPortal
CREATE TABLE "GuestPortal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "primaryColor" TEXT,
    "footerText" TEXT,
    "rootPageId" TEXT NOT NULL,
    "canComment" BOOLEAN NOT NULL DEFAULT false,
    "canDownload" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuestPortal_pkey" PRIMARY KEY ("id")
);

-- CreateTable: GuestAccount
CREATE TABLE "GuestAccount" (
    "id" TEXT NOT NULL,
    "portalId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "passwordHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "invitedById" TEXT NOT NULL,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuestAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable: GuestPageAccess
CREATE TABLE "GuestPageAccess" (
    "id" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'view',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuestPageAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Wiki
CREATE TABLE "Wiki" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "homePageId" TEXT NOT NULL,
    "reviewCadenceDays" INTEGER,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wiki_pkey" PRIMARY KEY ("id")
);

-- CreateTable: WikiPage
CREATE TABLE "WikiPage" (
    "id" TEXT NOT NULL,
    "wikiId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "expertOwnerId" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "lastReviewedAt" TIMESTAMP(3),
    "reviewCadenceOverride" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WikiPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageView
CREATE TABLE "PageView" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "viewerId" TEXT,
    "viewerHash" TEXT,
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "referrer" TEXT,
    "searchQuery" TEXT,
    "userAgent" TEXT,
    "duration" INTEGER,
    "scrollDepth" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageView_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PagePin
CREATE TABLE "PagePin" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PagePin_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageExportJob
CREATE TABLE "PageExportJob" (
    "id" TEXT NOT NULL,
    "pageId" TEXT,
    "wikiId" TEXT,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "resultUrl" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "PageExportJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: PublishedPage
CREATE UNIQUE INDEX "PublishedPage_pageId_key" ON "PublishedPage"("pageId");
CREATE UNIQUE INDEX "PublishedPage_workspaceId_slug_key" ON "PublishedPage"("workspaceId", "slug");
CREATE INDEX "PublishedPage_customDomainId_idx" ON "PublishedPage"("customDomainId");
CREATE INDEX "PublishedPage_expiresAt_idx" ON "PublishedPage"("expiresAt");

-- CreateIndex: PublicDomain
CREATE UNIQUE INDEX "PublicDomain_domain_key" ON "PublicDomain"("domain");
CREATE INDEX "PublicDomain_workspaceId_idx" ON "PublicDomain"("workspaceId");

-- CreateIndex: GuestPortal
CREATE INDEX "GuestPortal_workspaceId_idx" ON "GuestPortal"("workspaceId");
CREATE INDEX "GuestPortal_rootPageId_idx" ON "GuestPortal"("rootPageId");

-- CreateIndex: GuestAccount
CREATE UNIQUE INDEX "GuestAccount_portalId_email_key" ON "GuestAccount"("portalId", "email");
CREATE INDEX "GuestAccount_email_idx" ON "GuestAccount"("email");

-- CreateIndex: GuestPageAccess
CREATE UNIQUE INDEX "GuestPageAccess_guestId_pageId_key" ON "GuestPageAccess"("guestId", "pageId");

-- CreateIndex: Wiki
CREATE UNIQUE INDEX "Wiki_homePageId_key" ON "Wiki"("homePageId");
CREATE INDEX "Wiki_workspaceId_idx" ON "Wiki"("workspaceId");

-- CreateIndex: WikiPage
CREATE UNIQUE INDEX "WikiPage_wikiId_pageId_key" ON "WikiPage"("wikiId", "pageId");
CREATE INDEX "WikiPage_wikiId_sortOrder_idx" ON "WikiPage"("wikiId", "sortOrder");
CREATE INDEX "WikiPage_expertOwnerId_idx" ON "WikiPage"("expertOwnerId");

-- CreateIndex: PageView
CREATE INDEX "PageView_pageId_createdAt_idx" ON "PageView"("pageId", "createdAt");
CREATE INDEX "PageView_workspaceId_createdAt_idx" ON "PageView"("workspaceId", "createdAt");

-- CreateIndex: PagePin
CREATE UNIQUE INDEX "PagePin_userId_pageId_key" ON "PagePin"("userId", "pageId");
CREATE INDEX "PagePin_userId_idx" ON "PagePin"("userId");

-- CreateIndex: PageExportJob
CREATE INDEX "PageExportJob_userId_createdAt_idx" ON "PageExportJob"("userId", "createdAt");
CREATE INDEX "PageExportJob_workspaceId_status_idx" ON "PageExportJob"("workspaceId", "status");

-- AddForeignKey: PublishedPage
ALTER TABLE "PublishedPage" ADD CONSTRAINT "PublishedPage_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PublishedPage" ADD CONSTRAINT "PublishedPage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PublishedPage" ADD CONSTRAINT "PublishedPage_customDomainId_fkey" FOREIGN KEY ("customDomainId") REFERENCES "PublicDomain"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PublishedPage" ADD CONSTRAINT "PublishedPage_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: PublicDomain
ALTER TABLE "PublicDomain" ADD CONSTRAINT "PublicDomain_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: GuestPortal
ALTER TABLE "GuestPortal" ADD CONSTRAINT "GuestPortal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuestPortal" ADD CONSTRAINT "GuestPortal_rootPageId_fkey" FOREIGN KEY ("rootPageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuestPortal" ADD CONSTRAINT "GuestPortal_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: GuestAccount
ALTER TABLE "GuestAccount" ADD CONSTRAINT "GuestAccount_portalId_fkey" FOREIGN KEY ("portalId") REFERENCES "GuestPortal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuestAccount" ADD CONSTRAINT "GuestAccount_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: GuestPageAccess
ALTER TABLE "GuestPageAccess" ADD CONSTRAINT "GuestPageAccess_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "GuestAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuestPageAccess" ADD CONSTRAINT "GuestPageAccess_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: Wiki
ALTER TABLE "Wiki" ADD CONSTRAINT "Wiki_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Wiki" ADD CONSTRAINT "Wiki_homePageId_fkey" FOREIGN KEY ("homePageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Wiki" ADD CONSTRAINT "Wiki_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: WikiPage
ALTER TABLE "WikiPage" ADD CONSTRAINT "WikiPage_wikiId_fkey" FOREIGN KEY ("wikiId") REFERENCES "Wiki"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WikiPage" ADD CONSTRAINT "WikiPage_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WikiPage" ADD CONSTRAINT "WikiPage_expertOwnerId_fkey" FOREIGN KEY ("expertOwnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WikiPage" ADD CONSTRAINT "WikiPage_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey: PageView
ALTER TABLE "PageView" ADD CONSTRAINT "PageView_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageView" ADD CONSTRAINT "PageView_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: PagePin
ALTER TABLE "PagePin" ADD CONSTRAINT "PagePin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PagePin" ADD CONSTRAINT "PagePin_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: PageExportJob
ALTER TABLE "PageExportJob" ADD CONSTRAINT "PageExportJob_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageExportJob" ADD CONSTRAINT "PageExportJob_wikiId_fkey" FOREIGN KEY ("wikiId") REFERENCES "Wiki"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageExportJob" ADD CONSTRAINT "PageExportJob_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageExportJob" ADD CONSTRAINT "PageExportJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
