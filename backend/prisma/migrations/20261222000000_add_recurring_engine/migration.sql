-- 固定收支引擎：结构化调度规则、节假日策略、条目级执行历史
ALTER TABLE "RecurringTransaction" ADD COLUMN "scheduleRule" TEXT;
ALTER TABLE "RecurringTransaction" ADD COLUMN "holidayPolicy" TEXT NOT NULL DEFAULT 'NONE';

CREATE TABLE "RecurringExecution" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recurringTransactionId" TEXT NOT NULL,
    "scheduledFor" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUCCESS',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "error" TEXT,
    "recordId" TEXT,
    "nextRetryAt" DATETIME,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RecurringExecution_recurringTransactionId_fkey" FOREIGN KEY ("recurringTransactionId") REFERENCES "RecurringTransaction" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "RecurringExecution_recurringTransactionId_scheduledFor_key" ON "RecurringExecution"("recurringTransactionId", "scheduledFor");
CREATE INDEX "RecurringExecution_recurringTransactionId_createdAt_idx" ON "RecurringExecution"("recurringTransactionId", "createdAt");
CREATE INDEX "RecurringExecution_status_nextRetryAt_idx" ON "RecurringExecution"("status", "nextRetryAt");
