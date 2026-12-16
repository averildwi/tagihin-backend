-- CreateEnum
CREATE TYPE "MilestoneTrigger" AS ENUM ('DATE', 'PROGRESS');

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "milestones" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "amountIdr" BIGINT NOT NULL,
    "trigger" "MilestoneTrigger" NOT NULL,
    "readyOn" DATE,
    "progressCondition" TEXT,
    "progressConfirmedAt" TIMESTAMP(3),
    "agreedDueOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "milestones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "projects_clientId_createdAt_id_idx" ON "projects"("clientId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "milestones_projectId_createdAt_id_idx" ON "milestones"("projectId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
