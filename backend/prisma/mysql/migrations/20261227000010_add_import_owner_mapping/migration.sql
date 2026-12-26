-- 导入归属人映射：将账单中的归属人名称映射到账本成员
CREATE TABLE `ImportOwnerMapping` (
    `id` VARCHAR(191) NOT NULL,
    `source` VARCHAR(191) NOT NULL,
    `sourceOwnerName` VARCHAR(191) NOT NULL,
    `targetOwnerId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ImportOwnerMapping_source_sourceOwnerName_key`(`source`, `sourceOwnerName`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
