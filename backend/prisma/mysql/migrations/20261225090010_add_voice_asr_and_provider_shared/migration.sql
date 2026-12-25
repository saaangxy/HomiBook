-- 语音记账：供应商配置公开共享 + 云 ASR 配置表
ALTER TABLE `UserProviderConfig` ADD COLUMN `shared` BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE `VoiceAsrConfig` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL DEFAULT '',
    `baseURL` VARCHAR(500) NOT NULL DEFAULT '',
    `apiKey` VARCHAR(500) NOT NULL DEFAULT '',
    `model` VARCHAR(191) NOT NULL DEFAULT '',
    `shared` BOOLEAN NOT NULL DEFAULT false,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `VoiceAsrConfig_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `VoiceAsrConfig` ADD CONSTRAINT `VoiceAsrConfig_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
