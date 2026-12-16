-- CreateEnum
CREATE TYPE "QrStatus" AS ENUM ('CREATING', 'ACTIVE', 'EXPIRED', 'UNAVAILABLE', 'UNCONFIRMED');

-- CreateTable
CREATE TABLE "qr_requests" (
    "id" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "merchantReference" TEXT NOT NULL,
    "providerRequestId" TEXT,
    "status" "QrStatus" NOT NULL,
    "qrString" TEXT,
    "expiresAt" TIMESTAMP(3),
    "quarantinedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "qr_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "qr_requests_merchantReference_key" ON "qr_requests"("merchantReference");

-- CreateIndex
CREATE UNIQUE INDEX "qr_requests_providerRequestId_key" ON "qr_requests"("providerRequestId");

-- CreateIndex
CREATE INDEX "qr_requests_invoiceId_createdAt_id_idx" ON "qr_requests"("invoiceId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "qr_requests" ADD CONSTRAINT "qr_requests_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Only one unresolved/active QR attempt may exist per invoice.
CREATE UNIQUE INDEX "qr_requests_one_reserved_per_invoice" ON "qr_requests"("invoiceId") WHERE "status" IN ('CREATING', 'ACTIVE', 'UNCONFIRMED');
