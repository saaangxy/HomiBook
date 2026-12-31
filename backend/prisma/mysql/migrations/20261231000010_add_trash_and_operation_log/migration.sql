-- A6 误删恢复（软删除）与 A7 操作日志
ALTER TABLE `Account` ADD COLUMN `deletedBy` VARCHAR(191) NULL;

ALTER TABLE `Record`
    ADD COLUMN `deletedAt` DATETIME(3) NULL,
    ADD COLUMN `deletedBy` VARCHAR(191) NULL,
    ADD INDEX `Record_accountBookId_deletedAt_idx`(`accountBookId`, `deletedAt`);

ALTER TABLE `Budget`
    ADD COLUMN `deletedAt` DATETIME(3) NULL,
    ADD COLUMN `deletedBy` VARCHAR(191) NULL,
    ADD INDEX `Budget_accountBookId_deletedAt_idx`(`accountBookId`, `deletedAt`);

ALTER TABLE `RecurringTransaction`
    ADD COLUMN `deletedAt` DATETIME(3) NULL,
    ADD COLUMN `deletedBy` VARCHAR(191) NULL,
    ADD INDEX `RecurringTransaction_accountBookId_deletedAt_idx`(`accountBookId`, `deletedAt`);

CREATE TABLE `OperationLog` (
    `id` VARCHAR(191) NOT NULL,
    `accountBookId` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `actorName` VARCHAR(191) NULL,
    `source` VARCHAR(191) NOT NULL,
    `action` VARCHAR(191) NOT NULL,
    `entityType` VARCHAR(191) NOT NULL,
    `entityId` VARCHAR(191) NOT NULL,
    `entityLabel` VARCHAR(191) NULL,
    `batchId` VARCHAR(191) NULL,
    `changes` MEDIUMTEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `OperationLog_accountBookId_createdAt_idx`(`accountBookId`, `createdAt`),
    INDEX `OperationLog_entityType_entityId_idx`(`entityType`, `entityId`),
    INDEX `OperationLog_batchId_idx`(`batchId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `OperationLog` ADD CONSTRAINT `OperationLog_accountBookId_fkey` FOREIGN KEY (`accountBookId`) REFERENCES `AccountBook`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
