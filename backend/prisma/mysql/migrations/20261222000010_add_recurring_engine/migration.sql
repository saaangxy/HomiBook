-- 固定收支引擎：结构化调度规则、节假日策略、条目级执行历史
ALTER TABLE `RecurringTransaction` ADD COLUMN `scheduleRule` MEDIUMTEXT NULL;
ALTER TABLE `RecurringTransaction` ADD COLUMN `holidayPolicy` VARCHAR(191) NOT NULL DEFAULT 'NONE';

CREATE TABLE `RecurringExecution` (
    `id` VARCHAR(191) NOT NULL,
    `recurringTransactionId` VARCHAR(191) NOT NULL,
    `scheduledFor` DATETIME(3) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'SUCCESS',
    `attempt` INTEGER NOT NULL DEFAULT 1,
    `error` MEDIUMTEXT NULL,
    `recordId` VARCHAR(191) NULL,
    `nextRetryAt` DATETIME(3) NULL,
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `RecurringExecution_recurringTransactionId_scheduledFor_key`(`recurringTransactionId`, `scheduledFor`),
    INDEX `RecurringExecution_recurringTransactionId_createdAt_idx`(`recurringTransactionId`, `createdAt`),
    INDEX `RecurringExecution_status_nextRetryAt_idx`(`status`, `nextRetryAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `RecurringExecution` ADD CONSTRAINT `RecurringExecution_recurringTransactionId_fkey` FOREIGN KEY (`recurringTransactionId`) REFERENCES `RecurringTransaction`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
