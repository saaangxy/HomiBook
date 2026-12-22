-- 定时任务中心执行记录表
CREATE TABLE "TaskExecution" (
    "id" TEXT NOT NULL,
    "taskKey" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskExecution_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TaskExecution_taskKey_startedAt_idx" ON "TaskExecution"("taskKey", "startedAt");
CREATE INDEX "TaskExecution_startedAt_idx" ON "TaskExecution"("startedAt");
