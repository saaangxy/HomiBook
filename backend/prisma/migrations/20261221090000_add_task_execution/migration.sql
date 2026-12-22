-- 定时任务中心执行记录表
CREATE TABLE "TaskExecution" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskKey" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL,
    "finishedAt" DATETIME NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "TaskExecution_taskKey_startedAt_idx" ON "TaskExecution"("taskKey", "startedAt");
CREATE INDEX "TaskExecution_startedAt_idx" ON "TaskExecution"("startedAt");
