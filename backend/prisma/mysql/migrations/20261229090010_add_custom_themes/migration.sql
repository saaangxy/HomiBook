-- 自定义主题与两端独立的主题偏好
ALTER TABLE `User`
    ADD COLUMN `mobileTheme` VARCHAR(191) NULL,
    ADD COLUMN `themeLight` VARCHAR(191) NULL,
    ADD COLUMN `themeDark` VARCHAR(191) NULL,
    ADD COLUMN `mobileThemeLight` VARCHAR(191) NULL,
    ADD COLUMN `mobileThemeDark` VARCHAR(191) NULL;

CREATE TABLE `CustomTheme` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NULL,
    `webManifest` MEDIUMTEXT NULL,
    `webCss` MEDIUMTEXT NULL,
    `mobileManifest` MEDIUMTEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `CustomTheme_ownerId_idx`(`ownerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CustomTheme` ADD CONSTRAINT `CustomTheme_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
