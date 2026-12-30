-- 自定义主题与两端独立的主题偏好
ALTER TABLE "User"
    ADD COLUMN "mobileTheme" TEXT,
    ADD COLUMN "themeLight" TEXT,
    ADD COLUMN "themeDark" TEXT,
    ADD COLUMN "mobileThemeLight" TEXT,
    ADD COLUMN "mobileThemeDark" TEXT;

CREATE TABLE "CustomTheme" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT,
    "webManifest" TEXT,
    "webCss" TEXT,
    "mobileManifest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomTheme_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CustomTheme_ownerId_idx" ON "CustomTheme"("ownerId");

ALTER TABLE "CustomTheme" ADD CONSTRAINT "CustomTheme_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
