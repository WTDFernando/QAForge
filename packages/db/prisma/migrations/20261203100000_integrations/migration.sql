-- CreateEnum
CREATE TYPE "IntegrationKind" AS ENUM ('JIRA', 'GITHUB', 'GITLAB', 'SLACK', 'TEAMS');

-- CreateTable
CREATE TABLE "integration" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "kind" "IntegrationKind" NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "secretsEnc" TEXT NOT NULL,
    "inboundHash" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_link" (
    "id" UUID NOT NULL,
    "integrationId" UUID NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "externalKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_task" (
    "id" UUID NOT NULL,
    "integrationId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "integration_task_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_inboundHash_key" ON "integration"("inboundHash");

-- CreateIndex
CREATE INDEX "integration_projectId_idx" ON "integration"("projectId");

-- CreateIndex
CREATE INDEX "external_link_entityType_entityId_idx" ON "external_link"("entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "external_link_integrationId_entityType_entityId_key" ON "external_link"("integrationId", "entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "external_link_integrationId_externalId_key" ON "external_link"("integrationId", "externalId");

-- CreateIndex
CREATE INDEX "integration_task_status_nextAttemptAt_idx" ON "integration_task"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "integration_task_integrationId_createdAt_idx" ON "integration_task"("integrationId", "createdAt");

-- AddForeignKey
ALTER TABLE "integration" ADD CONSTRAINT "integration_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_link" ADD CONSTRAINT "external_link_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_task" ADD CONSTRAINT "integration_task_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

