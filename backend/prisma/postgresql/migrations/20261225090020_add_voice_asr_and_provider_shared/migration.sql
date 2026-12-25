-- 语音记账：供应商配置公开共享 + 云 ASR 配置表
ALTER TABLE "UserProviderConfig" ADD COLUMN "shared" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "VoiceAsrConfig" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "baseURL" TEXT NOT NULL DEFAULT '',
    "apiKey" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VoiceAsrConfig_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VoiceAsrConfig_userId_idx" ON "VoiceAsrConfig"("userId");

ALTER TABLE "VoiceAsrConfig" ADD CONSTRAINT "VoiceAsrConfig_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
