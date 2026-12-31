-- A6 误删恢复（软删除）与 A7 操作日志
ALTER TABLE "Account" ADD COLUMN "deletedBy" TEXT;

ALTER TABLE "Record" ADD COLUMN "deletedAt" DATETIME;
ALTER TABLE "Record" ADD COLUMN "deletedBy" TEXT;
CREATE INDEX "Record_accountBookId_deletedAt_idx" ON "Record"("accountBookId", "deletedAt");

ALTER TABLE "Budget" ADD COLUMN "deletedAt" DATETIME;
ALTER TABLE "Budget" ADD COLUMN "deletedBy" TEXT;
CREATE INDEX "Budget_accountBookId_deletedAt_idx" ON "Budget"("accountBookId", "deletedAt");

ALTER TABLE "RecurringTransaction" ADD COLUMN "deletedAt" DATETIME;
ALTER TABLE "RecurringTransaction" ADD COLUMN "deletedBy" TEXT;
CREATE INDEX "RecurringTransaction_accountBookId_deletedAt_idx" ON "RecurringTransaction"("accountBookId", "deletedAt");

CREATE TABLE "OperationLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountBookId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT,
    "source" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityLabel" TEXT,
    "batchId" TEXT,
    "changes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OperationLog_accountBookId_fkey" FOREIGN KEY ("accountBookId") REFERENCES "AccountBook" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OperationLog_accountBookId_createdAt_idx" ON "OperationLog"("accountBookId", "createdAt");
CREATE INDEX "OperationLog_entityType_entityId_idx" ON "OperationLog"("entityType", "entityId");
CREATE INDEX "OperationLog_batchId_idx" ON "OperationLog"("batchId");
