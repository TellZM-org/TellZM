-- CreateEnum
CREATE TYPE "OfferKind" AS ENUM ('PERCENT', 'AMOUNT');

-- CreateEnum
CREATE TYPE "OfferDuration" AS ENUM ('FIRST_PAYMENT', 'MONTHS', 'FOREVER');

-- CreateEnum
CREATE TYPE "OfferAudience" AS ENUM ('NEW', 'EXISTING', 'BOTH');

-- CreateEnum
CREATE TYPE "RedemptionStatus" AS ENUM ('RESERVED', 'ACTIVE', 'ENDED', 'RELEASED');

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "discountAmount" INTEGER,
ADD COLUMN     "discountCouponId" TEXT,
ADD COLUMN     "discountEndsAt" TIMESTAMP(3),
ADD COLUMN     "discountPercentBp" INTEGER,
ADD COLUMN     "restoreCouponIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "seatChangeStartedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "labelAr" TEXT NOT NULL,
    "kind" "OfferKind" NOT NULL,
    "percentBp" INTEGER,
    "amountUsd" INTEGER,
    "amountSar" INTEGER,
    "duration" "OfferDuration" NOT NULL,
    "months" INTEGER,
    "planKeys" TEXT[],
    "intervals" "BillingInterval"[],
    "audience" "OfferAudience" NOT NULL,
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfferCoupon" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "interval" "BillingInterval",
    "stripeCouponId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfferCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromoCode" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3),
    "maxUses" INTEGER,
    "companyId" TEXT,
    "batchId" TEXT,
    "stoppedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PromoCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfferRedemption" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "promoCodeId" TEXT,
    "companyId" TEXT,
    "userId" TEXT,
    "status" "RedemptionStatus" NOT NULL DEFAULT 'RESERVED',
    "planKey" TEXT NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "currency" "BillingCurrency" NOT NULL,
    "checkoutSessionId" TEXT,
    "reservedUntil" TIMESTAMP(3),
    "subscriptionId" TEXT,
    "activatedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "fullPriceFrom" TIMESTAMP(3),
    "endNoticeSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfferRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfferPayment" (
    "stripeInvoiceId" TEXT NOT NULL,
    "redemptionId" TEXT NOT NULL,
    "currency" "BillingCurrency" NOT NULL,
    "discountAmount" INTEGER NOT NULL,
    "paidAmount" INTEGER NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfferPayment_pkey" PRIMARY KEY ("stripeInvoiceId")
);

-- CreateIndex
CREATE INDEX "Offer_automatic_publishedAt_idx" ON "Offer"("automatic", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "OfferCoupon_stripeCouponId_key" ON "OfferCoupon"("stripeCouponId");

-- CreateIndex
CREATE UNIQUE INDEX "OfferCoupon_offerId_key_key" ON "OfferCoupon"("offerId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "PromoCode_code_key" ON "PromoCode"("code");

-- CreateIndex
CREATE INDEX "PromoCode_offerId_createdAt_idx" ON "PromoCode"("offerId", "createdAt");

-- CreateIndex
CREATE INDEX "PromoCode_batchId_idx" ON "PromoCode"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "OfferRedemption_checkoutSessionId_key" ON "OfferRedemption"("checkoutSessionId");

-- CreateIndex
CREATE INDEX "OfferRedemption_offerId_status_idx" ON "OfferRedemption"("offerId", "status");

-- CreateIndex
CREATE INDEX "OfferRedemption_promoCodeId_status_idx" ON "OfferRedemption"("promoCodeId", "status");

-- CreateIndex
CREATE INDEX "OfferRedemption_companyId_status_idx" ON "OfferRedemption"("companyId", "status");

-- CreateIndex
CREATE INDEX "OfferRedemption_userId_status_idx" ON "OfferRedemption"("userId", "status");

-- CreateIndex
CREATE INDEX "OfferRedemption_subscriptionId_idx" ON "OfferRedemption"("subscriptionId");

-- CreateIndex
CREATE INDEX "OfferRedemption_status_fullPriceFrom_idx" ON "OfferRedemption"("status", "fullPriceFrom");

-- CreateIndex
CREATE INDEX "OfferPayment_redemptionId_idx" ON "OfferPayment"("redemptionId");

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferCoupon" ADD CONSTRAINT "OfferCoupon_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromoCode" ADD CONSTRAINT "PromoCode_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromoCode" ADD CONSTRAINT "PromoCode_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_promoCodeId_fkey" FOREIGN KEY ("promoCodeId") REFERENCES "PromoCode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferPayment" ADD CONSTRAINT "OfferPayment_redemptionId_fkey" FOREIGN KEY ("redemptionId") REFERENCES "OfferRedemption"("id") ON DELETE CASCADE ON UPDATE CASCADE;

