-- System-wide notification defaults: super admins author org-wide rules
-- and per-(type × channel) message templates that every workspace inherits
-- until it overrides them with its own row.

-- CreateTable
CREATE TABLE "SystemNotificationRule" (
    "id" TEXT NOT NULL,
    "notificationTypeKey" TEXT NOT NULL,
    "channels" TEXT[],
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemNotificationRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SystemNotificationRule_notificationTypeKey_key" ON "SystemNotificationRule"("notificationTypeKey");

-- CreateTable
CREATE TABLE "SystemNotificationMessageTemplate" (
    "id" TEXT NOT NULL,
    "typeKey" TEXT NOT NULL,
    "channelKey" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT,
    "templateId" TEXT,
    "variables" JSONB,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemNotificationMessageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SystemNotificationMessageTemplate_typeKey_channelKey_key" ON "SystemNotificationMessageTemplate"("typeKey", "channelKey");

-- CreateIndex
CREATE INDEX "SystemNotificationMessageTemplate_typeKey_idx" ON "SystemNotificationMessageTemplate"("typeKey");
