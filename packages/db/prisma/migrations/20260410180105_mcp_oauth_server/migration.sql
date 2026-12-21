-- CreateTable
CREATE TABLE "OAuthClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretHash" TEXT,
    "redirectUris" TEXT[],
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OAuthClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantConnection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "oauthClientId" TEXT NOT NULL,
    "scopes" TEXT[],
    "accessTokenHash" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "accessTokenExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "label" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AssistantConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MCPToolInvocation" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "assistantVendor" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "paramsSummary" JSONB,
    "resultStatus" TEXT NOT NULL,
    "errorCode" TEXT,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MCPToolInvocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OAuthClient_clientId_key" ON "OAuthClient"("clientId");

-- CreateIndex
CREATE INDEX "OAuthClient_clientId_idx" ON "OAuthClient"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantConnection_accessTokenHash_key" ON "AssistantConnection"("accessTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantConnection_refreshTokenHash_key" ON "AssistantConnection"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "AssistantConnection_accessTokenHash_idx" ON "AssistantConnection"("accessTokenHash");

-- CreateIndex
CREATE INDEX "AssistantConnection_refreshTokenHash_idx" ON "AssistantConnection"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "AssistantConnection_userId_workspaceId_idx" ON "AssistantConnection"("userId", "workspaceId");

-- CreateIndex
CREATE INDEX "AssistantConnection_userId_revokedAt_idx" ON "AssistantConnection"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "MCPToolInvocation_userId_createdAt_idx" ON "MCPToolInvocation"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "MCPToolInvocation_workspaceId_createdAt_idx" ON "MCPToolInvocation"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "MCPToolInvocation_connectionId_createdAt_idx" ON "MCPToolInvocation"("connectionId", "createdAt");

-- CreateIndex
CREATE INDEX "MCPToolInvocation_resultStatus_createdAt_idx" ON "MCPToolInvocation"("resultStatus", "createdAt");

-- AddForeignKey
ALTER TABLE "AssistantConnection" ADD CONSTRAINT "AssistantConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConnection" ADD CONSTRAINT "AssistantConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConnection" ADD CONSTRAINT "AssistantConnection_oauthClientId_fkey" FOREIGN KEY ("oauthClientId") REFERENCES "OAuthClient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MCPToolInvocation" ADD CONSTRAINT "MCPToolInvocation_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AssistantConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
