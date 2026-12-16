-- CreateEnum
CREATE TYPE "ProposalType" AS ENUM ('ISSUE_INVOICE', 'SEND_REMINDER', 'SETTLE_PAYMENT', 'WAIT', 'NEEDS_CONTEXT');

-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('ADVISORY', 'PENDING', 'APPROVED', 'SKIPPED', 'CANCELLED', 'EXECUTED', 'FAILED', 'UNCONFIRMED');

-- CreateTable
CREATE TABLE "proposals" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "milestoneId" UUID,
    "invoiceId" UUID,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "approvedVersion" INTEGER,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "equivalenceKey" TEXT NOT NULL,
    "type" "ProposalType" NOT NULL,
    "status" "ProposalStatus" NOT NULL,
    "dispatchClaimedAt" TIMESTAMP(3),
    "providerEmailId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposal_revisions" (
    "id" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "eligibilityKey" TEXT NOT NULL,
    "dueOn" DATE,
    "recipientEmail" TEXT,
    "emailSubject" TEXT,
    "emailBody" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proposal_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "proposalId" UUID,
    "actorUserId" UUID,
    "actorKind" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "version" INTEGER,
    "outcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "proposals_providerEmailId_key" ON "proposals"("providerEmailId");

-- CreateIndex
CREATE INDEX "proposals_workspaceId_status_createdAt_id_idx" ON "proposals"("workspaceId", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "proposals_equivalenceKey_idx" ON "proposals"("equivalenceKey");

-- CreateIndex
CREATE UNIQUE INDEX "proposal_revisions_proposalId_version_key" ON "proposal_revisions"("proposalId", "version");

-- CreateIndex
CREATE INDEX "audit_events_workspaceId_createdAt_id_idx" ON "audit_events"("workspaceId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "audit_events_proposalId_createdAt_id_idx" ON "audit_events"("proposalId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "milestones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_revisions" ADD CONSTRAINT "proposal_revisions_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One active pending/approved proposal per workspace and immutable equivalence key.
CREATE UNIQUE INDEX "proposals_active_equivalence" ON "proposals"("workspaceId", "equivalenceKey") WHERE "status" IN ('PENDING', 'APPROVED');
