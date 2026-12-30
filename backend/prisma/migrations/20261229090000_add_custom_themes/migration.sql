-- 自定义主题与两端独立的主题偏好
ALTER TABLE "User" ADD COLUMN "mobileTheme" TEXT;
ALTER TABLE "User" ADD COLUMN "themeLight" TEXT;
ALTER TABLE "User" ADD COLUMN "themeDark" TEXT;
ALTER TABLE "User" ADD COLUMN "mobileThemeLight" TEXT;
ALTER TABLE "User" ADD COLUMN "mobileThemeDark" TEXT;

CREATE TABLE "CustomTheme" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT,
    "webManifest" TEXT,
    "webCss" TEXT,
    "mobileManifest" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CustomTheme_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "CustomTheme_ownerId_idx" ON "CustomTheme"("ownerId");
