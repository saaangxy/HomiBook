-- 定时任务中心执行记录表
CREATE TABLE `TaskExecution` (
    `id` VARCHAR(191) NOT NULL,
    `taskKey` VARCHAR(191) NOT NULL,
    `trigger` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `summary` MEDIUMTEXT NULL,
    `error` MEDIUMTEXT NULL,
    `startedAt` DATETIME(3) NOT NULL,
    `finishedAt` DATETIME(3) NOT NULL,
    `durationMs` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TaskExecution_taskKey_startedAt_idx`(`taskKey`, `startedAt`),
    INDEX `TaskExecution_startedAt_idx`(`startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
