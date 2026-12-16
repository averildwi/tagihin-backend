-- CreateEnum
CREATE TYPE "PaymentEventResult" AS ENUM ('DEFERRED', 'MATCHED', 'MISMATCHED', 'UNMATCHED', 'IGNORED', 'RECONCILIATION_REQUIRED');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "eventId" UUID,
ADD COLUMN     "providerPaymentId" TEXT;

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "qrRequestId" UUID,
    "eventType" TEXT NOT NULL,
    "providerPaymentId" TEXT NOT NULL,
    "providerRequestId" TEXT NOT NULL,
    "merchantReference" TEXT NOT NULL,
    "captureFingerprint" TEXT NOT NULL,
    "captureAmountIdr" BIGINT,
    "currency" TEXT NOT NULL,
    "result" "PaymentEventResult" NOT NULL,
    "providerCreatedAt" TIMESTAMP(3) NOT NULL,
    "verificationFacts" JSONB NOT NULL,
    "nextCheckAt" TIMESTAMP(3),
    "verificationAttempts" INTEGER NOT NULL DEFAULT 0,
    "verificationLeaseId" UUID,
    "verificationLeaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_events_providerRequestId_createdAt_idx" ON "payment_events"("providerRequestId", "createdAt");

-- CreateIndex
CREATE INDEX "payment_events_result_nextCheckAt_idx" ON "payment_events"("result", "nextCheckAt");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_eventType_providerPaymentId_captureFingerpri_key" ON "payment_events"("eventType", "providerPaymentId", "captureFingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "payments_eventId_key" ON "payments"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_providerPaymentId_key" ON "payments"("providerPaymentId");

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_qrRequestId_fkey" FOREIGN KEY ("qrRequestId") REFERENCES "qr_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "payment_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
